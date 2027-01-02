import * as THREE from 'three';
import { wallTurn } from './house-catalog';
import type { DoorMove, HouseDrawing } from './house-catalog';
import { houseElevation, houseLook, houseSize, unscaledSize } from './house-drawing';
import { drawingMeshes } from './house-drawing-mesh';
import { houseEffects } from './house-effects';
import type { HouseDeviceState } from './house-effects';
import type { HouseLayout, HouseObject, HousePart, HouseRoom } from './house3d.service';

export interface HouseModelOptions {
  /** The object being edited. */
  active?: string;
  /** Devices that can be controlled; objects linked to them are highlighted. */
  linked?: ReadonlySet<string>;
  /** Leave out rooms and furniture, so that the highlighted objects can be laid over the scan. */
  linkedOnly?: boolean;
}

interface Highlight { outline: THREE.Material; tint: THREE.Material; }

interface DoorLeaf { pivot: THREE.Object3D; move: DoorMove; scale: THREE.Vector3; }

/** Where a door stands, along X or along Z, in meters. */
interface Doorway { alongX: boolean; x: number; z: number; width: number; height: number; }

/** An object that represents a device, with what changes along with the device. */
interface LinkedObject {
  item: HouseObject;
  object: THREE.Group;
  overScan: boolean;
  /** In meters around the object's own origin. */
  bounds: THREE.Box3;
  /** Quarter turns from the object's own front to the side that the air leaves. */
  front: number;
  /** The part that turns, if not all of it. */
  rotor?: THREE.Object3D;
  /** Height of what lights up, in meters above the object's origin. */
  lightHeight?: number;
  badge: THREE.Sprite;
  outlines: THREE.Mesh[];
  tints: THREE.Mesh[];
  /** What lights up, with its look while the light is off. */
  lights: { material: THREE.MeshStandardMaterial; emissive: THREE.Color; intensity: number }[];
  halo?: THREE.Sprite;
  air?: Partial<Record<'cold' | 'hot', THREE.Mesh>>;
  spinning: boolean;
  outlineSizes: THREE.Vector3[];
  raised: boolean;
  /** What moves when the door opens. */
  leaves: DoorLeaf[];
  swung: boolean;
  /** How far the leaves are open now, from 0 to 1. */
  opened: number;
  /** Shown on a screen while it is on. */
  picture?: THREE.Mesh;
}

const highlightColor = 0x0a84ff;
const switchedOnColor = 0x1fa64a;
const boundingBoxColor = 0xff6d00;
const glowColor = 0xffc96b;
const airColors = { cold: 0x2f9bff, hot: 0xff8a1f };
const fanSpeed = 7;
const outlinePixels = 3;
const badgePixels = 30;
/** Seconds that a door takes to open or close. */
const doorTime = 0.9;
const iconFont = '"Material Icons"';
const screenWords = /\b(tv|television|televis[aã]o|televisor|flat screen)\b/i;
/** How much of an open garage door remains in view, at its top. */
const raisedHeight = 0.12;
const wallThickness = 0.09;

/** Doors that stand on the floor and run along a wall. */
function findDoorways({ rooms }: HouseLayout): Doorway[] {
  return rooms.flatMap((room) => room.objects.filter((item) => item.kind === 'door').flatMap((item) => {
    const [width, height, depth] = houseSize(item);
    // Doors that were drawn from a scan can run along their own depth.
    const turn = (((item.rotation + (depth > width ? 90 : 0)) % 180) + 180) % 180, alongX = turn < 20 || turn > 160;
    if (houseElevation(item) > 0.1 || !alongX && Math.abs(turn - 90) > 20) return [];
    return [{ alongX, x: room.x + item.x, z: room.z + item.z, width: Math.max(width, depth), height }];
  }));
}

/** From, to and top of the doors on one wall, in order. Neighbouring rooms each have a wall of their own there. */
function gapsIn(doorways: Doorway[], alongX: boolean, wall: number): [number, number, number][] {
  return doorways.filter((door) => door.alongX === alongX && Math.abs((alongX ? door.z : door.x) - wall) < 0.3)
    .map((door): [number, number, number] => {
      const middle = alongX ? door.x : door.z;
      return [middle - door.width / 2, middle + door.width / 2, door.height];
    }).sort((a, b) => a[0] - b[0]);
}

/** What is on television: the sun sets behind mountains and a lake. */
function drawLandscape(context: CanvasRenderingContext2D): void {
  const sky = context.createLinearGradient(0, 0, 0, 190);
  sky.addColorStop(0, '#3b4fa0');
  sky.addColorStop(0.55, '#f0758a');
  sky.addColorStop(1, '#ffc65c');
  context.fillStyle = sky;
  context.fillRect(0, 0, 512, 288);
  context.fillStyle = '#fff3b8';
  context.beginPath();
  context.arc(330, 132, 34, 0, Math.PI * 2);
  context.fill();
  const shape = (color: string, points: [number, number][]) => {
    context.fillStyle = color;
    context.beginPath();
    for (const [x, y] of points) context.lineTo(x, y);
    context.fill();
  };
  shape('#7a4f8f', [[0, 150], [70, 92], [130, 140], [205, 70], [290, 160], [370, 118], [440, 156], [512, 104], [512, 200], [0, 200]]);
  shape('#f7e4ea', [[184, 90], [205, 70], [227, 93], [212, 88], [203, 98]]);
  shape('#3f3566', [[0, 176], [90, 140], [180, 186], [300, 166], [400, 190], [512, 158], [512, 206], [0, 206]]);
  shape('#2c7c9c', [[0, 200], [512, 200], [512, 288], [0, 288]]);
  context.fillStyle = '#ffd98a';
  for (let i = 0; i < 6; i++) context.fillRect(330 - 46 + i * 7, 208 + i * 13, 92 - i * 14, 5);
  shape('#1d4a3a', [[0, 236], [90, 250], [190, 288], [0, 288]]);
  for (const [x, y, size] of [[34, 246, 92], [82, 262, 70], [472, 290, 104]]) {
    for (const [up, wide] of [[0, 0.3], [0.28, 0.24], [0.55, 0.17]]) shape('#143a30', [[x - size * wide, y - size * up], [x, y - size * (up + 0.45)], [x + size * wide, y - size * up]]);
  }
}

/** Builds the illustrated house from local primitives. Shared by the viewer and AI comparisons. */
export class HouseModel {
  readonly group = new THREE.Group();
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  /** Control markers above linked objects. */
  readonly badges: THREE.Sprite[] = [];
  private active = '';
  private readonly outlines: { mesh: THREE.Mesh; size: THREE.Vector3 }[] = [];
  private readonly linked: LinkedObject[] = [];
  private readonly flows: THREE.Texture[] = [];
  private highlights?: { normal: Highlight; on: Highlight };
  /** Kept between builds, so that fans do not jump while the house is edited. */
  private readonly spins = new Map<string, { angle: number; speed: number }>();
  private readonly doors = new Map<string, number>();
  private readonly badgeMaterials = new Map<string, THREE.SpriteMaterial>();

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
    this.badgeMaterials.clear();
    this.highlights = undefined;
  }

  /** Turned and resized along with the object, and visible through other objects. */
  private makeBoundingBox(object: THREE.Group, bounds: THREE.Box3): THREE.LineSegments {
    const size = bounds.getSize(new THREE.Vector3()).addScalar(0.02), center = bounds.getCenter(new THREE.Vector3());
    const block = new THREE.BoxGeometry(size.x, size.y, size.z);
    const geometry = new THREE.EdgesGeometry(block);
    block.dispose();
    const material = new THREE.LineBasicMaterial({ color: boundingBoxColor, depthTest: false, depthWrite: false, transparent: true });
    this.geometries.add(geometry);
    this.materials.add(material);
    const box = new THREE.LineSegments(geometry, material);
    box.position.copy(this.inObject(object, center.x, center.y, center.z));
    box.scale.set(1, 1, 1).divide(object.scale);
    box.renderOrder = 5;
    box.raycast = () => undefined;
    return box;
  }

  build(layout: HouseLayout, { active = '', linked, linkedOnly = false }: HouseModelOptions = {}): void {
    this.clear();
    this.active = active;
    if (linked?.size) this.highlights = { normal: this.highlightMaterials(highlightColor), on: this.highlightMaterials(switchedOnColor) };
    const doorways = linkedOnly ? [] : findDoorways(layout);
    for (const room of layout.rooms) {
      if (!linkedOnly) this.buildRoom(room, doorways);
      for (const item of room.objects) {
        const controllable = !!item.deviceKey && !!linked?.has(item.deviceKey);
        if (linkedOnly && !controllable) continue;
        const object = this.draw(item);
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
        if (item.id === active) object.add(this.makeBoundingBox(object, bounds));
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
      const state = states.get(item.deviceKey!);
      const { spin, air, green, glow, raised, swung, icon } = houseEffects(item.kind, state);
      const highlight = this.highlights![green ? 'on' : 'normal'];
      for (const outline of entry.outlines) outline.material = highlight.outline;
      for (const tint of entry.tints) {
        tint.material = highlight.tint;
        // It would take the warmth out of the light, and the colors out of the picture.
        tint.visible = !glow && !(entry.picture && state?.on);
      }
      badge.material = this.badgeMaterial(icon, green ? switchedOnColor : highlightColor);
      if (entry.picture) entry.picture.visible = !!state?.on;
      entry.swung = swung;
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
      if (spin && !entry.rotor) badge.position.setX(0).setZ(0);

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

  /** Moves fans, doors and air. Call before each frame. */
  animate(seconds: number, reducedMotion = false): void {
    for (const entry of this.linked) {
      if (!entry.leaves.length) continue;
      const { item, leaves, opened } = entry;
      // While it is edited, a door stays within its bounding box.
      const target = entry.swung && item.id !== this.active ? 1 : 0;
      // A door that was open before the house came into view does not move.
      const before = this.doors.get(item.id) ?? target, step = reducedMotion ? 1 : seconds / doorTime;
      const now = before + THREE.MathUtils.clamp(target - before, -step, step);
      this.doors.set(item.id, now);
      if (now === opened) continue;
      entry.opened = now;
      for (const leaf of leaves) this.moveLeaf(leaf, THREE.MathUtils.smoothstep(now, 0, 1));
    }
    // Slow motion still tells what is on.
    if (reducedMotion) seconds *= 0.15;
    for (const { item, object, spinning, rotor } of this.linked) {
      const key = `${item.id} ${item.kind}`; // what stops being a fan stops turning at once
      let spin = this.spins.get(key);
      if (!spin && !spinning) continue;
      if (!spin) this.spins.set(key, spin = { angle: 0, speed: 0 });
      // Fans gain and lose speed gradually.
      spin.speed += ((spinning ? fanSpeed : 0) - spin.speed) * Math.min(1, seconds * 2);
      spin.angle = (spin.angle + spin.speed * seconds) % (Math.PI * 2);
      if (rotor) rotor.rotation[rotor.userData['spin'] === 'z' ? 'z' : 'y'] = spin.angle;
      // While it is edited, a fan that turns as a whole would take its axes and bounding box along.
      else object.rotation.y = item.rotation * Math.PI / 180 + (item.id === this.active ? 0 : spin.angle);
    }
    for (const texture of this.flows) texture.offset.y = (texture.offset.y - seconds * 0.55) % 1;
  }

  private moveLeaf({ pivot, move, scale }: DoorLeaf, opened: number): void {
    const { matrix } = pivot;
    if ('slide' in move) matrix.makeTranslation(move.slide * opened, 0, 0);
    // A resized door keeps its own width while it turns.
    else matrix.makeTranslation(move.hinge, 0, 0)
      .scale(new THREE.Vector3(1, 1, 1).divide(scale))
      .multiply(new THREE.Matrix4().makeRotationY(move.by * opened * Math.PI / 2))
      .scale(scale)
      .multiply(new THREE.Matrix4().makeTranslation(-move.hinge, 0, 0));
    pivot.matrixWorldNeedsUpdate = true;
  }

  /** Finds what moves when a door opens. A door without known leaves turns as a whole. */
  private doorLeaves(item: HouseObject, object: THREE.Group, front: number): DoorLeaf[] {
    const look = houseLook(item);
    if (item.kind !== 'door' || 'drawing' in look && look.drawing.id === 'door-opening') return [];
    const pivots: THREE.Object3D[] = [];
    object.traverse((node) => { if (node.userData['opens']) pivots.push(node); });
    if (!pivots.length) {
      // Seen from the side it opens to, so that x runs along the door.
      const turned = new THREE.Group(), pivot = new THREE.Group(), back = new THREE.Group();
      turned.rotation.y = front * Math.PI / 2;
      back.rotation.y = -turned.rotation.y;
      back.add(...object.children);
      pivot.add(back);
      turned.add(pivot);
      object.add(turned);
      const pieces = this.pieces(object, turned), whole = pieces.reduce((box, piece) => box.union(piece.box), new THREE.Box3());
      const width = whole.max.x - whole.min.x, middle = (whole.max.x + whole.min.x) / 2;
      // The hinges are across from the handle.
      const handle = pieces.map(({ box }) => ({ size: box.getSize(new THREE.Vector3()), x: box.getCenter(new THREE.Vector3()).x - middle }))
        .find(({ size, x }) => Math.abs(x) > width * 0.25 && size.x < width * 0.3 && size.y < (whole.max.y - whole.min.y) * 0.3);
      const left = !handle || handle.x > 0;
      pivot.userData['opens'] = { hinge: left ? whole.min.x : whole.max.x, by: left ? -1 : 1 } satisfies DoorMove;
      pivots.push(pivot);
    }
    return pivots.map((pivot) => {
      pivot.matrixAutoUpdate = false;
      const scale = object.scale.clone();
      if (Math.abs(Math.sin(pivot.parent!.rotation.y)) > 0.5) scale.set(scale.z, scale.y, scale.x);
      return { pivot, move: pivot.userData['opens'] as DoorMove, scale };
    });
  }

  /** The meshes in an object, and their boxes as seen from a node with axes along the same directions. */
  private pieces(object: THREE.Object3D, from: THREE.Object3D): { mesh: THREE.Mesh; box: THREE.Box3 }[] {
    const pieces: { mesh: THREE.Mesh; box: THREE.Box3 }[] = [];
    object.updateMatrixWorld(true);
    const inside = from.matrixWorld.clone().invert();
    object.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh)) return;
      mesh.geometry.computeBoundingBox();
      pieces.push({ mesh, box: mesh.geometry.boundingBox!.clone().applyMatrix4(inside.clone().multiply(mesh.matrixWorld)) });
    });
    return pieces;
  }

  /** A picture for the front of a television, hidden until it is on. */
  private makePicture(item: HouseObject, object: THREE.Group, front: number, overScan: boolean): THREE.Mesh | undefined {
    let parent: THREE.Object3D | undefined, size: THREE.Vector3 | undefined, at: THREE.Vector3 | undefined;
    object.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.userData['screen']) return;
      node.geometry.computeBoundingBox();
      parent = node;
      size = node.geometry.boundingBox!.getSize(new THREE.Vector3());
      at = new THREE.Vector3(0, 0, size!.z / 2);
    });
    if (!parent) {
      // A television that was drawn from a scan has no known screen; its largest part faces the room.
      if (item.kind !== 'other' || !('parts' in houseLook(item)) || !screenWords.test(item.label ?? '')) return undefined;
      const view = new THREE.Group();
      view.rotation.y = front * Math.PI / 2;
      object.add(view);
      const boxes = this.pieces(object, view).map(({ box }) => box);
      const area = (box: THREE.Box3) => (box.max.x - box.min.x) * (box.max.y - box.min.y);
      const largest = boxes.reduce((a, b) => area(b) > area(a) ? b : a);
      parent = view;
      size = largest.getSize(new THREE.Vector3()).multiply(new THREE.Vector3(0.94, 0.9, 1));
      // In front of a glass that is a part of its own.
      at = largest.getCenter(new THREE.Vector3()).setZ(Math.max(...boxes.filter((box) => area(box) > area(largest) / 2).map((box) => box.max.z)));
    }
    const geometry = new THREE.PlaneGeometry(size!.x, size!.y);
    const texture = this.texture(512, 288, drawLandscape);
    // It gives light, so the lamps of the house do not change it.
    const material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, depthTest: !overScan });
    material.addEventListener('dispose', () => texture.dispose());
    this.geometries.add(geometry);
    this.materials.add(material);
    const picture = new THREE.Mesh(geometry, material);
    picture.position.copy(at!).setZ(at!.z + 0.006);
    picture.visible = false;
    picture.raycast = () => undefined;
    parent!.add(picture);
    return picture;
  }

  private makeHalo({ bounds, object, overScan, lightHeight }: LinkedObject): THREE.Sprite {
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
    const y = lightHeight ?? bounds.min.y + size.y * (size.y > size.x * 1.5 ? 0.85 : 0.5);
    halo.position.copy(this.inObject(object, 0, y, 0));
    halo.scale.set(width / object.scale.x, width / object.scale.y, 1);
    halo.renderOrder = 1;
    halo.raycast = () => undefined;
    return halo;
  }

  /** Two sheets of streaks that leave the front of the unit and bend down. */
  private makeAir({ bounds, object, overScan, front }: LinkedObject, color: number): THREE.Mesh {
    const size = bounds.getSize(new THREE.Vector3());
    const scale = object.scale.clone();
    if (front % 2) for (const axes of [size, scale]) axes.set(axes.z, axes.y, axes.x);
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
    air.scale.set(1 / scale.x, 1 / scale.y, 1 / scale.z);
    air.rotation.y = front * Math.PI / 2;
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
    for (const material of [outline, tint]) this.materials.add(material);
    return { outline, tint };
  }

  /** The icon of a device, as on its card. */
  private badgeMaterial(icon: string, color: number): THREE.SpriteMaterial {
    const key = `${icon} ${color}`;
    let badge = this.badgeMaterials.get(key);
    if (badge) return badge;
    const font = `78px ${iconFont}`;
    const draw = (context: CanvasRenderingContext2D) => {
      context.fillStyle = `#${new THREE.Color(color).getHexString()}`;
      context.strokeStyle = '#ffffff';
      context.lineWidth = 8;
      context.beginPath();
      context.arc(64, 64, 58, 0, Math.PI * 2);
      context.fill();
      context.stroke();
      if (!document.fonts.check(font)) return;
      context.font = font;
      context.fillStyle = '#ffffff';
      context.textAlign = 'center';
      context.textBaseline = 'alphabetic';
      // A name that the font does not know would be written out.
      context.fillText(context.measureText(icon).width < 100 ? icon : 'devices_other', 64, 64 + 39);
    };
    const texture = this.texture(128, 128, draw);
    if (!document.fonts.check(font)) void document.fonts.load(font).then(() => {
      const context = (texture.image as HTMLCanvasElement).getContext('2d');
      if (context) draw(context);
      texture.needsUpdate = true;
    }, () => undefined);
    badge = new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false });
    badge.addEventListener('dispose', () => texture.dispose());
    this.materials.add(badge);
    this.badgeMaterials.set(key, badge);
    return badge;
  }

  private highlight(item: HouseObject, object: THREE.Group, size: THREE.Box3, overScan: boolean): void {
    const materials = this.highlights!.normal;
    const extent = size.getSize(new THREE.Vector3());
    // Units on the floor were drawn with a known front; others face the room.
    const look = houseLook(item);
    const front = 'drawing' in look && !look.drawing.mount ? 0 : wallTurn(item, extent.x, extent.z);
    const leaves = this.doorLeaves(item, object, front);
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
    const picture = this.makePicture(item, object, front, overScan);
    const badge = new THREE.Sprite(this.badgeMaterial('devices_other', highlightColor));
    const top = bounds.getCenter(new THREE.Vector3()).setY(bounds.max.y);
    badge.position.copy(object.worldToLocal(top));
    badge.center.set(0.5, -0.25);
    badge.scale.setScalar(0.3);
    badge.renderOrder = 4;
    object.add(badge);
    this.badges.push(badge);
    const bright = meshes.filter((mesh) => mesh.userData['light']);
    const light = new THREE.Box3();
    for (const mesh of bright) light.union(new THREE.Box3().setFromObject(mesh));
    let rotor: THREE.Object3D | undefined;
    object.traverse((node) => { if (node.userData['spin']) rotor = node; });
    this.linked.push({
      item, object, overScan, bounds: size, badge, outlines, tints, spinning: false,
      outlineSizes, raised: false, leaves, swung: false, opened: 0, picture,
      front, rotor, lightHeight: light.isEmpty() ? undefined : light.getCenter(new THREE.Vector3()).y - object.position.y,
      lights: (bright.length ? bright : meshes).map((mesh) => {
        const material = mesh.material as THREE.MeshStandardMaterial;
        return { material, emissive: material.emissive.clone(), intensity: material.emissiveIntensity };
      }),
    });
  }

  private buildRoom(room: HouseRoom, doorways: Doorway[]): void {
    const height = Math.min(room.height || 2.1, 3);
    const wall = room.wallColor || '#e8e1cf';
    const floor = this.box(room.width, 0.12, room.depth, room.floorColor || '#d4b89d');
    floor.position.set(room.x, -0.06, room.z);
    this.group.add(floor);
    // The inner faces of the two far walls lie on the room bounds.
    const left = room.x - room.width / 2, far = room.z - room.depth / 2;
    const backGaps = gapsIn(doorways, true, far - wallThickness / 2), sideGaps = gapsIn(doorways, false, left - wallThickness / 2);
    this.group.add(this.wall(true, left - wallThickness, far - wallThickness / 2, room.width + wallThickness, height, wallThickness, wall, backGaps));
    this.group.add(this.wall(false, left - wallThickness / 2, far, room.depth, height, wallThickness, wall, sideGaps));
    if (room.panelColor) {
      const panel = Math.min(room.panelHeight || 1, height);
      this.group.add(this.wall(true, left, far + 0.01, room.width, panel, 0.02, room.panelColor, backGaps));
      this.group.add(this.wall(false, left + 0.01, far, room.depth, panel, 0.02, room.panelColor, sideGaps));
      const inGap = (gaps: [number, number, number][], at: number) => gaps.some(([from, to]) => at > from && at < to);
      // Grooves make paneling readable as wood boards.
      const groove = new THREE.Color(room.panelColor).multiplyScalar(0.7);
      for (let offset = 0.2; offset < room.width; offset += 0.2) {
        if (inGap(backGaps, left + offset)) continue;
        const line = this.box(0.012, panel, 0.004, groove);
        line.position.set(room.x - room.width / 2 + offset, panel / 2, room.z - room.depth / 2 + 0.022);
        this.group.add(line);
      }
      for (let offset = 0.2; offset < room.depth; offset += 0.2) {
        if (inGap(sideGaps, far + offset)) continue;
        const line = this.box(0.004, panel, 0.012, groove);
        line.position.set(room.x - room.width / 2 + 0.022, panel / 2, room.z - room.depth / 2 + offset);
        this.group.add(line);
      }
    }
  }

  /** A wall that starts at x, z and runs along X or Z, open where doors stand. */
  private wall(alongX: boolean, x: number, z: number, length: number, height: number, thickness: number,
    color: THREE.ColorRepresentation, gaps: [number, number, number][]): THREE.Mesh {
    const start = alongX ? x : z, shape = new THREE.Shape().moveTo(0, 0);
    let reached = 0;
    for (const [from, to, top] of gaps) {
      const a = Math.max(reached, from - start), b = Math.min(length, to - start);
      if (b - a < 0.05) continue;
      // Something stays above every door, so that the wall is one piece.
      const lintel = Math.min(top, height - 0.05);
      shape.lineTo(a, 0).lineTo(a, lintel).lineTo(b, lintel).lineTo(b, 0);
      reached = b;
    }
    shape.lineTo(length, 0).lineTo(length, height).lineTo(0, height);
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false }).translate(0, 0, -thickness / 2);
    if (!alongX) geometry.rotateY(-Math.PI / 2);
    const wall = this.outlined(this.mesh(geometry, color), color);
    wall.position.set(x, 0, z);
    return wall;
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
    return Math.max(width, height, depth) > 0.25 ? this.outlined(mesh, color) : mesh;
  }

  /** Thin outlines keep neighbouring shapes of similar color readable. */
  private outlined(mesh: THREE.Mesh, color: THREE.ColorRepresentation): THREE.Mesh {
    const edges = new THREE.EdgesGeometry(mesh.geometry);
    const material = new THREE.LineBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.55), transparent: true, opacity: 0.6 });
    this.geometries.add(edges);
    this.materials.add(material);
    const lines = new THREE.LineSegments(edges, material);
    lines.raycast = () => undefined;
    mesh.add(lines);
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

  private draw(item: HouseObject): THREE.Group {
    const look = houseLook(item), size = unscaledSize(item);
    const group = 'drawing' in look ? this.makeDrawing(item, look.drawing, size) : this.makeParts(item, look.parts);
    if (item.scale) group.scale.multiply(new THREE.Vector3(...item.scale));
    group.position.y = houseElevation(item);
    return group;
  }

  private makeParts(item: HouseObject, parts: HousePart[]): THREE.Group {
    const group = new THREE.Group();
    for (const part of parts) {
      const mesh = this.primitive(part.shape, part.width, part.height, part.depth, part.color || item.color || '#b7c4b8');
      mesh.position.set(part.x, part.y + part.height / 2, part.z);
      group.add(mesh);
    }
    return group;
  }

  private makeDrawing(item: HouseObject, drawing: HouseDrawing, [width, height, depth]: [number, number, number]): THREE.Group {
    const turn = drawing.mount === 'wall' ? wallTurn(item, width, depth) : 0;
    if (turn % 2) [width, depth] = [depth, width];
    const meshes = drawingMeshes(drawing.parts({ ...item, width, height, depth }));
    meshes.rotation.y = turn * Math.PI / 2;
    meshes.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      this.geometries.add(node.geometry);
      this.materials.add(node.material);
    });
    const group = new THREE.Group();
    group.add(meshes);
    return group;
  }
}
