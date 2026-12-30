import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const limit = 512 * 1024 * 1024;

export interface PlacedScan { file: Blob; x: number; z: number; rotation: number; }

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the scan asset.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Turns a selection of files into self-contained scans, one per GLB, glTF or FBX. Textures and
 * buffers in the selection are embedded; URLs inside the files are never fetched.
 */
export async function bundleHouseScans(files: File[]): Promise<{ file: Blob; name: string; missing: string[] }[]> {
  const roots = files.filter((file) => /\.(glb|gltf|fbx)$/i.test(file.name));
  const resources = files.filter((file) => !roots.includes(file));
  if (!roots.length || roots.length > 20) throw new Error('Select up to 20 GLB, glTF or FBX files, together with their textures.');
  if (files.some((file) => !file.size) || roots.some((file) => file.size > limit) || resources.reduce((total, file) => total + file.size, 0) > limit) {
    throw new Error('Scan files must not be empty or larger than 512 MiB.');
  }
  const scans = [];
  for (const root of roots) {
    const scan = /\.fbx$/i.test(root.name) ? await convertFbx(root, resources) : { file: await bundleGltf(root, resources), missing: [] };
    if (scan.file.size > limit) throw new Error('The bundled scan exceeds 512 MiB.');
    scans.push({ ...scan, name: root.name.replace(/\.fbx$/i, '.glb') });
  }
  return scans;
}

/** FBX is converted to GLB in the browser, so storage, viewing and analysis share one format. */
async function convertFbx(root: File, resources: File[]): Promise<{ file: Blob; missing: string[] }> {
  const [{ FBXLoader }, { GLTFExporter }] = await Promise.all([
    import('three/examples/jsm/loaders/FBXLoader.js'), import('three/examples/jsm/exporters/GLTFExporter.js'),
  ]);
  const urls: string[] = [];
  const missing = new Set<string>();
  const blank = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    let name = url.split(/[\\/]/).pop() ?? '';
    try { name = decodeURIComponent(name); } catch { /* keep the literal name */ }
    const file = resources.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (!file) { missing.add(name); return blank; }
    urls.push(URL.createObjectURL(file));
    return urls[urls.length - 1];
  });
  let source: THREE.Group | undefined;
  try {
    const textures = new Promise<void>((resolve) => { manager.onLoad = resolve; });
    // Holding one item open makes onLoad fire once, even for files without textures.
    manager.itemStart(root.name);
    try { source = new FBXLoader(manager).parse(await root.arrayBuffer(), ''); }
    catch { throw new Error('The FBX file could not be read. Export it as binary or ASCII FBX 7 or newer.'); }
    manager.itemEnd(root.name);
    await textures;
    const scan = new THREE.Group();
    source.updateMatrixWorld(true);
    source.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.geometry.getAttribute('position')) return;
      const materials = (Array.isArray(node.material) ? node.material : [node.material]).map((material: THREE.MeshPhongMaterial) => {
        // Missing textures were replaced by a single pixel; the plain material color is better.
        const usable = (material.map?.image as { width?: number } | undefined)?.width! > 1 ? material.map : null;
        return new THREE.MeshStandardMaterial({
          color: material.color ?? 0xffffff, map: usable, side: material.side, roughness: 1, metalness: 0,
          vertexColors: material.vertexColors && !!node.geometry.getAttribute('color'),
        });
      });
      const mesh = new THREE.Mesh(node.geometry, Array.isArray(node.material) ? materials : materials[0]);
      mesh.name = node.name;
      mesh.applyMatrix4(node.matrixWorld);
      scan.add(mesh);
    });
    if (!scan.children.length) throw new Error('The FBX file does not contain a mesh.');
    const size = new THREE.Box3().setFromObject(scan).getSize(new THREE.Vector3());
    // FBX units are centimeters times a factor, but exporters often state it wrongly. Prefer the
    // declared unit, then any unit that gives the scan the size of a room or home.
    const declared = Number(source.userData['unitScaleFactor'] ?? 1) / 100;
    const plausible = (scale: number) => size.y * scale > 1.2 && size.y * scale < 15 && Math.max(size.x, size.z) * scale > 1.2 && Math.max(size.x, size.z) * scale < 100;
    const scale = [declared, 1, 0.01, 0.001, 0.0254, 100].find(plausible) ?? declared;
    const metric = new THREE.Group();
    metric.scale.setScalar(scale);
    metric.add(scan);
    metric.updateMatrixWorld(true);
    const data = await new GLTFExporter().parseAsync(metric, { binary: true, maxTextureSize: 4096 });
    return { file: new Blob([data as ArrayBuffer], { type: 'model/gltf-binary' }), missing: [...missing] };
  } finally {
    if (source) disposeHouseScan(source);
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}

async function bundleGltf(root: File, resources: File[]): Promise<Blob> {
  if (/\.glb$/i.test(root.name)) {
    await validateScanDocument(await root.arrayBuffer());
    return new Blob([root], { type: 'model/gltf-binary' });
  }
  let document: { asset?: { version?: string }; buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  try { document = JSON.parse(await root.text()); }
  catch { throw new Error('The glTF document is not valid JSON.'); }
  if (!document.asset?.version?.startsWith('2.')) throw new Error('Only glTF 2.0 scans are supported.');
  for (const resource of [...(document.buffers ?? []), ...(document.images ?? [])]) {
    const uri = resource.uri;
    if (!uri || uri.startsWith('data:')) continue;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(uri) || /(^|[\\/])\.\.([\\/]|$)/.test(uri)) {
      throw new Error('Network and parent-directory resources are not allowed in scans.');
    }
    let name: string;
    try { name = decodeURIComponent(uri).split('/').pop() ?? ''; }
    catch { throw new Error('The glTF contains an invalid resource path.'); }
    if (!name || name.includes('\\') || name === '..') throw new Error('The glTF contains an invalid resource path.');
    const candidates = resources.filter((file) => file.name === name);
    if (candidates.length !== 1) throw new Error(`Select the local glTF resource "${name}" exactly once.`);
    resource.uri = await dataUrl(candidates[0]);
  }
  const content = JSON.stringify(document);
  const file = new Blob([content], { type: 'model/gltf+json' });
  await validateScanDocument(await file.arrayBuffer());
  return file;
}

async function validateScanDocument(data: ArrayBuffer): Promise<void> {
  let json: string;
  const view = new DataView(data);
  if (data.byteLength >= 20 && view.getUint32(0, true) === 0x46546c67) {
    const length = view.getUint32(12, true);
    if (view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== data.byteLength ||
        view.getUint32(16, true) !== 0x4e4f534a || length > data.byteLength - 20) {
      throw new Error('The GLB header is invalid.');
    }
    json = new TextDecoder().decode(new Uint8Array(data, 20, length));
  } else {
    json = new TextDecoder().decode(data);
  }
  let doc: { asset?: { version?: string }; buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  try { doc = JSON.parse(json); }
  catch { throw new Error('The scan is not a valid glTF 2.0 file.'); }
  if (!doc.asset?.version?.startsWith('2.')) throw new Error('Only glTF 2.0 scans are supported.');
  if ([...(doc.buffers ?? []), ...(doc.images ?? [])].some((entry) => entry.uri && !entry.uri.startsWith('data:'))) {
    throw new Error('Scan resources must be embedded or supplied as local files.');
  }
}

/** Loads scans at their places in the house. */
export async function loadHouseScans(sources: PlacedScan[]): Promise<THREE.Group> {
  const group = new THREE.Group();
  try {
    for (const { file, x, z, rotation } of sources) {
      const place = new THREE.Group();
      place.add(await loadHouseScan(file));
      place.position.set(x, 0, z);
      place.rotation.y = rotation * Math.PI / 180;
      group.add(place);
    }
  } catch (error) {
    disposeHouseScan(group);
    throw error;
  }
  group.updateMatrixWorld(true);
  return group;
}

export async function loadHouseScan(file: Blob): Promise<THREE.Group> {
  const data = await file.arrayBuffer();
  await validateScanDocument(data);
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('External scan resources are not allowed.');
    return url;
  });
  const gltf = await new GLTFLoader(manager).parseAsync(data, '');
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.rotation.y -= wallAngle(gltf.scene);
  gltf.scene.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(gltf.scene);
  const size = bounds.getSize(new THREE.Vector3());
  if (bounds.isEmpty() || ![size.x, size.y, size.z].every((v) => Number.isFinite(v) && v > 0 && v <= 200)) {
    disposeHouseScan(gltf.scene);
    throw new Error('The scan has invalid or unsupported bounds.');
  }
  const center = bounds.getCenter(new THREE.Vector3());
  gltf.scene.position.sub(new THREE.Vector3(center.x, bounds.min.y, center.z));
  gltf.scene.updateMatrixWorld(true);
  return gltf.scene;
}

/** Scanners start at an arbitrary heading; find the turn that lines the walls up with X and Z. */
function wallAngle(scan: THREE.Object3D): number {
  const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const edge = new THREE.Vector3(), normal = new THREE.Vector3();
  let x = 0, z = 0, total = 0;
  scan.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const position = node.geometry.getAttribute('position');
    const count = position ? Math.floor((node.geometry.index?.count ?? position.count) / 3) : 0;
    for (let i = 0; i < count; i++) {
      points.forEach((point, corner) => node.getVertexPosition(node.geometry.index?.getX(i * 3 + corner) ?? i * 3 + corner, point).applyMatrix4(node.matrixWorld));
      normal.subVectors(points[1], points[0]).cross(edge.subVectors(points[2], points[0]));
      const area = normal.length();
      if (!Number.isFinite(area) || !area || Math.abs(normal.y) > area * 0.1) continue;
      // Four-fold symmetry makes opposite and perpendicular walls agree.
      const angle = Math.atan2(-normal.z, normal.x) * 4;
      x += area * Math.cos(angle);
      z += area * Math.sin(angle);
      total += area;
    }
  });
  const angle = Math.atan2(z, x) / 4;
  // Leave already aligned scans, and rooms without a clear direction, as they were captured.
  return total && Math.hypot(x, z) / total > 0.25 && Math.abs(angle) > 0.02 ? angle : 0;
}

export function disposeHouseScan(group: THREE.Object3D): void {
  group.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry.dispose();
    for (const mat of Array.isArray(object.material) ? object.material : [object.material]) {
      for (const value of Object.values(mat)) if (value instanceof THREE.Texture) value.dispose();
      mat.dispose();
    }
  });
}
