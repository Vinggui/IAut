import * as THREE from 'three';
import { disposeHouseScan, loadHouseScans } from './house-scan';
import type { PlacedScan } from './house-scan';
import { HouseModel } from './house-model';
import type { HouseLayout } from './house3d.service';

export interface HouseAgentAction {
  tool: 'plan' | 'elevation' | 'view' | 'measure' | 'ray' | 'mesh' | 'compare';
  from?: number[];
  to?: number[];
  min?: number[];
  max?: number[];
  center?: number[];
  look?: '+X' | '-X' | '+Z' | '-Z';
  clip?: number;
  height?: number;
  span?: number;
  fov?: number;
}
export interface HouseAgentImage { label: string; data: string; }
export interface HouseObservation { text: string; images: HouseAgentImage[]; }

type Look = '+X' | '-X' | '+Z' | '-Z';
type Point = [number, number, number];
/** Maps a world position to its horizontal and vertical value on a metric drawing. */
interface Axis { name: string; from: number; to: number; }
/** A free-standing thing found in the mesh, before anyone knows what it is. */
interface Shape { x: [number, number]; z: [number, number]; top: number; area: number; color: string; }

const round = (value: number) => Math.round(value * 100) / 100;
const hex = (r: number, g: number, b: number) => `#${new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace).getHexString()}`;

/**
 * Instruments for inspecting a complete scan. AI models cannot open a GLB themselves, so the
 * model chooses what to look at and this class answers from every triangle of the mesh.
 */
export class HouseScanLab {
  readonly facts: string;
  /** Column-major matrix from the coordinates in the first scan's file to those used here. */
  readonly transform: number[];
  private readonly bounds = new THREE.Box3();
  private readonly scanScene = new THREE.Scene();
  private readonly modelScene = new THREE.Scene();
  private readonly model = new HouseModel();
  /** World-space vertices, nine numbers per triangle. */
  private positions = new Float32Array();
  private areas = new Float32Array();
  private normals = new Float32Array();
  private colors = new Uint8Array();
  private shapes: Shape[] = [];
  private footprint = '';

  private constructor(private readonly scan: THREE.Group | null, private readonly renderer: THREE.WebGLRenderer) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    for (const scene of [this.scanScene, this.modelScene]) {
      scene.background = new THREE.Color('#e6ede3');
      const light = new THREE.DirectionalLight(0xffffff, 1.5);
      light.position.set(5, 10, 7);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x99a99b, 2), light);
    }
    // Scan textures already contain their lighting; lift the shaded sides of the model to match.
    this.modelScene.add(new THREE.AmbientLight(0xffffff, 1.3), this.model.group);
    if (scan) {
      this.scanScene.add(scan);
      this.bounds.setFromObject(scan);
      this.index(scan);
      this.shapes = this.findShapes();
    }
    this.facts = scan ? this.describe() : '';
    this.transform = scan?.children[0]?.children[0]?.matrixWorld.toArray() ?? [];
  }

  static async create(sources: PlacedScan[]): Promise<HouseScanLab> {
    const scan = sources.length ? await loadHouseScans(sources) : null;
    let renderer: THREE.WebGLRenderer | undefined;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      return new HouseScanLab(scan, renderer);
    } catch (error) {
      if (scan) disposeHouseScan(scan);
      renderer?.dispose();
      throw error;
    }
  }

  dispose(): void {
    this.model.clear();
    if (this.scan) disposeHouseScan(this.scan);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  /** The overview every scan analysis starts from: lasting evidence first, then first impressions. */
  overview(): { survey: HouseAgentImage[]; lasting: HouseAgentImage[]; first: HouseAgentImage[] } {
    const size = this.bounds.getSize(new THREE.Vector3());
    const center = this.bounds.getCenter(new THREE.Vector3());
    const eye = Math.min(this.bounds.max.y - 0.1, 1.6);
    const plan = this.plan({ tool: 'plan', height: Math.min(1.2, size.y * 0.5) }, true).images[0];
    const looks = ['-Z', '-X', '+X', '+Z'] as const;
    const survey = [plan, ...looks.flatMap((look) => this.elevation({ tool: 'elevation', look }, 960).images)];
    // Smaller, because these stay in the model's limited context throughout.
    const lasting = [plan, ...looks.flatMap((look) => this.elevation({ tool: 'elevation', look }, 560).images)];
    const first = [
      // Below any ceiling, so closed scans open up like cutaway ones.
      ...this.plan({ tool: 'plan', height: Math.min(2.1, size.y * 0.8) }).images,
      this.view([center.x + size.x * 0.35, eye, center.z + size.z * 0.3], [center.x - size.x * 0.4, 0.8, center.z - size.z * 0.2], 85),
      this.view([center.x - size.x * 0.35, eye, center.z + size.z * 0.2], [center.x + size.x * 0.4, 0.8, center.z - size.z * 0.2], 85),
    ];
    return { survey, lasting, first };
  }

  run(action: HouseAgentAction, layout: HouseLayout): HouseObservation {
    const label = JSON.stringify(action);
    switch (action.tool) {
      case 'plan': return this.plan(action);
      case 'elevation': return this.elevation(action);
      case 'view': return { text: '', images: [this.view(action.from as Point, action.to as Point, action.fov)] };
      case 'measure': return { text: `${label} -> ${JSON.stringify(this.measure(action.min as Point, action.max as Point))}`, images: [] };
      case 'ray': return { text: `${label} -> ${JSON.stringify(this.ray(action.from as Point, action.to as Point))}`, images: [] };
      case 'mesh': return { text: `${label} -> ${JSON.stringify(this.triangles(action.min as Point, action.max as Point))}`, images: [] };
      case 'compare': return this.compare(layout, action.from as Point | undefined, action.to as Point | undefined);
    }
  }

  /** Scan and illustration from one camera, so differences are directly visible. */
  compare(layout: HouseLayout, from?: Point, to?: Point, focus?: Look): HouseObservation {
    this.model.build(layout);
    const cameras: { camera: THREE.Camera; label: string; cut: number; size?: number }[] = [];
    if (from && to) {
      cameras.push({ camera: this.perspective(from, to, 60), label: `camera ${JSON.stringify(from)} to ${JSON.stringify(to)}`, cut: Infinity });
    } else {
      const area = this.bounds.clone().union(new THREE.Box3().setFromObject(this.model.group));
      const center = area.getCenter(new THREE.Vector3());
      const extent = area.getSize(new THREE.Vector3());
      const half = Math.max(extent.x, extent.z, 1) * 0.55;
      const top = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, 200);
      top.position.set(center.x, 100, center.z);
      top.up.set(0, 0, -1);
      top.lookAt(center.x, 0, center.z);
      cameras.push({ camera: top, label: `top-down, right is +X, down is +Z, X ${round(center.x - half)} to ${round(center.x + half)}, Z ${round(center.z - half)} to ${round(center.z + half)}`, cut: 1.9 });
      const reach = Math.max(extent.x, extent.z);
      if (focus) {
        const wall = { '-Z': 'north wall (minZ)', '+Z': 'south wall (maxZ)', '-X': 'west wall (minX)', '+X': 'east wall (maxX)' }[focus];
        const rooms = new THREE.Box3().setFromObject(this.model.group);
        const { camera } = this.elevationView(focus, undefined, undefined, rooms);
        cameras.unshift({ camera, label: `FOCUS OF THIS STEP: the ${wall}, seen straight along ${focus} from the middle of the room`, cut: Infinity, size: 720 });
      } else cameras.push({ camera: this.perspective([center.x + reach * 0.7, reach * 0.85, center.z + reach * 0.8], [center.x, 0.6, center.z], 45), label: 'from the +X +Z corner above', cut: Infinity });
    }
    const images = cameras.map(({ camera, label, cut, size = 560 }) => {
      const sheet = document.createElement('canvas');
      sheet.width = this.scan ? size * 2 : size;
      sheet.height = size;
      const context = this.context(sheet);
      if (this.scan) context.drawImage(this.render(this.scanScene, camera, size, cut), 0, 0);
      context.drawImage(this.render(this.modelScene, camera, size, cut), this.scan ? size : 0, 0);
      this.text(context, this.scan ? 'SCAN' : 'ILLUSTRATION', 8, 8);
      if (this.scan) this.text(context, 'ILLUSTRATION', size + 8, 8);
      return { label: `${this.scan ? 'Scan (left) and current illustration (right)' : 'Current illustration'}, ${label}`, data: this.jpeg(sheet) };
    });
    return { text: '', images };
  }

  private describe(): string {
    const size = this.bounds.getSize(new THREE.Vector3());
    const all = this.measure(this.bounds.min.toArray(), this.bounds.max.toArray());
    return `${this.areas.length} triangles in world meters, with minimum height y=0. Overall bounds X ${round(this.bounds.min.x)} to ${round(this.bounds.max.x)}, ` +
      `Y 0 to ${round(size.y)}, Z ${round(this.bounds.min.z)} to ${round(this.bounds.max.z)}; stray fragments can extend them beyond the room. ` +
      `Whole-scan measurement: ${JSON.stringify(all)}. ${this.surfaceColors()}${this.footprint ? ` Main floor area by coverage, for a scan of one room the best estimate of its walls: ${this.footprint}. What lies outside was seen through doors and openings.` : ''}${this.shapes.length ? ` Free-standing shapes measured in the mesh, numbered in the floor plan: ${this.shapeList()}.` : ''} Large vertical planes are wall candidates but may be furniture sides.${this.namedParts()}`;
  }

  /** Typical floor and wall colors, brightened like the lit scan views the model compares with. */
  private surfaceColors(): string {
    const pick = (low: number, high: number, flat: boolean) => {
      const samples: { weight: number; color: number[]; light: number }[] = [];
      for (let i = 0; i < this.areas.length; i++) {
        const y = this.centroid(i, 1), up = Math.abs(this.normals[i * 3 + 1]);
        if (y < low || y > high || (flat ? up < 0.9 : up > 0.2)) continue;
        const color = [0, 1, 2].map((channel) => this.colors[i * 3 + channel]);
        samples.push({ weight: this.areas[i], color, light: color[0] + color[1] + color[2] });
      }
      const half = samples.reduce((sum, sample) => sum + sample.weight, 0) / 2;
      let sum = 0;
      const median = samples.sort((a, b) => a.light - b.light).find((sample) => (sum += sample.weight) >= half);
      return median ? hex(median.color[0], median.color[1], median.color[2]) : 'unknown';
    };
    return ` Median colors: floor ${pick(-1, 0.25, true)}, walls below 1 m ${pick(0.3, 1, false)}, walls above 1.6 m ${pick(1.6, 2.4, false)} (furniture may be included).`;
  }

  private shapeList(): string {
    return this.shapes.map(({ x, z, top, color }, i) => `#${i + 1} X ${x[0]} to ${x[1]}, Z ${z[0]} to ${z[1]}, ${top} high, ${color}`).join('; ');
  }

  /**
   * Segments a height map of the scan into things that stand on the floor. Language models name
   * objects well but estimate extents poorly, so the extents come from the geometry.
   */
  private findShapes(): Shape[] {
    const cell = 0.05;
    const columns = Math.ceil((this.bounds.max.x - this.bounds.min.x) / cell), rows = Math.ceil((this.bounds.max.z - this.bounds.min.z) / cell);
    if (columns * rows > 4_000_000) return [];
    const levels = new Map<number, number>();
    for (let i = 0; i < this.areas.length; i++) {
      const y = this.centroid(i, 1);
      if (y < 0.5 && Math.abs(this.normals[i * 3 + 1]) > 0.9) levels.set(Math.round(y / 0.05), (levels.get(Math.round(y / 0.05)) ?? 0) + this.areas[i]);
    }
    const floor = ([...levels].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0) * 0.05;
    const heights = new Float32Array(columns * rows), tints = new Float32Array(columns * rows * 3), hits = new Uint16Array(columns * rows), open = new Uint8Array(columns * rows);
    for (let i = 0; i < this.areas.length; i++) {
      // Sample each triangle densely enough to leave no empty cells.
      const count = Math.min(4000, Math.ceil(this.areas[i] / (cell * cell) * 3));
      for (let k = 0; k < count; k++) {
        let u = (k + 0.5) / count, v = (k * 0.618034 + 0.5) % 1;
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        const at = (axis: number) => {
          const start = i * 9 + axis;
          return this.positions[start] + u * (this.positions[start + 3] - this.positions[start]) + v * (this.positions[start + 6] - this.positions[start]);
        };
        const y = at(1) - floor;
        // Ignore ceilings and hanging fragments.
        if (y > 2.3) continue;
        const index = Math.min(rows - 1, Math.floor((at(2) - this.bounds.min.z) / cell)) * columns + Math.min(columns - 1, Math.floor((at(0) - this.bounds.min.x) / cell));
        if (Math.abs(y) < 0.1) open[index] = 1;
        if (y > heights[index]) heights[index] = y;
        if (y > heights[index] - 0.1 && hits[index] < 65535) {
          hits[index]++;
          for (let channel = 0; channel < 3; channel++) tints[index * 3 + channel] += this.colors[i * 3 + channel];
        }
      }
    }
    this.footprint = this.mainFootprint((index) => hits[index] > 0 || open[index] > 0, columns, rows, cell);
    // A median filter removes spikes without rounding off furniture.
    const smooth = heights.map((_, index) => {
      const x = index % columns, z = Math.floor(index / columns), near: number[] = [];
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (x + dx >= 0 && x + dx < columns && z + dz >= 0 && z + dz < rows) near.push(heights[index + dz * columns + dx]);
      }
      return near.sort((a, b) => a - b)[near.length >> 1];
    });
    const labels = new Int32Array(columns * rows);
    const shapes: Shape[] = [];
    for (let seed = 0, label = 0; seed < smooth.length; seed++) {
      if (labels[seed] || smooth[seed] < 0.15) continue;
      label++;
      const region = [seed];
      labels[seed] = label;
      for (let i = 0; i < region.length; i++) {
        const index = region[i], x = index % columns;
        for (const next of [x > 0 ? index - 1 : -1, x < columns - 1 ? index + 1 : -1, index - columns, index + columns]) {
          if (next < 0 || next >= smooth.length || labels[next] || smooth[next] < 0.15 || Math.abs(smooth[next] - smooth[index]) > 0.18) continue;
          labels[next] = label;
          region.push(next);
        }
      }
      // Opening by 10 cm drops walls, door edges and other thin sheets attached to a region.
      const own = (index: number) => labels[index] === label;
      const square = (index: number, test: (index: number) => boolean, every: boolean) => {
        const x = index % columns, z = Math.floor(index / columns);
        for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
          const inside = x + dx >= 0 && x + dx < columns && z + dz >= 0 && z + dz < rows && test(index + dz * columns + dx);
          if (inside !== every) return !every;
        }
        return every;
      };
      const core = new Set(region.filter((index) => square(index, own, true)));
      const solid = region.filter((index) => square(index, (other) => core.has(other), false));
      if (solid.length * cell * cell < 0.07) continue;
      const tops = solid.map((index) => smooth[index]).sort((a, b) => a - b);
      // Tall but with open floor below: a lintel, beam or lowered ceiling rather than furniture.
      if (tops[tops.length >> 1] > 1.2 && solid.filter((index) => open[index]).length > solid.length / 2) continue;
      const range = (values: number[], origin: number): [number, number] => {
        values.sort((a, b) => a - b);
        return [round(origin + values[Math.floor(values.length * 0.02)] * cell), round(origin + (values[Math.floor(values.length * 0.98)] + 1) * cell)];
      };
      const tint = [0, 1, 2].map((channel) => solid.reduce((sum, index) => sum + tints[index * 3 + channel] / Math.max(1, hits[index]), 0) / solid.length);
      shapes.push({
        x: range(solid.map((index) => index % columns), this.bounds.min.x), z: range(solid.map((index) => Math.floor(index / columns)), this.bounds.min.z),
        top: round(tops[Math.floor(tops.length * 0.8)]), area: solid.length * cell * cell, color: hex(tint[0], tint[1], tint[2]),
      });
    }
    return shapes.sort((a, b) => b.area - a.area).slice(0, 24);
  }

  /** The rectangle that holds the main room, without hallway stubs and fragments seen through doors. */
  private mainFootprint(covered: (index: number) => boolean, columns: number, rows: number, cell: number): string {
    let x: [number, number] = [0, columns - 1], z: [number, number] = [0, rows - 1];
    const extent = (length: number, count: (at: number) => number): [number, number] => {
      const counts = Array.from({ length }, (_, at) => count(at));
      const enough = Math.max(...counts) / 2;
      // The longest run that is covered across at least half of the room.
      let best: [number, number] = [0, length - 1], size = 0;
      for (let start = 0; start < length; start++) {
        let end = start;
        while (end < length && counts[end] >= enough) end++;
        if (end - start > size) { size = end - start; best = [start, end - 1]; }
        start = end;
      }
      return best;
    };
    for (let pass = 0; pass < 3; pass++) {
      x = extent(columns, (at) => { let sum = 0; for (let row = z[0]; row <= z[1]; row++) sum += covered(row * columns + at) ? 1 : 0; return sum; });
      z = extent(rows, (at) => { let sum = 0; for (let column = x[0]; column <= x[1]; column++) sum += covered(at * columns + column) ? 1 : 0; return sum; });
    }
    const at = (origin: number, index: number) => round(origin + index * cell);
    return `X ${at(this.bounds.min.x, x[0])} to ${at(this.bounds.min.x, x[1] + 1)}, Z ${at(this.bounds.min.z, z[0])} to ${at(this.bounds.min.z, z[1] + 1)}`;
  }

  /** Some scanners label surfaces and furniture as separate meshes. */
  private namedParts(): string {
    const parts: string[] = [];
    this.scan?.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.name) return;
      const box = new THREE.Box3().setFromObject(node);
      parts.push(`${node.name.slice(0, 40)}: ${JSON.stringify([box.min.toArray().map(round), box.max.toArray().map(round)])}`);
    });
    return parts.length > 1 && parts.length <= 40 ? ` Named meshes with their [min,max] corners: ${parts.join('; ')}.`.slice(0, 2500) : '';
  }

  private index(scan: THREE.Group): void {
    const meshes: { mesh: THREE.Mesh; count: number }[] = [];
    let total = 0;
    scan.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const position = node.geometry.getAttribute('position');
      const count = position ? Math.floor((node.geometry.index?.count ?? position.count) / 3) : 0;
      if (count) { meshes.push({ mesh: node, count }); total += count; }
    });
    if (!total) throw new Error('The scan does not contain a triangle mesh.');
    this.positions = new Float32Array(total * 9);
    this.normals = new Float32Array(total * 3);
    this.areas = new Float32Array(total);
    this.colors = new Uint8Array(total * 3);
    const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const edge = new THREE.Vector3(), normal = new THREE.Vector3();
    let triangle = 0;
    for (const { mesh, count } of meshes) {
      const geometry: THREE.BufferGeometry = mesh.geometry;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const samplers = materials.map((material) => this.sampler(material));
      const uv = geometry.getAttribute('uv');
      const vertexColor = geometry.getAttribute('color');
      for (let i = 0; i < count; i++, triangle++) {
        const vertices = [0, 1, 2].map((corner) => geometry.index?.getX(i * 3 + corner) ?? i * 3 + corner);
        vertices.forEach((vertex, corner) => {
          mesh.getVertexPosition(vertex, points[corner]).applyMatrix4(mesh.matrixWorld);
          points[corner].toArray(this.positions, triangle * 9 + corner * 3);
        });
        normal.subVectors(points[1], points[0]).cross(edge.subVectors(points[2], points[0]));
        const length = normal.length();
        this.areas[triangle] = Number.isFinite(length) ? length / 2 : 0;
        if (length) normal.divideScalar(length).toArray(this.normals, triangle * 3);
        const group = geometry.groups.find((entry) => i * 3 >= entry.start && i * 3 < entry.start + entry.count);
        const color = samplers[group?.materialIndex ?? 0]?.(
          uv ? (uv.getX(vertices[0]) + uv.getX(vertices[1]) + uv.getX(vertices[2])) / 3 : 0,
          uv ? (uv.getY(vertices[0]) + uv.getY(vertices[1]) + uv.getY(vertices[2])) / 3 : 0) ?? [180, 180, 180];
        for (let channel = 0; channel < 3; channel++) {
          const tint = vertexColor ? vertexColor.getComponent(vertices[0], channel) : 1;
          this.colors[triangle * 3 + channel] = Math.min(255, color[channel] * Math.sqrt(Math.max(0, tint)));
        }
      }
    }
  }

  private sampler(material: THREE.Material): (u: number, v: number) => number[] {
    const { color, map } = material as THREE.MeshStandardMaterial;
    const base = (color ?? new THREE.Color(1, 1, 1)).clone().convertLinearToSRGB().toArray();
    const image = map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    if (!map || !image?.width) return () => base.map((value) => value * 255);
    const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return () => [180, 180, 180];
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const wrap = (value: number, size: number) => Math.min(size - 1, Math.floor((value - Math.floor(value)) * size));
    return (u, v) => {
      const pixel = (wrap(map.flipY ? 1 - v : v, canvas.height) * canvas.width + wrap(u, canvas.width)) * 4;
      return [data[pixel] * base[0], data[pixel + 1] * base[1], data[pixel + 2] * base[2]];
    };
  }

  private centroid(triangle: number, axis: number): number {
    const start = triangle * 9 + axis;
    return (this.positions[start] + this.positions[start + 3] + this.positions[start + 6]) / 3;
  }

  private *inside(min: Point, max: Point): Generator<number> {
    const low = min.map((value, axis) => Math.min(value, max[axis]));
    const high = min.map((value, axis) => Math.max(value, max[axis]));
    for (let i = 0; i < this.areas.length; i++) {
      if (this.areas[i] > 0 && [0, 1, 2].every((axis) => {
        const value = this.centroid(i, axis);
        return value >= low[axis] && value <= high[axis];
      })) yield i;
    }
  }

  private measure(min: Point, max: Point): object {
    const triangles = [...this.inside(min, max)];
    if (!triangles.length) return { empty: true };
    const area = triangles.reduce((sum, i) => sum + this.areas[i], 0);
    // Area-weighted percentiles ignore small floating fragments.
    const bounds = [0, 1, 2].map((axis) => {
      const values = triangles.map((i) => [this.centroid(i, axis), this.areas[i]]).sort((a, b) => a[0] - b[0]);
      const at = (share: number) => {
        let sum = 0;
        for (const [value, weight] of values) if ((sum += weight) >= area * share) return round(value);
        return round(values[values.length - 1][0]);
      };
      return [at(0.01), at(0.99)];
    });
    const palette = new Map<number, { area: number; color: number[] }>();
    const levels = new Map<number, number>();
    const planes: Map<number, number[]>[] = [new Map(), new Map()];
    for (const i of triangles) {
      const weight = this.areas[i];
      const color = [0, 1, 2].map((channel) => this.colors[i * 3 + channel]);
      const key = color.reduce((sum, value) => sum * 6 + Math.min(5, Math.floor(value / 43)), 0);
      const entry = palette.get(key) ?? { area: 0, color: [0, 0, 0] };
      entry.area += weight;
      color.forEach((value, channel) => { entry.color[channel] += value * weight; });
      palette.set(key, entry);
      if (Math.abs(this.normals[i * 3 + 1]) > 0.9) {
        const bin = Math.round(this.centroid(i, 1) / 0.05);
        levels.set(bin, (levels.get(bin) ?? 0) + weight);
      }
      for (const [index, axis, other] of [[0, 0, 2], [1, 2, 0]]) {
        if (Math.abs(this.normals[i * 3 + axis]) < 0.92) continue;
        const bin = Math.round(this.centroid(i, axis) / 0.05);
        const along = this.centroid(i, other), up = this.centroid(i, 1);
        const plane = planes[index].get(bin);
        if (!plane) planes[index].set(bin, [weight, along, along, up, up]);
        else {
          plane[0] += weight;
          plane[1] = Math.min(plane[1], along); plane[2] = Math.max(plane[2], along);
          plane[3] = Math.min(plane[3], up); plane[4] = Math.max(plane[4], up);
        }
      }
    }
    const top = <T>(entries: Iterable<[number, T]>, weight: (value: T) => number, count: number) =>
      [...entries].filter(([, value]) => weight(value) >= area * 0.01).sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, count);
    const wall = (index: number, axis: string, other: string) => top(planes[index], (plane) => plane[0], 6).map(([bin, plane]) => ({
      [axis]: round(bin * 0.05), area: round(plane[0]), [other]: [round(plane[1]), round(plane[2])], y: [round(plane[3]), round(plane[4])],
    }));
    // Without this, a box that slices through a bed looks like a confirmed size.
    const cut = ['X', 'Y', 'Z'].flatMap((name, axis) => {
      const low = Math.min(min[axis], max[axis]), high = Math.max(min[axis], max[axis]);
      const inner = (value: number, limit: number) => value > this.bounds.min.getComponent(axis) + 0.1 && value < this.bounds.max.getComponent(axis) - 0.1 && Math.abs(value - limit) < 0.07;
      return [...(inner(low, bounds[axis][0]) ? [`min${name}`] : []), ...(inner(high, bounds[axis][1]) ? [`max${name}`] : [])];
    });
    return {
      ...(cut.length ? { warning: `your box cuts through geometry at ${cut.join(', ')}; these are not the edges of an object` } : {}),
      x: bounds[0], y: bounds[1], z: bounds[2], area: round(area),
      colors: top(palette, (entry) => entry.area, 4).map(([, entry]) =>
        [hex(entry.color[0] / entry.area, entry.color[1] / entry.area, entry.color[2] / entry.area), `${Math.round(entry.area / area * 100)}%`]),
      horizontal: top(levels, (weight) => weight, 5).map(([bin, weight]) => ({ y: round(bin * 0.05), area: round(weight) })),
      verticalX: wall(0, 'x', 'z'), verticalZ: wall(1, 'z', 'x'),
    };
  }

  private triangles(min: Point, max: Point): object {
    const found = [...this.inside(min, max)];
    const step = Math.max(1, found.length / 40);
    const sample: number[][] = [];
    for (let i = 0; i < found.length && sample.length < 40; i += step) {
      const start = found[Math.floor(i)] * 9;
      sample.push([...this.positions.subarray(start, start + 9)].map(round));
    }
    return { total: found.length, returned: sample.length, triangles: sample };
  }

  private ray(from: Point, to: Point): object {
    const origin = new THREE.Vector3(...from);
    const direction = new THREE.Vector3(...to).sub(origin);
    if (!direction.length()) return { hit: false };
    const ray = new THREE.Ray(origin, direction.normalize());
    const [a, b, c, point] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    let nearest = Infinity, triangle = -1;
    for (let i = 0; i < this.areas.length; i++) {
      a.fromArray(this.positions, i * 9); b.fromArray(this.positions, i * 9 + 3); c.fromArray(this.positions, i * 9 + 6);
      if (!ray.intersectTriangle(a, b, c, false, point)) continue;
      const distance = point.distanceTo(origin);
      if (distance < nearest) { nearest = distance; triangle = i; }
    }
    if (triangle < 0) return { hit: false };
    return {
      hit: true, point: ray.at(nearest, point).toArray().map(round), distance: round(nearest),
      normal: [...this.normals.subarray(triangle * 3, triangle * 3 + 3)].map(round),
      color: hex(this.colors[triangle * 3], this.colors[triangle * 3 + 1], this.colors[triangle * 3 + 2]),
    };
  }

  private plan(action: HouseAgentAction, numbered = false): HouseObservation {
    const size = 768;
    const height = action.height || 1.2;
    const extent = this.bounds.getSize(new THREE.Vector3());
    const middle = this.bounds.getCenter(new THREE.Vector3());
    const [x, z] = action.center?.length === 2 ? action.center : [middle.x, middle.z];
    const half = Math.max(0.25, Math.min(100, (action.span || Math.max(extent.x, extent.z) * 1.1) / 2));
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, this.bounds.max.y + 20);
    camera.position.set(x, this.bounds.max.y + 10, z);
    camera.up.set(0, 0, -1);
    camera.lookAt(x, 0, z);
    const canvas = this.render(this.scanScene, camera, size, height);
    const context = this.context(canvas);
    this.grid(context, size, { name: 'X', from: x - half, to: x + half }, { name: 'Z', from: z - half, to: z + half });
    const cut = height < this.bounds.max.y;
    if (cut) {
      context.strokeStyle = '#e00020';
      context.lineWidth = 2;
      context.beginPath();
      for (const [x1, z1, x2, z2] of this.section(height)) {
        context.moveTo((x1 - x + half) / half * size / 2, (z1 - z + half) / half * size / 2);
        context.lineTo((x2 - x + half) / half * size / 2, (z2 - z + half) / half * size / 2);
      }
      context.stroke();
    }
    if (numbered) this.shapes.forEach((shape, i) => {
      const pixel = (value: number, center: number) => (value - center + half) / half * size / 2;
      const [left, top, right, bottom] = [pixel(shape.x[0], x), pixel(shape.z[0], z), pixel(shape.x[1], x), pixel(shape.z[1], z)];
      context.strokeStyle = '#00d0ff';
      context.lineWidth = 2;
      context.strokeRect(left, top, right - left, bottom - top);
      this.text(context, `#${i + 1}`, (left + right) / 2 - 10, (top + bottom) / 2 - 8);
    });
    return { text: '', images: [{ data: this.jpeg(canvas),
      label: `Scan from above${cut ? `, cut at height ${round(height)} m, red lines are the mesh cross-section` : ', nothing removed'}. Right is +X, down is +Z, grid in meters${numbered && this.shapes.length ? '. Blue numbered boxes are free-standing shapes measured in the mesh' : ''}` }] };
  }

  /** Exact intersection of every triangle with a horizontal plane. */
  private section(height: number): number[][] {
    const lines: number[][] = [];
    for (let i = 0; i < this.areas.length; i++) {
      const crossing: number[] = [];
      for (let corner = 0; corner < 3; corner++) {
        const a = i * 9 + corner * 3, b = i * 9 + (corner + 1) % 3 * 3;
        const ya = this.positions[a + 1], yb = this.positions[b + 1];
        if ((ya < height) === (yb < height)) continue;
        const t = (height - ya) / (yb - ya);
        crossing.push(this.positions[a] + t * (this.positions[b] - this.positions[a]),
          this.positions[a + 2] + t * (this.positions[b + 2] - this.positions[a + 2]));
      }
      if (crossing.length === 4) lines.push(crossing);
    }
    return lines;
  }

  private elevation(action: HouseAgentAction, size = 768): HouseObservation {
    const { camera, clip, middle, base, half, right, alongX } = this.elevationView(action.look ?? '-Z', action.clip, action.span);
    const canvas = this.render(this.scanScene, camera, size);
    this.grid(this.context(canvas), size,
      { name: alongX ? 'Z' : 'X', from: middle - right * half, to: middle + right * half },
      { name: 'Y', from: base + half, to: base - half });
    return { text: '', images: [{ data: this.jpeg(canvas),
      label: `Scan seen straight along ${action.look ?? '-Z'} from ${alongX ? 'X' : 'Z'}=${round(clip)}. Right is ${right > 0 ? '+' : '-'}${alongX ? 'Z' : 'X'}, up is +Y, grid in meters` }] };
  }

  private elevationView(look: Look, clipAt?: number, span?: number, area = this.bounds) {
    const alongX = look.endsWith('X');
    const sign = look.startsWith('+') ? 1 : -1;
    const center = area.getCenter(new THREE.Vector3());
    const extent = area.getSize(new THREE.Vector3());
    const clip = clipAt ?? (alongX ? center.x : center.z);
    const half = Math.max(0.5, Math.min(100, (span || Math.max(alongX ? extent.z : extent.x, extent.y) * 1.1) / 2));
    const middle = alongX ? center.z : center.x;
    const base = extent.y / 2;
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0, 400);
    camera.position.set(alongX ? clip : middle, base, alongX ? middle : clip);
    camera.lookAt(alongX ? clip + sign : middle, base, alongX ? middle : clip + sign);
    // Looking along -Z shows +X to the right; the other directions follow by rotation.
    const right = look === '-Z' || look === '+X' ? 1 : -1;
    return { camera, clip, middle, base, half, right, alongX };
  }

  private view(from: Point, to: Point, fov = 70): HouseAgentImage {
    const canvas = this.render(this.scanScene, this.perspective(from, to, fov), 640);
    return { data: this.jpeg(canvas), label: `Scan photo from ${JSON.stringify(from.map(round))} towards ${JSON.stringify(to.map(round))}` };
  }

  private perspective(from: Point, to: Point, fov: number): THREE.PerspectiveCamera {
    const camera = new THREE.PerspectiveCamera(Math.max(20, Math.min(110, fov || 70)), 1, 0.03, 500);
    camera.position.set(...from);
    if (Math.hypot(from[0] - to[0], from[2] - to[2]) < 0.01) camera.up.set(0, 0, -1);
    camera.lookAt(...to);
    return camera;
  }

  private render(scene: THREE.Scene, camera: THREE.Camera, size: number, cutAbove = Infinity): HTMLCanvasElement {
    this.renderer.setSize(size, size, false);
    this.renderer.clippingPlanes = Number.isFinite(cutAbove) ? [new THREE.Plane(new THREE.Vector3(0, -1, 0), cutAbove)] : [];
    this.renderer.render(scene, camera);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    this.context(canvas).drawImage(this.renderer.domElement, 0, 0, size, size);
    return canvas;
  }

  private context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not render the scan.');
    return context;
  }

  private jpeg(canvas: HTMLCanvasElement): string {
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  }

  private text(context: CanvasRenderingContext2D, text: string, x: number, y: number): void {
    context.font = 'bold 16px sans-serif';
    context.textBaseline = 'top';
    context.lineWidth = 3;
    context.strokeStyle = 'rgba(0, 0, 0, 0.8)';
    context.fillStyle = '#ffffff';
    context.strokeText(text, x, y);
    context.fillText(text, x, y);
  }

  private grid(context: CanvasRenderingContext2D, size: number, horizontal: Axis, vertical: Axis): void {
    const spacing = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].find((step) => step >= Math.abs(horizontal.to - horizontal.from) / 13) ?? 100;
    for (const [axis, across] of [[horizontal, true], [vertical, false]] as const) {
      const low = Math.min(axis.from, axis.to), high = Math.max(axis.from, axis.to);
      for (let tick = Math.ceil(low / spacing); tick * spacing <= high; tick++) {
        const position = (tick * spacing - axis.from) / (axis.to - axis.from) * size;
        context.strokeStyle = tick === 0 ? 'rgba(255, 200, 40, 0.9)' : 'rgba(40, 70, 90, 0.35)';
        context.lineWidth = tick === 0 ? 2 : 1;
        context.beginPath();
        context.moveTo(across ? position : 0, across ? 0 : position);
        context.lineTo(across ? position : size, across ? size : position);
        context.stroke();
        this.text(context, `${tick ? '' : `${axis.name}=`}${Number((tick * spacing).toFixed(1))}`, across ? position + 3 : 3, across ? 3 : position + 3);
      }
    }
  }
}
