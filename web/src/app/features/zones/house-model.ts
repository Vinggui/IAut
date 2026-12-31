import * as THREE from 'three';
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

const highlightColor = 0x0a84ff;
const outlinePixels = 3;
const badgePixels = 30;

/** Builds the illustrated house from local primitives. Shared by the viewer and AI comparisons. */
export class HouseModel {
  readonly group = new THREE.Group();
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  /** Control markers above linked objects. */
  readonly badges: THREE.Sprite[] = [];
  private readonly outlines: { mesh: THREE.Mesh; size: THREE.Vector3 }[] = [];

  clear(): void {
    this.group.clear();
    this.geometries.forEach((geometry) => geometry.dispose());
    this.materials.forEach((material) => material.dispose());
    this.geometries.clear();
    this.materials.clear();
    this.badges.length = 0;
    this.outlines.length = 0;
  }

  build(layout: HouseLayout, { active = '', linked, linkedOnly = false }: HouseModelOptions = {}): void {
    this.clear();
    const highlight = linked?.size ? this.highlightMaterials() : undefined;
    for (const room of layout.rooms) {
      if (!linkedOnly) this.buildRoom(room);
      for (const item of room.objects) {
        const controllable = !!item.deviceKey && !!linked?.has(item.deviceKey);
        if (linkedOnly && !controllable) continue;
        const object = item.parts?.length ? this.makeParts(item) : this.makeObject(item);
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
        if (controllable && highlight) this.highlight(object, highlight, linkedOnly);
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

  private highlightMaterials(): { outline: THREE.Material; tint: THREE.Material; badge: THREE.SpriteMaterial } {
    // The object marks its pixels in the stencil buffer, also where something hides it. The outline
    // fills the pixels around them and the tint covers each of them once.
    const overlay = { color: highlightColor, transparent: true, depthTest: false, depthWrite: false, stencilWrite: true, stencilRef: 1 };
    const outline = new THREE.MeshBasicMaterial({ ...overlay, stencilFunc: THREE.NotEqualStencilFunc });
    const tint = new THREE.MeshBasicMaterial({ ...overlay, opacity: 0.3, stencilFunc: THREE.EqualStencilFunc, stencilZPass: THREE.IncrementStencilOp });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const context = canvas.getContext('2d');
    if (context) {
      context.fillStyle = `#${new THREE.Color(highlightColor).getHexString()}`;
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
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const badge = new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false });
    badge.addEventListener('dispose', () => texture.dispose());
    for (const material of [outline, tint, badge]) this.materials.add(material);
    return { outline, tint, badge };
  }

  private highlight(object: THREE.Group, materials: { outline: THREE.Material; tint: THREE.Material; badge: THREE.SpriteMaterial }, overScan: boolean): void {
    object.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(object);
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
    }
    const badge = new THREE.Sprite(materials.badge);
    const top = bounds.getCenter(new THREE.Vector3()).setY(bounds.max.y);
    badge.position.copy(object.worldToLocal(top));
    badge.center.set(0.5, -0.25);
    badge.scale.setScalar(0.3);
    badge.renderOrder = 4;
    object.add(badge);
    this.badges.push(badge);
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
      add(this.mesh(new THREE.CylinderGeometry(w * 0.3, w / 2, h * 0.3, 8), color), h * 0.85);
      add(this.box(w, 0.05, d, color), 0.025);
    } else if (item.kind === 'bulb') {
      add(this.mesh(new THREE.SphereGeometry(w / 2, 8, 6), color), h * 0.65);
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
