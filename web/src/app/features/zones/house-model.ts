import * as THREE from 'three';
import { houseEffects } from './house-effects';
import type { HouseDeviceState } from './house-effects';
import type { HouseKind, HouseLayout, HouseObject, HouseRoom } from './house3d.service';

const sizes: Record<HouseKind, [number, number, number]> = {
  lamp: [0.35, 1.1, 0.35], bulb: [0.15, 0.22, 0.15], 'garage-door': [2.5, 2.2, 0.15], ac: [0.9, 0.3, 0.2],
  outlet: [0.2, 0.25, 0.08], switch: [0.16, 0.2, 0.08], fan: [1, 0.2, 1],
  sofa: [1.8, 0.65, 0.8], bed: [1.5, 0.45, 2], table: [1.2, 0.65, 0.7], chair: [0.55, 0.75, 0.55],
  cabinet: [0.8, 1.1, 0.4], bookshelf: [0.8, 1.8, 0.35], plant: [0.45, 0.8, 0.45], window: [1.2, 0.9, 0.1],
  door: [0.9, 2, 0.1], other: [0.45, 0.45, 0.45],
};

export interface HouseModelOptions {
  /** The object being edited. */
  active?: string;
  /** Devices that can be controlled; objects linked to them are highlighted. */
  linked?: ReadonlySet<string>;
  /** Leave out rooms and furniture, so that the highlighted objects can be laid over the scan. */
  linkedOnly?: boolean;
}

interface Highlight { outline: THREE.Material; tint: THREE.Material; badge: THREE.SpriteMaterial; }

/** An object that represents a device, with what changes along with the device. */
interface LinkedObject {
  item: HouseObject;
  object: THREE.Group;
  overScan: boolean;
  /** In meters around the object's own origin. */
  bounds: THREE.Box3;
  /** The air leaves the side that faces the room. */
  airBack: boolean;
  badge: THREE.Sprite;
  outlines: THREE.Mesh[];
  tints: THREE.Mesh[];
  /** What lights up, with its look while the light is off. */
  lights: { material: THREE.MeshStandardMaterial; emissive: THREE.Color; intensity: number }[];
  halo?: THREE.Sprite;
  air?: Partial<Record<'cold' | 'hot', THREE.Mesh>>;
  spinning: boolean;
  /** What the object is made of, without outlines, tints and badge. */
  materials: THREE.Material[];
  outlineSizes: THREE.Vector3[];
  translucent: boolean;
  raised: boolean;
}

const highlightColor = 0x0a84ff;
const switchedOnColor = 0x1fa64a;
const glowColor = 0xffc96b;
const airColors = { cold: 0x2f9bff, hot: 0xff8a1f };
const fanSpeed = 7;
const outlinePixels = 3;
const badgePixels = 30;
const unlockedOpacity = 0.25;
/** How much of an open garage door remains in view, at its top. */
const raisedHeight = 0.12;

/** Builds the illustrated house from local primitives. Shared by the viewer and AI comparisons. */
export class HouseModel {
  readonly group = new THREE.Group();
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  /** Control markers above linked objects. */
  readonly badges: THREE.Sprite[] = [];
  private readonly outlines: { mesh: THREE.Mesh; size: THREE.Vector3 }[] = [];
  private readonly linked: LinkedObject[] = [];
  private readonly flows: THREE.Texture[] = [];
  private highlights?: { normal: Highlight; on: Highlight };
  /** Kept between builds, so that fans do not jump while the house is edited. */
  private readonly spins = new Map<string, { angle: number; speed: number }>();

  clear(): void {
    this.group.clear();
    this.geometries.forEach((geometry) => geometry.dispose());
    this.materials.forEach((material) => material.dispose());
    this.geometries.clear();
    this.materials.clear();
    this.badges.length = 0;
    this.outlines.length = 0;
    this.linked.length = 0;
    this.flows.length = 0;
    this.highlights = undefined;
  }

  build(layout: HouseLayout, { active = '', linked, linkedOnly = false }: HouseModelOptions = {}): void {
    this.clear();
    if (linked?.size) this.highlights = { normal: this.highlightMaterials(highlightColor), on: this.highlightMaterials(switchedOnColor) };
    for (const room of layout.rooms) {
      if (!linkedOnly) this.buildRoom(room);
      for (const item of room.objects) {
        const controllable = !!item.deviceKey && !!linked?.has(item.deviceKey);
        if (linkedOnly && !controllable) continue;
        const object = item.parts?.length ? this.makeParts(item) : this.makeObject(item);
        const bounds = new THREE.Box3().setFromObject(object).translate(new THREE.Vector3(0, -object.position.y, 0));
        object.position.x = room.x + item.x;
        object.position.z = room.z + item.z;
        object.rotation.y = item.rotation * Math.PI / 180;
        object.userData = { id: item.id, roomId: room.id, deviceKey: item.deviceKey };
        if (item.id === active) object.traverse((node) => {
          if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) {
            node.material.emissive.set(0x245b82);
            node.material.emissiveIntensity = 0.5;
          }
        });
        if (controllable) this.highlight(item, object, bounds, linkedOnly);
        this.group.add(object);
      }
    }
  }

  /** Keeps outlines and badges the same size on screen at any distance. Call before each frame. */
  updateHighlights(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, viewportHeight: number): void {
    if (!viewportHeight || !this.badges.length) return;
    camera.updateMatrixWorld();
    const point = new THREE.Vector3(), scale = new THREE.Vector3();
    const metersPerPixel = (node: THREE.Object3D) => {
      if (camera instanceof THREE.OrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / viewportHeight;
      const distance = Math.max(camera.near, -node.getWorldPosition(point).applyMatrix4(camera.matrixWorldInverse).z);
      return 2 * Math.tan(camera.fov * Math.PI / 360) * distance / camera.zoom / viewportHeight;
    };
    for (const { mesh, size } of this.outlines) {
      const margin = 2 * outlinePixels * metersPerPixel(mesh);
      mesh.scale.set(1 + margin / size.x, 1 + margin / size.y, 1 + margin / size.z);
    }
    for (const badge of this.badges) {
      const size = badgePixels * metersPerPixel(badge);
      badge.parent!.getWorldScale(scale);
      badge.scale.set(size / scale.x, size / scale.y, 1);
    }
  }

  /** Shows what the devices are doing. Cheap enough for every change, as nothing is built again. */
  showDevices(states: ReadonlyMap<string, HouseDeviceState>): void {
    for (const entry of this.linked) {
      const { item, object, badge, lights } = entry;
      const { spin, air, green, glow, translucent, raised } = houseEffects(item.kind, states.get(item.deviceKey!));
      const highlight = this.highlights![green ? 'on' : 'normal'];
      for (const outline of entry.outlines) outline.material = highlight.outline;
      for (const tint of entry.tints) {
        tint.material = highlight.tint;
        // It would take the warmth out of the light, and hide what is behind an unlocked door.
        tint.visible = !glow && !translucent;
      }
      badge.material = highlight.badge;
      if (translucent !== entry.translucent) {
        entry.translucent = translucent;
        for (const material of entry.materials) {
          material.transparent = translucent;
          material.opacity = translucent ? unlockedOpacity : 1;
          material.depthWrite = !translucent;
          material.needsUpdate = true;
        }
      }
      if (raised !== entry.raised) {
        entry.raised = raised;
        const factor = raised ? raisedHeight : 1 / raisedHeight;
        object.scale.y *= factor;
        for (const size of entry.outlineSizes) size.y *= factor;
        // The top stays where it is.
        object.position.y += (raised ? 1 : -1) * entry.bounds.max.y * (1 - raisedHeight);
      }

      entry.spinning = spin;
      // On the axis, the badge stays in place while the fan turns.
      if (spin) badge.position.setX(0).setZ(0);

      for (const { material, emissive, intensity } of lights) {
        material.emissive.copy(emissive);
        material.emissiveIntensity = intensity;
        if (!glow) continue;
        material.emissive.set(glowColor);
        material.emissiveIntensity = 0.9;
      }
      if (glow) object.add(entry.halo ??= this.makeHalo(entry));
      else entry.halo?.removeFromParent();

      entry.air ??= {};
      for (const kind of ['cold', 'hot'] as const) {
        if (air === kind) object.add(entry.air[kind] ??= this.makeAir(entry, airColors[kind]));
        else entry.air[kind]?.removeFromParent();
      }
    }
  }

  /** Moves fans and air. Call before each frame. */
  animate(seconds: number): void {
    for (const { item, object, spinning } of this.linked) {
      const key = `${item.id} ${item.kind}`; // what stops being a fan stops turning at once
      let spin = this.spins.get(key);
      if (!spin && !spinning) continue;
      if (!spin) this.spins.set(key, spin = { angle: 0, speed: 0 });
      // Fans gain and lose speed gradually.
      spin.speed += ((spinning ? fanSpeed : 0) - spin.speed) * Math.min(1, seconds * 2);
      spin.angle = (spin.angle + spin.speed * seconds) % (Math.PI * 2);
      object.rotation.y = item.rotation * Math.PI / 180 + spin.angle;
    }
    for (const texture of this.flows) texture.offset.y = (texture.offset.y - seconds * 0.55) % 1;
  }

  private makeHalo({ bounds, object, overScan }: LinkedObject): THREE.Sprite {
    const texture = this.texture(128, 128, (context) => {
      const gradient = context.createRadialGradient(64, 64, 4, 64, 64, 64);
      gradient.addColorStop(0, 'rgba(255, 236, 170, 0.95)');
      gradient.addColorStop(0.35, 'rgba(255, 214, 120, 0.5)');
      gradient.addColorStop(1, 'rgba(255, 200, 90, 0)');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 128, 128);
    });
    const material = new THREE.SpriteMaterial({ map: texture, depthWrite: false, depthTest: !overScan });
    material.addEventListener('dispose', () => texture.dispose());
    this.materials.add(material);
    const halo = new THREE.Sprite(material);
    const size = bounds.getSize(new THREE.Vector3());
    const width = THREE.MathUtils.clamp(Math.max(size.x, size.z) * 3.9, 1.04, 2.6);
    // The light of a lamp is in its shade.
    const y = bounds.min.y + size.y * (size.y > size.x * 1.5 ? 0.85 : 0.5);
    halo.position.copy(this.inObject(object, 0, y, 0));
    halo.scale.set(width / object.scale.x, width / object.scale.y, 1);
    halo.renderOrder = 1;
    halo.raycast = () => undefined;
    return halo;
  }

  /** Two sheets of streaks that leave the front of the unit and bend down. */
  private makeAir({ bounds, object, overScan, airBack }: LinkedObject, color: number): THREE.Mesh {
    const size = bounds.getSize(new THREE.Vector3());
    const elevation = object.position.y;
    const standing = elevation + bounds.min.y < 0.6;
    const top = bounds.min.y + size.y * (standing ? 0.8 : 0.15);
    const fall = Math.min(0.9, Math.max(0, elevation + top - 0.05));
    const rows = 14, columns = 1;
    const positions: number[] = [], uvs: number[] = [], colors: number[] = [], index: number[] = [];
    const tone = new THREE.Color(color);
    [[1, 0.55], [0.55, 1]].forEach(([reach, drop], sheet) => {
      const first = positions.length / 3;
      for (let row = 0; row <= rows; row++) {
        const along = row / rows;
        for (let column = 0; column <= columns; column++) {
          const side = column / columns - 0.5;
          positions.push(side * size.x * (0.85 + along * 0.35), top - fall * drop * along * along, size.z / 2 + reach * along);
          uvs.push(column * Math.max(1, Math.round(size.x / 0.9)) + sheet * 0.37, along * 1.2);
          // The air fades in at the unit and out into the room.
          colors.push(tone.r, tone.g, tone.b, Math.min(1, along * 8) * (1 - along) ** 0.7);
        }
      }
      for (let row = 0; row < rows; row++) {
        const a = first + row * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    geometry.setIndex(index);
    const texture = this.texture(256, 256, (context) => {
      context.strokeStyle = '#ffffff';
      context.lineCap = 'round';
      for (let i = 0; i < 8; i++) {
        const x = 16 + i * 32, y = (i * 97) % 256;
        context.lineWidth = i % 2 ? 9 : 13;
        // Streaks that cross the edge continue on the other side.
        for (const shift of [-256, 0, 256]) {
          context.beginPath();
          for (let step = 0; step <= 20; step++) {
            context.lineTo(x + Math.sin(step / 20 * Math.PI * 2) * 7, y + shift + step * 7);
          }
          context.stroke();
        }
      }
    });
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    this.flows.push(texture);
    const material = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, transparent: true, opacity: 0.85,
      side: THREE.DoubleSide, depthWrite: false, depthTest: !overScan });
    material.addEventListener('dispose', () => texture.dispose());
    this.geometries.add(geometry);
    this.materials.add(material);
    const air = new THREE.Mesh(geometry, material);
    air.scale.set(1 / object.scale.x, 1 / object.scale.y, 1 / object.scale.z);
    if (airBack) air.rotation.y = Math.PI;
    air.renderOrder = 1;
    air.raycast = () => undefined;
    return air;
  }

  private inObject(object: THREE.Object3D, x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).divide(object.scale);
  }

  private texture(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (context) draw(context);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  private highlightMaterials(color: number): Highlight {
    // The object marks its pixels in the stencil buffer, also where something hides it. The outline
    // fills the pixels around them and the tint covers each of them once.
    const overlay = { color, transparent: true, depthTest: false, depthWrite: false, stencilWrite: true, stencilRef: 1 };
    const outline = new THREE.MeshBasicMaterial({ ...overlay, stencilFunc: THREE.NotEqualStencilFunc });
    const tint = new THREE.MeshBasicMaterial({ ...overlay, opacity: 0.3, stencilFunc: THREE.EqualStencilFunc, stencilZPass: THREE.IncrementStencilOp });
    const texture = this.texture(128, 128, (context) => {
      context.fillStyle = `#${new THREE.Color(color).getHexString()}`;
      context.strokeStyle = '#ffffff';
      context.lineWidth = 8;
      context.beginPath();
      context.arc(64, 64, 58, 0, Math.PI * 2);
      context.fill();
      context.stroke();
      // Power symbol.
      context.lineWidth = 11;
      context.lineCap = 'round';
      context.beginPath();
      context.arc(64, 68, 27, -Math.PI * 0.28, Math.PI * 1.28);
      context.moveTo(64, 32);
      context.lineTo(64, 62);
      context.stroke();
    });
    const badge = new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false });
    badge.addEventListener('dispose', () => texture.dispose());
    for (const material of [outline, tint, badge]) this.materials.add(material);
    return { outline, tint, badge };
  }

  private highlight(item: HouseObject, object: THREE.Group, size: THREE.Box3, overScan: boolean): void {
    const materials = this.highlights!.normal;
    object.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(object);
    const outlines: THREE.Mesh[] = [], tints: THREE.Mesh[] = [], outlineSizes: THREE.Vector3[] = [];
    const meshes: THREE.Mesh[] = [];
    object.traverse((node) => { if (node instanceof THREE.Mesh) meshes.push(node); });
    for (const mesh of meshes) {
      Object.assign(mesh.material as THREE.Material, {
        stencilWrite: true, stencilRef: 1, stencilZPass: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp,
        // Win against the scanned surface that the object coincides with.
        ...(overScan ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 } : {}),
      });
      mesh.geometry.computeBoundingBox();
      const size = mesh.geometry.boundingBox!.getSize(new THREE.Vector3()).multiply(mesh.getWorldScale(new THREE.Vector3()));
      const outline = new THREE.Mesh(mesh.geometry, materials.outline);
      outline.renderOrder = 2;
      const tint = new THREE.Mesh(mesh.geometry, materials.tint);
      tint.renderOrder = 3;
      mesh.add(outline, tint);
      this.outlines.push({ mesh: outline, size });
      outlineSizes.push(size);
      outlines.push(outline);
      tints.push(tint);
    }
    const badge = new THREE.Sprite(materials.badge);
    const top = bounds.getCenter(new THREE.Vector3()).setY(bounds.max.y);
    badge.position.copy(object.worldToLocal(top));
    badge.center.set(0.5, -0.25);
    badge.scale.setScalar(0.3);
    badge.renderOrder = 4;
    object.add(badge);
    this.badges.push(badge);
    const bright = meshes.filter((mesh) => mesh.userData['light']);
    this.linked.push({
      item, object, overScan, bounds: size, badge, outlines, tints, spinning: false,
      materials: meshes.map((mesh) => mesh.material as THREE.Material), outlineSizes, translucent: false, raised: false,
      airBack: item.x * Math.sin(object.rotation.y) + item.z * Math.cos(object.rotation.y) > 0.01,
      lights: (bright.length ? bright : meshes).map((mesh) => {
        const material = mesh.material as THREE.MeshStandardMaterial;
        return { material, emissive: material.emissive.clone(), intensity: material.emissiveIntensity };
      }),
    });
  }

  private buildRoom(room: HouseRoom): void {
    const height = Math.min(room.height || 2.1, 3);
    const wall = room.wallColor || '#e8e1cf';
    const floor = this.box(room.width, 0.12, room.depth, room.floorColor || '#d4b89d');
    floor.position.set(room.x, -0.06, room.z);
    this.group.add(floor);
    // The inner faces of the two far walls lie on the room bounds.
    const back = this.box(room.width + 0.09, height, 0.09, wall);
    back.position.set(room.x - 0.045, height / 2, room.z - room.depth / 2 - 0.045);
    this.group.add(back);
    const side = this.box(0.09, height, room.depth, wall);
    side.position.set(room.x - room.width / 2 - 0.045, height / 2, room.z);
    this.group.add(side);
    if (room.panelColor) {
      const panel = Math.min(room.panelHeight || 1, height);
      const lower = this.box(room.width, panel, 0.02, room.panelColor);
      lower.position.set(room.x, panel / 2, room.z - room.depth / 2 + 0.01);
      this.group.add(lower);
      const left = this.box(0.02, panel, room.depth, room.panelColor);
      left.position.set(room.x - room.width / 2 + 0.01, panel / 2, room.z);
      this.group.add(left);
      // Grooves make paneling readable as wood boards.
      const groove = new THREE.Color(room.panelColor).multiplyScalar(0.7);
      for (let offset = 0.2; offset < room.width; offset += 0.2) {
        const line = this.box(0.012, panel, 0.004, groove);
        line.position.set(room.x - room.width / 2 + offset, panel / 2, room.z - room.depth / 2 + 0.022);
        this.group.add(line);
      }
      for (let offset = 0.2; offset < room.depth; offset += 0.2) {
        const line = this.box(0.004, panel, 0.012, groove);
        line.position.set(room.x - room.width / 2 + 0.022, panel / 2, room.z - room.depth / 2 + offset);
        this.group.add(line);
      }
    }
  }

  /** Room names lying on the plan. */
  label(layout: HouseLayout): void {
    if (layout.rooms.length < 2) return;
    for (const room of layout.rooms) {
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 96;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.font = 'bold 56px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.lineWidth = 12;
      context.strokeStyle = '#ffffff';
      context.fillStyle = '#22302b';
      context.strokeText(room.name, 256, 48, 500);
      context.fillText(room.name, 256, 48, 500);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const width = Math.min(3, Math.max(1.2, room.width * 0.9));
      const geometry = new THREE.PlaneGeometry(width, width * 96 / 512);
      const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthTest: false });
      material.addEventListener('dispose', () => texture.dispose());
      this.geometries.add(geometry);
      this.materials.add(material);
      const sign = new THREE.Mesh(geometry, material);
      sign.rotation.x = -Math.PI / 2;
      sign.position.set(room.x, 3.5, room.z);
      sign.renderOrder = 1;
      sign.raycast = () => undefined;
      this.group.add(sign);
    }
  }

  private mesh(geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.Mesh {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
    this.geometries.add(geometry);
    this.materials.add(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  private box(width: number, height: number, depth: number, color: THREE.ColorRepresentation): THREE.Mesh {
    const mesh = this.mesh(new THREE.BoxGeometry(width, height, depth), color);
    // Thin outlines keep neighbouring shapes of similar color readable.
    if (Math.max(width, height, depth) > 0.25) {
      const edges = new THREE.EdgesGeometry(mesh.geometry);
      const material = new THREE.LineBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.55), transparent: true, opacity: 0.6 });
      this.geometries.add(edges);
      this.materials.add(material);
      const lines = new THREE.LineSegments(edges, material);
      lines.raycast = () => undefined;
      mesh.add(lines);
    }
    return mesh;
  }

  private primitive(shape: string | undefined, w: number, h: number, d: number, color: string): THREE.Mesh {
    if (shape === 'cylinder') {
      const mesh = this.mesh(new THREE.CylinderGeometry(w / 2, w / 2, h, 20), color);
      mesh.scale.z = d / w;
      return mesh;
    }
    if (shape === 'sphere') {
      const mesh = this.mesh(new THREE.SphereGeometry(w / 2, 18, 12), color);
      mesh.scale.set(1, h / w, d / w);
      return mesh;
    }
    return this.box(w, h, d, color);
  }

  private makeParts(item: HouseObject): THREE.Group {
    const group = new THREE.Group();
    for (const part of item.parts ?? []) {
      const mesh = this.primitive(part.shape, part.width, part.height, part.depth, part.color || item.color || '#b7c4b8');
      mesh.position.set(part.x, part.y + part.height / 2, part.z);
      group.add(mesh);
    }
    group.position.y = this.elevation(item);
    return group;
  }

  private elevation(item: HouseObject): number {
    return item.elevation ?? (item.kind === 'fan' || item.kind === 'bulb' ? 2.4 : item.kind === 'ac' ? 2 :
      item.kind === 'switch' || item.kind === 'outlet' || item.kind === 'window' ? 1.1 : 0);
  }

  private makeObject(item: HouseObject): THREE.Group {
    const [w, h, d] = sizes[item.kind];
    const color = item.color || (item.deviceKey ? '#41967b' : '#b7c4b8');
    const group = new THREE.Group();
    const add = (mesh: THREE.Mesh, y: number) => { mesh.position.y = y; group.add(mesh); };
    const light = (mesh: THREE.Mesh) => { mesh.userData['light'] = true; return mesh; };
    if (item.kind === 'bed') {
      add(this.box(w, h * 0.55, d, '#866955'), h * 0.275);
      add(this.box(w * 0.98, h * 0.3, d * 0.98, '#ece6dc'), h * 0.7);
      const blanket = this.box(w * 0.98, h * 0.15, d * 0.57, color);
      blanket.position.set(0, h * 0.925, d * 0.17);
      group.add(blanket);
      for (const x of [-w * 0.23, w * 0.23]) {
        const pillow = this.box(w * 0.4, h * 0.18, d * 0.20, '#f2eee5');
        pillow.position.set(x, h * 0.94, -d * 0.32);
        group.add(pillow);
      }
    } else if (item.kind === 'bookshelf') {
      for (const x of [-w * 0.47, w * 0.47]) {
        const side = this.box(w * 0.06, h, d, color);
        side.position.set(x, h / 2, 0);
        group.add(side);
      }
      for (let i = 0; i <= 4; i++) {
        add(this.box(w, h * 0.025, d, color), h * (0.02 + i * 0.24));
        if (i < 4) {
          for (let j = 0; j < 5; j++) {
            const book = this.box(w * 0.1, h * 0.15, d * 0.65, ['#ab7e68', '#8e9b86', '#d2bd9b', '#a69e94', '#765843'][j]);
            book.position.set(-w * 0.3 + j * w * 0.14, h * (0.11 + i * 0.24), 0);
            group.add(book);
          }
        }
      }
    } else if (item.kind === 'window') {
      add(this.box(w, h, d, '#816a54'), h / 2);
      add(this.box(w * 0.85, h * 0.82, d * 1.1, '#a7beb9'), h / 2);
      add(this.box(w * 0.06, h * 0.82, d * 1.2, '#ddd5c5'), h / 2);
    } else if (item.kind === 'lamp') {
      add(this.mesh(new THREE.CylinderGeometry(0.035, 0.035, h * 0.7, 8), color), h * 0.35);
      add(light(this.mesh(new THREE.CylinderGeometry(w * 0.3, w / 2, h * 0.3, 8), color)), h * 0.85);
      add(this.box(w, 0.05, d, color), 0.025);
    } else if (item.kind === 'bulb') {
      add(light(this.mesh(new THREE.SphereGeometry(w / 2, 8, 6), color)), h * 0.65);
      add(this.box(w * 0.5, h * 0.35, d * 0.5, '#727878'), h * 0.175);
    } else if (item.kind === 'fan') {
      add(this.box(w, h * 0.3, d * 0.18, color), h / 2);
      add(this.box(w * 0.18, h * 0.3, d, color), h / 2);
    } else {
      add(this.primitive(item.kind === 'other' ? item.shape : undefined, w, h, d, color), h / 2);
      if (item.kind === 'switch' || item.kind === 'outlet') {
        const detail = this.box(w * 0.4, h * 0.5, d * 0.3, '#606868');
        detail.position.set(0, h / 2, d * 0.6);
        group.add(detail);
      }
      if (item.kind === 'ac' || item.kind === 'garage-door') {
        for (let i = 1; i < 5; i++) {
          const line = this.box(w * 0.9, h * 0.025, d * 0.1, '#737b7b');
          line.position.set(0, h * i / 5, d * 0.55);
          group.add(line);
        }
      }
    }
    group.scale.set((item.width || w) / w, (item.height || h) / h, (item.depth || d) / d);
    group.position.y = this.elevation(item);
    return group;
  }
}
