// Drawings of things found in most houses. What each one is called, how large it usually is and when
// to use it is in house-catalog.json, which the AI also reads (see internal/api/house_skills.go).
// This file says how they look. It knows nothing about Angular or three.js.
import catalog from './house-catalog.json';
import type { HouseKind, HousePart } from './house3d.service';

/** A primitive with what the simple parts of the AI cannot express. */
export interface DrawingPart extends HousePart {
  /** Radius of the corners of a box, in meters. */
  round?: number;
  /** Size of the top face relative to the bottom, in x and z, and how far it is shifted along z. */
  top?: [number, number, number?];
  /** Axis of a cylinder that does not stand upright. Its sizes stay those of the space it takes. */
  lie?: 'x' | 'z';
  /** Degrees around x, y and z, around the middle of the part. */
  tilt?: number;
  turn?: number;
  roll?: number;
  /** Lights up with its device. */
  light?: boolean;
  glass?: boolean;
  /** Turns with its device around this axis through this point. */
  spin?: { axis: 'y' | 'z'; x: number; y: number; z: number };
  /** Shows a picture while its device is on. */
  screen?: boolean;
  /** Moves out of the way while the door is open. */
  opens?: DoorMove;
}

/** A leaf turns 90 degrees around a hinge at this x, or slides along x. */
export type DoorMove = { hinge: number; by: 1 | -1 } | { slide: number };

/** What a drawing depends on, apart from its place. */
export interface DrawnObject { width?: number; height?: number; depth?: number; color?: string; accent?: string; count?: number; }

export interface HouseDrawing {
  id: string;
  kind: HouseKind;
  nameKey: string;
  width: number;
  height: number;
  depth: number;
  /** It hangs on a wall or ceiling. */
  mount?: 'wall' | 'ceiling';
  /** Its back usually stands against a wall. */
  back?: boolean;
  /** How many doors, drawers and the like: usual number, least and most. */
  count?: [number, number, number];
  /** In meters around the center of the underside, at the object's own size. The front is at +z. */
  parts(item: DrawnObject): DrawingPart[];
}

type Look = Omit<DrawingPart, 'x' | 'y' | 'z' | 'width' | 'height' | 'depth' | 'color' | 'shape'>;
interface Size { w: number; h: number; d: number; c: string; a: string; n: number; }
type Draw = (pen: Pen, size: Size) => void;

const metal = '#aab4b2', dark = '#2b3535', black = '#171d1d', white = '#fbf8f0', brass = '#e0c27a', glass = '#9cc4c9', led = '#7ff0c4';
const { PI, cos, sin, min, max, round } = Math;
const sides = [-1, 1];

/** Darker below 1, closer to white above 1. */
function shade(color: string, by: number): string {
  const value = parseInt(color.slice(1), 16);
  return '#' + [16, 8, 0].map((shift) => {
    const part = (value >> shift) & 255;
    return Math.round(by <= 1 ? part * by : part + (255 - part) * (by - 1)).toString(16).padStart(2, '0');
  }).join('');
}

class Pen {
  readonly parts: DrawingPart[] = [];
  /** x and z are the middle, y is the underside. */
  box(x: number, y: number, z: number, width: number, height: number, depth: number, color: string, round = 0.01, look?: Look): void {
    this.add({ x, y, z, width, height, depth, color, round, ...look });
  }
  tube(x: number, y: number, z: number, width: number, height: number, depth: number, color: string, look?: Look): void {
    this.add({ shape: 'cylinder', x, y, z, width, height, depth, color, ...look });
  }
  ball(x: number, y: number, z: number, width: number, height: number, depth: number, color: string, look?: Look): void {
    this.add({ shape: 'sphere', x, y, z, width, height, depth, color, ...look });
  }
  /** A round plate that faces the front, given by its middle. */
  disc(x: number, y: number, z: number, size: number, thick: number, color: string, look?: Look): void {
    this.tube(x, y - size / 2, z, size, size, thick, color, { lie: 'z', ...look });
  }
  /** Four posts at the corners. */
  legs(w: number, h: number, d: number, thick: number, color: string, y = 0): void {
    for (const x of sides) for (const z of sides) this.box(x * (w - thick) / 2, y, z * (d - thick) / 2, thick, h, thick, color, 0.006);
  }
  /** Equal fronts side by side, each with its handle. */
  doors(count: number, x: number, y: number, z: number, w: number, h: number, color: string, handle: 'middle' | 'top' | 'bottom' = 'middle'): void {
    const each = w / count;
    for (let i = 0; i < count; i++) {
      const at = x - w / 2 + (i + 0.5) * each;
      this.box(at, y, z, each - 0.014, h, 0.022, color, 0.006);
      // Pairs of doors open from their middle.
      const side = count === 1 || i % 2 === 0 && i < count - 1 ? 1 : -1;
      const long = min(0.2, h * 0.3);
      const up = handle === 'middle' ? h / 2 - long / 2 : handle === 'top' ? h - long - 0.05 : 0.05;
      this.box(at + side * (each / 2 - min(0.05, each * 0.15)), y + up, z + 0.02, 0.016, long, 0.022, metal, 0.005);
    }
  }
  drawers(rows: number, x: number, y: number, z: number, w: number, h: number, color: string): void {
    const each = h / rows;
    for (let i = 0; i < rows; i++) {
      this.box(x, y + i * each + 0.006, z, w, each - 0.012, 0.022, color, 0.006);
      this.box(x, y + (i + 0.5) * each - 0.008 + each * 0.1, z + 0.02, min(0.22, w * 0.35), 0.016, 0.022, metal, 0.005);
    }
  }
  private add(part: DrawingPart): void {
    // Thin objects squeeze their details; nothing may become flat or turn inside out.
    this.parts.push({ ...part, width: max(0.002, part.width), height: max(0.002, part.height), depth: max(0.002, part.depth) });
  }
}

/** Things standing on shelves, the same ones every time. */
function books(p: Pen, x0: number, x1: number, y: number, z: number, h: number, d: number, seed: number): void {
  const colors = ['#b5533a', '#3d6f68', '#e0a84e', '#efe6d2', '#33607a', '#7c8f6a'];
  const end = x1 - (seed % 3) * (x1 - x0) * 0.16;
  for (let x = x0, n = seed * 5; x < end - 0.05; n++) {
    const thick = 0.045 + (n * 7 % 4) * 0.012;
    p.box(x + thick / 2, y, z, thick, h * (0.62 + (n * 5 % 5) * 0.07), d * 0.72, colors[(n * 11 + seed) % 6], 0);
    x += thick + 0.004;
  }
}

function wheel(p: Pen, x: number, z: number, size: number, thick: number): void {
  p.tube(x, 0, z, thick, size, size, '#1e2424', { lie: 'x' });
  p.tube(x, size * 0.2, z, thick + 0.02, size * 0.6, size * 0.6, '#b9c2c0', { lie: 'x' });
  p.tube(x, size * 0.41, z, thick + 0.035, size * 0.18, size * 0.18, '#6f7a78', { lie: 'x' });
}

interface CarShape {
  /** Height of the body below the windows, relative to the whole car. */
  belt: number;
  /** Middle and length of the cabin at the windows, relative to the length of the car. Positive is forward. */
  cabin: [number, number];
  /** Length of the roof relative to the cabin, and its shift along the car. */
  roof: [number, number];
  /** The body in front of the cabin is this much lower, relative to the height. */
  nose?: number;
  wheels?: number;
  /** No side windows behind the front seats. */
  closed?: boolean;
  bed?: boolean;
}
function car({ belt, cabin: [at, long], roof: [roofLong, roofAt], nose = 0.06, wheels = 1, closed, bed }: CarShape): Draw {
  return (p, { w, h, d, c, a }) => {
    const size = min(0.44 * h, 0.14 * d) * wheels, low = size * 0.42, top = h * belt;
    const length = d * long, z = d * at, front = z + length / 2, body = w * 0.93;
    const roofHeight = h * 0.05, cabinHeight = h - top - roofHeight;
    const line = shade(c, 0.62), trim = dark;
    // Below the windows the sides bulge slightly.
    p.box(0, low, 0, body * 0.96, top * 0.4, d * 0.97, trim, 0.06);
    const noseLong = d / 2 - front, noseTop = top - h * nose;
    if (bed) {
      const back = z - length / 2, bedLong = back + d / 2;
      p.box(0, low + 0.06, (front + back) / 2, body, top - low - 0.06, front - back + 0.06, c, 0.07);
      p.box(0, low + 0.06, back - bedLong / 2, body, h * 0.2, bedLong, c, 0.06);
      for (const s of sides) p.box(s * (body / 2 - 0.05), low + 0.06, back - bedLong / 2, 0.1, top - low - 0.08, bedLong, c, 0.03);
      p.box(0, low + 0.06, -d / 2 + 0.05, body, top - low - 0.08, 0.1, c, 0.03);
      p.box(0, low + h * 0.2, back - bedLong / 2, body - 0.2, 0.05, bedLong - 0.14, '#4b5552', 0.01);
    } else {
      p.box(0, low + 0.06, (front - d / 2) / 2, body, top - low - 0.06, front + d / 2, c, min(0.16, h * 0.11));
    }
    p.box(0, low + 0.06, d / 2 - (noseLong + d * 0.1) / 2, body, noseTop - low - 0.06, noseLong + d * 0.1, c, min(0.14, h * 0.1));
    // Dark glass all around, with the roof and the posts in the color of the car.
    const roofWidth = body * 0.76, roofLength = length * roofLong, shift = d * roofAt;
    const slope = (wide: number, deep: number): Look => ({ top: [wide, deep, shift] });
    p.box(0, top - 0.02, z, body * 0.93, cabinHeight + 0.03, length, a, 0, slope(roofWidth / (body * 0.93), roofLong));
    p.box(0, top + cabinHeight, z + shift, roofWidth + 0.02, roofHeight, roofLength + 0.03, c, roofHeight * 0.48);
    const posts = closed ? [[-0.2, 0.62]] : length > 2.3 ? [[0.12, 0.035], [-0.2, 0.035]] : [[0, 0.045]];
    for (const [where, wide] of posts) {
      p.box(0, top - 0.02, z + where * length, body * 0.95, cabinHeight + 0.03, length * wide, c, 0,
        { top: [(roofWidth + 0.02) / (body * 0.95), closed ? 0.97 : 1, shift + where * length * (roofLong - 1)] });
    }
    for (const s of sides) {
      for (const end of sides) {
        const along = end * d * 0.31;
        p.tube(s * (body / 2 - 0.035), 0.01, along, 0.09, size * 1.13, size * 1.13, trim, { lie: 'x' });
        wheel(p, s * (w / 2 - 0.12), along, size, 0.2);
      }
      // Doors, handles and mirrors.
      const doors = closed || long < 0.38 ? [0.42, -0.3] : [0.42, 0.02, -0.38];
      for (const where of doors) p.box(s * body / 2, low + 0.14, z + where * length, 0.012, top - low - 0.2, 0.012, line, 0);
      for (const where of doors.slice(1)) p.box(s * (body / 2 + 0.005), top - h * 0.1, z + where * length + 0.16, 0.025, 0.03, 0.15, line, 0.008);
      p.box(s * (body / 2 + 0.05), top, front - length * 0.14, 0.13, 0.11, 0.1, c, 0.03);
      p.box(s * body * 0.36, noseTop - h * 0.14, d / 2 - 0.03, body * 0.2, h * 0.075, 0.08, '#fff1c9', 0.02);
      p.box(s * body * 0.4, top - h * 0.16, -d / 2 + 0.03, body * 0.13, h * 0.1, 0.08, '#a5322b', 0.02);
    }
    p.box(0, noseTop - h * 0.15, d / 2 - 0.02, body * 0.42, h * 0.085, 0.06, black, 0.015);
    for (const s of sides) p.box(0, low - 0.01, s * (d / 2 - 0.05), body * 0.98, h * 0.13, 0.12, trim, 0.04);
    for (const s of sides) p.box(0, low + h * 0.12, s * (d / 2 + 0.005), 0.42, 0.1, 0.02, white, 0.005);
  };
}

function cushions(p: Pen, count: number, x: number, w: number, y: number, z: number, h: number, d: number, color: string): void {
  for (let i = 0; i < count; i++) p.box(x - w / 2 + (i + 0.5) * w / count, y, z, w / count - 0.012, h, d, color, min(0.06, h * 0.4));
}

const sofa: Draw = (p, { w, h, d, c, n }) => {
  const seat = h * 0.5, arm = min(0.2, w * 0.14), inner = w - arm * 2, back = min(0.24, d * 0.26);
  for (const x of sides) for (const z of sides) p.box(x * (w / 2 - 0.1), 0, z * (d / 2 - 0.1), 0.05, 0.1, 0.05, '#4a3a2c', 0.005);
  p.box(0, 0.08, 0, w, seat * 0.5, d, shade(c, 0.88), 0.05);
  p.box(0, 0.1, -d / 2 + back / 2, w, h - 0.1, back, c, 0.08);
  for (const s of sides) p.box(s * (w - arm) / 2, 0.1, 0, arm, h * 0.68 - 0.1, d, c, 0.07);
  cushions(p, n, 0, inner, seat * 0.62, back / 2, h * 0.19, d - back - 0.02, shade(c, 1.14));
  for (let i = 0; i < n; i++) p.box(-inner / 2 + (i + 0.5) * inner / n, h * 0.47, -d / 2 + back + 0.05, inner / n - 0.03, h * 0.43, 0.15, shade(c, 1.07), 0.06, { tilt: -9 });
  if (w > 1.5) p.box(-inner / 2 + 0.19, h * 0.5, -d / 2 + back + 0.19, 0.36, 0.34, 0.12, brass, 0.05, { tilt: -16, turn: 14 });
};

/** A blanket, a mattress and pillows on a frame whose top is at y. */
function bedding(p: Pen, w: number, d: number, y: number, h: number, c: string, z = 0): void {
  p.box(0, y, z, w * 0.96, h, d * 0.97, '#f4efe4', min(0.06, h * 0.4));
  p.box(0, y + h * 0.14, z + d * 0.15, w, h, d * 0.69, c, min(0.06, h * 0.4));
  p.box(0, y + h * 0.3, z - d * 0.16, w * 1.005, h * 0.9, d * 0.1, shade(c, 1.35), min(0.05, h * 0.35));
  const pillows = w > 1.25 ? [-w * 0.24, w * 0.24] : [0], wide = min(0.68, w / pillows.length * 0.82);
  for (const x of pillows) p.box(x, y + h * 0.86, z - d * 0.36, wide, 0.13, min(0.42, d * 0.2), white, 0.06, { tilt: 8 });
}

function pot(p: Pen, w: number, h: number, color: string): number {
  const high = h * 0.3, wide = w * 0.58;
  p.tube(0, 0, 0, wide * 0.74, high, wide * 0.74, color, { top: [1.3, 1.3] });
  p.tube(0, high * 0.86, 0, wide * 1.02, high * 0.16, wide * 1.02, shade(color, 1.12));
  p.tube(0, high * 0.96, 0, wide * 0.86, high * 0.08, wide * 0.86, '#4a3a2c');
  return high;
}

const frame = (p: Pen, w: number, h: number, d: number, thick: number, color: string, sill = true) => {
  for (const s of sides) p.box(s * (w - thick) / 2, 0, 0, thick, h, d, color, 0.006);
  p.box(0, h - thick, 0, w, thick, d, color, 0.006);
  if (sill) p.box(0, 0, 0, w, thick, d, color, 0.006);
};
function pane(p: Pen, { w, h, d, c, n }: Size): void {
  const thick = min(0.07, w * 0.08);
  p.box(0, thick * 0.5, 0, w - thick, h - thick, d * 0.16, glass, 0, { glass: true });
  frame(p, w, h, d * 0.6, thick, c);
  for (let i = 1; i < n; i++) p.box(-w / 2 + i * w / n, 0, 0, thick * 0.8, h, d * 0.55, c, 0.005);
  p.box(0, 0, 0, w + 0.06, 0.04, d, shade(c, 0.94), 0.008);
}
function handle(p: Pen, x: number, y: number, d: number, side: number): void {
  for (const s of sides) {
    p.disc(x, y, s * (d / 2 + 0.008), 0.055, 0.016, metal);
    p.box(x - side * 0.045, y - 0.011, s * (d / 2 + 0.035), 0.12, 0.022, 0.022, metal, 0.008);
  }
}
function panelDoor(p: Pen, x: number, w: number, h: number, d: number, c: string, side: number): void {
  const first = p.parts.length;
  p.box(x, 0, 0, w, h, d * 0.62, c, 0.008);
  const rows: [number, number][] = [[0.07, 0.36], [0.52, 0.41]];
  for (const [y, high] of rows) {
    p.box(x, y * h, 0, w * 0.7, high * h, d * 0.72, shade(c, 0.84), 0.008);
    p.box(x, y * h + 0.045, 0, w * 0.7 - 0.09, high * h - 0.09, d * 0.82, shade(c, 1.05), 0.012);
  }
  handle(p, x + side * (w / 2 - 0.07), h * 0.475, d * 0.62, side);
  // It opens to the front, with the hinges across from the handle.
  const opens: DoorMove = { hinge: x - side * w / 2, by: side > 0 ? -1 : 1 };
  for (const part of p.parts.slice(first)) part.opens = opens;
}

const worktop = (p: Pen, { w, h, d, a }: Size) => p.box(0, h - 0.04, 0.01, w + 0.02, 0.04, d + 0.03, a, 0.008);
function baseCabinet(p: Pen, size: Size): void {
  const { w, h, d, c, n } = size;
  p.box(0, 0, -0.03, w - 0.02, 0.09, d - 0.1, black, 0.002);
  p.box(0, 0.08, 0, w, h - 0.12, d, c, 0.006);
  p.doors(n, 0, 0.1, d / 2, w, h - 0.16, shade(c, 1.12), 'top');
  worktop(p, size);
}
function appliance(p: Pen, { w, h, d, c }: Size): void {
  p.box(0, 0.03, 0, w, h - 0.03, d, c, 0.02);
  p.box(0, 0, 0, w * 0.92, 0.04, d * 0.9, black, 0.002);
}
function screen(p: Pen, y: number, w: number, h: number, d: number, c: string, z = 0): void {
  p.box(0, y, z, w, h, d, c, min(0.015, d * 0.4));
  p.box(0, y + 0.018, z + d / 2, w - 0.03, h - 0.036, 0.006, '#22383d', 0.002, { screen: true });
  // A reflection tells glass from a board.
  p.box(-w * 0.2, y + h * 0.5, z + d / 2 + 0.002, w * 0.5, h * 0.44, 0.005, '#345259', 0.002);
}
function blades(p: Pen, count: number, reach: number, y: number, color: string): void {
  const spin = { axis: 'y' as const, x: 0, y: 0, z: 0 }, hub = min(0.13, reach * 0.24);
  for (let i = 0; i < count; i++) {
    const angle = i * 2 * PI / count, middle = (reach + hub) / 2;
    p.box(cos(angle) * hub * 1.1, y + 0.012, -sin(angle) * hub * 1.1, hub * 0.9, 0.012, 0.035, metal, 0.003, { turn: angle * 180 / PI, spin });
    p.box(cos(angle) * middle * 1.03, y, -sin(angle) * middle * 1.03, reach - hub * 1.1, 0.014, reach * 0.23, color, 0.006, { turn: angle * 180 / PI, tilt: 9, spin });
  }
}

const draw: Record<string, Draw> = {
  // --- Climate
  'ac-split'(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, h, d, c, min(0.055, h * 0.2, d * 0.28));
    // The flap is slightly open over a dark outlet.
    p.box(0, h * 0.08, d / 2 - 0.012, w * 0.88, h * 0.16, 0.03, dark, 0.008);
    p.box(0, h * 0.13, d / 2 + 0.008, w * 0.86, h * 0.07, 0.014, shade(c, 1.3), 0.005, { tilt: 24 });
    p.box(0, h * 0.31, d / 2 - 0.002, w * 0.95, 0.006, 0.008, shade(c, 0.78), 0);
    p.box(w * 0.38, h * 0.55, d / 2 + 0.001, 0.055, 0.02, 0.008, led, 0.003);
    for (let i = 0; i < 4; i++) p.box(0, h - 0.002, -d * 0.28 + i * d * 0.15, w * 0.84, 0.005, d * 0.05, shade(c, 0.72), 0);
  },
  'ac-window'(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, h, d, shade(c, 0.9), 0.02);
    p.box(0, 0.01, d / 2, w * 0.97, h - 0.02, 0.05, c, 0.02);
    for (let i = 0; i < 5; i++) p.box(0, h * 0.14 + i * h * 0.1, d / 2 + 0.026, w * 0.82, h * 0.045, 0.012, shade(c, 0.68), 0.004);
    p.box(-w * 0.14, h * 0.7, d / 2 + 0.024, w * 0.54, h * 0.2, 0.01, dark, 0.005);
    p.box(w * 0.29, h * 0.7, d / 2 + 0.024, w * 0.24, h * 0.2, 0.01, '#4b5552', 0.005);
    p.box(w * 0.29, h * 0.78, d / 2 + 0.03, w * 0.12, h * 0.05, 0.008, led, 0.002);
  },
  'ac-portable'(p, { w, h, d, c }) {
    for (const x of sides) for (const z of sides) p.ball(x * w * 0.36, 0, z * d * 0.34, 0.055, 0.055, 0.055, black);
    p.box(0, 0.04, 0, w, h - 0.04, d, c, min(0.07, w * 0.16));
    p.box(0, h * 0.7, d / 2 - 0.01, w * 0.78, h * 0.17, 0.04, dark, 0.012);
    for (const y of [0.74, 0.79]) p.box(0, h * y, d / 2 + 0.008, w * 0.72, 0.012, 0.016, shade(c, 0.9), 0.004, { tilt: 20 });
    for (let i = 0; i < 6; i++) p.box(0, h * (0.14 + i * 0.05), d / 2, w * 0.66, 0.012, 0.01, shade(c, 0.74), 0.002);
    p.box(0, h - 0.006, d * 0.12, w * 0.5, 0.012, d * 0.3, dark, 0.005);
    p.box(0, h, d * 0.12, w * 0.2, 0.008, d * 0.08, led, 0.002);
  },
  'ac-outdoor'(p, { w, h, d, c }) {
    for (const s of sides) p.box(s * w * 0.34, 0, 0, 0.07, 0.07, d * 0.95, '#4b5552', 0.005);
    p.box(0, 0.06, 0, w, h - 0.06, d, c, 0.025);
    const size = min(w * 0.62, h * 0.8), x = -w * 0.15, y = 0.06 + (h - 0.06) / 2;
    p.disc(x, y, d / 2, size, 0.02, dark);
    for (let i = 0; i < 3; i++) p.box(x, y - size * 0.07, d / 2 + 0.012, size * 0.86, size * 0.14, 0.012, '#5b6866', 0.01, { roll: i * 60 });
    for (const scale of [0.35, 0.65]) p.disc(x, y, d / 2 + 0.016, size * scale, 0.006, '#7f8b89', { top: [1, 1] });
    p.disc(x, y, d / 2 + 0.022, size * 0.2, 0.014, c);
    for (let i = 0; i < 6; i++) p.box(w * 0.36, h * 0.24 + i * h * 0.09, d / 2, w * 0.18, 0.015, 0.01, shade(c, 0.7), 0.002);
  },
  thermostat(p, { w, h, d, c, a }) {
    const size = min(w, h);
    p.box(0, 0, -d * 0.4, w, h, d * 0.2, shade(c, 0.92), min(w, h) * 0.12);
    p.disc(0, h / 2, 0, size * 0.96, d * 0.8, c);
    p.disc(0, h / 2, d * 0.42, size * 0.78, d * 0.18, a);
    p.box(0, h * 0.44, d * 0.52, size * 0.34, h * 0.13, d * 0.06, led, 0.002);
  },
  radiator(p, { w, h, d, c }) {
    const ribs = max(3, round(w / 0.085)), each = w / ribs;
    for (const y of [0.1, 0.84]) p.box(0, h * y, 0, w * 0.98, h * 0.07, d * 0.5, shade(c, 0.86), 0.01);
    for (let i = 0; i < ribs; i++) p.box(-w / 2 + (i + 0.5) * each, h * 0.06, 0, each * 0.72, h * 0.94, d, c, min(each * 0.34, d * 0.4));
    for (const s of sides) p.box(s * w * 0.38, 0, 0, 0.03, h * 0.1, d * 0.6, shade(c, 0.7), 0.004);
  },
  fireplace(p, { w, h, d, c, a }) {
    const side = w * 0.2;
    for (const s of sides) p.box(s * (w - side) / 2, 0.06, 0, side, h * 0.76, d, c, 0.01);
    p.box(0, h * 0.64, 0, w, h * 0.27, d, c, 0.01);
    p.box(0, 0.06, -d * 0.28, w - side * 1.9, h * 0.62, d * 0.4, black, 0.002);
    p.box(0, 0, 0.05, w * 1.02, 0.06, d + 0.1, shade(c, 0.8), 0.008);
    p.box(0, h * 0.9, 0.02, w * 1.06, h * 0.1, d + 0.06, a, 0.012);
    for (const [x, y, turn] of [[-0.06, 0.08, 12], [0.06, 0.08, -10], [0, 0.17, 4]]) p.tube(x * w, y, 0, w * 0.34, 0.09, 0.09, '#7b5a40', { lie: 'x', turn });
    for (const [x, high] of [[-0.08, 0.17], [0, 0.26], [0.08, 0.2]]) p.ball(x * w, 0.2, 0.01, 0.1, high, 0.07, x ? '#f0a23c' : '#ffcf6b');
  },
  'fan-ceiling'(p, { w, h, c, a, n }) {
    const low = h * 0.2;
    p.tube(0, h * 0.88, 0, 0.14, h * 0.12, 0.14, a, { top: [1.25, 1.25] });
    p.tube(0, low + 0.06, 0, 0.03, h * 0.9 - low - 0.06, 0.03, a);
    p.tube(0, low - 0.02, 0, 0.2, 0.11, 0.2, a, { top: [0.72, 0.72] });
    p.ball(0, max(0, low - 0.09), 0, 0.17, 0.12, 0.17, '#fff1cf', { light: true });
    blades(p, n, w / 2, low + 0.02, c);
  },
  'fan-pedestal'(p, { w, h, d, c, a, n }) {
    const size = min(w, h * 0.72), middle = h - size / 2, front = d * 0.08, thick = min(0.16, d * 0.4);
    p.tube(0, 0, 0, min(w, d) * 0.9, 0.035, min(w, d) * 0.9, a, { top: [0.86, 0.86] });
    p.tube(0, 0.03, -0.02, 0.035, middle - 0.03, 0.035, metal);
    p.disc(0, middle, -d * 0.12, size * 0.3, d * 0.3, c);
    // Rings and spokes stand for the cage.
    p.disc(0, middle, front - thick / 2, size, 0.02, shade(c, 0.9), { glass: true });
    const rings = 24;
    for (let i = 0; i < rings; i++) {
      const angle = i * 2 * PI / rings, x = cos(angle) * size * 0.485, y = sin(angle) * size * 0.485;
      p.box(x, middle + y - size * 0.07, front, 0.018, size * 0.14, thick, c, 0.005, { roll: angle * 180 / PI });
    }
    for (let i = 0; i < 4; i++) p.box(0, middle - 0.004, front + thick / 2, size * 0.96, 0.008, 0.008, c, 0, { roll: i * 45 });
    p.disc(0, middle, front + thick / 2 + 0.004, size * 0.2, 0.014, a);
    const spin = { axis: 'z' as const, x: 0, y: middle, z: front };
    for (let i = 0; i < n; i++) {
      const angle = i * 2 * PI / n + 0.3, reach = size * 0.25;
      p.ball(cos(angle) * reach, middle + sin(angle) * reach - size * 0.1, front, size * 0.4, size * 0.2, 0.02, '#7fb0c4', { roll: angle * 180 / PI, spin });
    }
  },

  // --- Lighting
  'lamp-floor'(p, { w, h, d, c, a }) {
    const shadeHigh = min(0.32, h * 0.3);
    p.tube(0, 0, 0, w * 0.72, 0.03, d * 0.72, a, { top: [0.9, 0.9] });
    p.tube(0, 0.03, 0, 0.026, h - shadeHigh, 0.026, a);
    p.tube(0, h - shadeHigh, 0, w, shadeHigh, d, c, { top: [0.66, 0.66], light: true });
  },
  'lamp-table'(p, { w, h, d, c, a }) {
    p.tube(0, 0, 0, w * 0.44, h * 0.05, d * 0.44, shade(a, 0.8));
    p.ball(0, h * 0.04, 0, w * 0.48, h * 0.4, d * 0.48, a);
    p.tube(0, h * 0.4, 0, 0.022, h * 0.2, 0.022, brass);
    p.tube(0, h * 0.5, 0, w, h * 0.5, d, c, { top: [0.66, 0.66], light: true });
  },
  'lamp-desk'(p, { w, h, d, c }) {
    const foot = min(w * 0.42, d * 0.9), x = -w / 2 + foot / 2;
    p.tube(x, 0, 0, foot, 0.025, foot, c);
    p.box(x + w * 0.07, 0.01, 0, 0.018, h * 0.6, 0.018, c, 0.004, { roll: -14 });
    p.box(x + w * 0.32, h * 0.7, 0, w * 0.5, 0.018, 0.018, c, 0.004, { roll: 26 });
    p.ball(x + w * 0.13, h * 0.57, 0, 0.035, 0.035, 0.035, metal);
    p.tube(w * 0.33, h * 0.68, 0, w * 0.36, h * 0.2, w * 0.36, c, { top: [0.45, 0.45] });
    p.ball(w * 0.33, h * 0.63, 0, w * 0.24, h * 0.1, w * 0.24, '#ffe9b8', { light: true });
  },
  'light-ceiling'(p, { w, h, d, c, a }) {
    p.tube(0, h * 0.6, 0, w * 0.8, h * 0.4, d * 0.8, a);
    p.ball(0, 0, 0, w, h * 0.96, d, c, { light: true });
  },
  'light-pendant'(p, { w, h, d, c }) {
    const high = min(h * 0.6, w * 0.72);
    p.tube(0, h - 0.025, 0, min(0.1, w * 0.35), 0.025, min(0.1, w * 0.35), c);
    p.tube(0, high, 0, 0.012, h - high, 0.012, dark);
    p.tube(0, high * 0.94, 0, w * 0.18, high * 0.14, d * 0.18, brass);
    p.tube(0, high * 0.16, 0, w, high * 0.8, d, c, { top: [0.24, 0.24] });
    p.ball(0, 0, 0, w * 0.5, high * 0.4, d * 0.5, '#fff1cf', { light: true });
  },
  'light-chandelier'(p, { w, h, c, n }) {
    p.tube(0, h - 0.03, 0, w * 0.18, 0.03, w * 0.18, c);
    p.tube(0, h * 0.4, 0, 0.018, h * 0.6, 0.018, c);
    p.ball(0, h * 0.12, 0, w * 0.18, h * 0.3, w * 0.18, c);
    for (let i = 0; i < n; i++) {
      const angle = i * 2 * PI / n, x = cos(angle), z = sin(angle), reach = w / 2 - w * 0.09;
      p.box(x * reach / 2, h * 0.2, z * reach / 2, reach, 0.018, 0.018, c, 0.004, { turn: -angle * 180 / PI });
      p.tube(x * reach, h * 0.2, z * reach, w * 0.1, h * 0.05, w * 0.1, c);
      p.tube(x * reach, h * 0.25, z * reach, w * 0.13, h * 0.2, w * 0.13, '#fff1cf', { top: [0.75, 0.75], light: true });
    }
  },
  'light-spots'(p, { w, h, d, c, n }) {
    p.box(0, h * 0.84, 0, w, h * 0.16, d * 0.4, c, 0.005);
    const size = min(d * 0.85, w / n * 0.8);
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + (i + 0.5) * w / n, lean = (i % 2 ? 1 : -1) * 16;
      p.tube(x, h * 0.6, 0, 0.014, h * 0.28, 0.014, metal);
      p.tube(x, h * 0.1, 0, size, h * 0.58, size, c, { roll: lean });
      p.ball(x + lean * 0.001 * h / 0.18, 0, 0, size * 0.78, h * 0.26, size * 0.78, '#fff1cf', { light: true });
    }
  },
  'light-recessed'(p, { w, h, d, c }) {
    p.tube(0, h * 0.3, 0, w, h * 0.7, d, c);
    p.tube(0, 0, 0, w * 0.74, h * 0.5, d * 0.74, '#fff1cf', { light: true });
  },
  'light-tube'(p, { w, h, d, c }) {
    const long = w >= d, size = long ? w : d, wide = long ? d : w;
    const bar = (y: number, l: number, high: number, deep: number, color: string, look?: Look) =>
      p.box(0, y, 0, long ? l : deep, high, long ? deep : l, color, min(high, deep) * 0.3, look);
    bar(h * 0.5, size, h * 0.5, wide, c);
    bar(0, size * 0.94, h * 0.55, wide * 0.55, '#fffaf0', { light: true });
    for (const s of sides) p.box(long ? s * size * 0.48 : 0, h * 0.02, long ? 0 : s * size * 0.48, long ? size * 0.03 : wide * 0.66, h * 0.55, long ? wide * 0.66 : size * 0.03, shade(c, 0.8), 0.003);
  },
  'light-wall'(p, { w, h, d, c, a }) {
    p.box(0, h * 0.18, -d / 2 + 0.01, w * 0.46, h * 0.5, 0.02, a, 0.008);
    p.box(0, h * 0.28, -d * 0.18, 0.022, 0.022, d * 0.6, a, 0.005);
    p.tube(0, h * 0.24, d * 0.06, 0.03, h * 0.2, 0.03, a);
    p.tube(0, h * 0.36, d * 0.06, min(w, d * 0.88), h * 0.64, min(w, d * 0.88), c, { top: [0.7, 0.7], light: true });
  },

  // --- Switches and outlets. They are small, so their details stand out more than real ones do.
  'switch-rocker'(p, { w, h, d, c, n }) {
    p.box(0, 0, -d * 0.2, w, h, d * 0.6, c, min(w, h) * 0.1);
    const each = w * 0.84 / n;
    for (let i = 0; i < n; i++) {
      const x = -w * 0.42 + (i + 0.5) * each, wide = min(each * 0.8, h * 0.42);
      p.box(x, h * 0.18, d * 0.08, wide + w * 0.05, h * 0.64, d * 0.12, shade(c, 0.62), 0.002);
      p.box(x, h * 0.2, d * 0.18, wide, h * 0.6, d * 0.4, shade(c, 0.97), 0.003, { tilt: 5 });
      p.box(x, h * 0.67, d * 0.43, wide * 0.3, h * 0.03, d * 0.1, '#3fae7f', 0);
    }
  },
  'switch-dimmer'(p, { w, h, d, c }) {
    p.box(0, 0, -d * 0.3, w, h, d * 0.4, c, min(w, h) * 0.1);
    p.disc(0, h / 2, 0, min(w, h) * 0.62, d * 0.3, shade(c, 0.7));
    p.disc(0, h / 2, d * 0.2, min(w, h) * 0.5, d * 0.6, shade(c, 0.95));
    p.box(0, h * 0.58, d * 0.48, w * 0.05, h * 0.12, d * 0.08, '#3fae7f', 0);
  },
  'switch-panel'(p, { w, h, d, c }) {
    p.box(0, 0, -d * 0.1, w, h, d * 0.8, '#e9ecea', min(w, h) * 0.08);
    p.box(0, h * 0.07, d * 0.25, w * 0.92, h * 0.86, d * 0.25, c, 0.004);
    const across = w > h * 1.2 ? 4 : 3, down = w > h * 1.2 ? 2 : 3, colors = ['#8fd2ff', led, '#f0c36b', '#d98f7c'];
    for (let i = 0; i < across; i++) for (let j = 0; j < down; j++) {
      p.box(-w * 0.4 + (i + 0.5) * w * 0.8 / across, h * 0.14 + j * h * 0.56 / down, d * 0.39, w * 0.6 / across, h * 0.42 / down, d * 0.06, colors[(i * 3 + j) % 4], 0.002);
    }
    p.box(-w * 0.2, h * 0.8, d * 0.39, w * 0.4, h * 0.05, d * 0.06, '#e9ecea', 0);
  },
  'outlet-wall'(p, { w, h, d, c, n }) {
    p.box(0, 0, -d * 0.2, w, h, d * 0.6, c, min(w, h) * 0.1);
    // Sockets run along the longer side.
    const upright = h >= w, each = (upright ? h : w) * 0.9 / n, size = min(each * 0.86, (upright ? w : h) * 0.72);
    for (let i = 0; i < n; i++) {
      const along = (i - (n - 1) / 2) * each, x = upright ? 0 : along, y = h / 2 + (upright ? along : 0);
      p.disc(x, y, d * 0.16, size, d * 0.16, shade(c, 0.74));
      p.disc(x, y, d * 0.24, size * 0.88, d * 0.16, shade(c, 0.96));
      for (const s of sides) p.box(x + s * size * 0.17, y + size * 0.02, d * 0.34, size * 0.09, size * 0.26, d * 0.1, black, 0);
      p.disc(x, y - size * 0.2, d * 0.34, size * 0.16, d * 0.1, black);
    }
  },
  'outlet-strip'(p, { w, h, d, c, n }) {
    p.box(0, 0, 0, w, h, d, c, min(h, d) * 0.25);
    const each = w * 0.84 / n, size = min(each * 0.8, d * 0.66);
    for (let i = 0; i < n; i++) {
      const x = -w * 0.36 + (i + 0.5) * each;
      p.tube(x, h - 0.002, 0, size, 0.005, size, shade(c, 0.7));
      for (const s of sides) p.box(x + s * size * 0.18, h + 0.002, 0, size * 0.1, 0.003, size * 0.34, black, 0);
    }
    p.box(-w * 0.43, h - 0.004, 0, w * 0.07, 0.014, d * 0.4, '#d2513e', 0.003);
    p.tube(w / 2 + 0.05, h * 0.3, 0, 0.12, 0.016, 0.016, dark, { lie: 'x' });
  },
  'breaker-panel'(p, { w, h, d, c }) {
    p.box(0, 0, -d * 0.1, w, h, d * 0.8, shade(c, 0.9), 0.008);
    p.box(0, h * 0.03, d * 0.32, w * 0.94, h * 0.94, d * 0.2, c, 0.008);
    p.box(0, h * 0.12, d * 0.42, w * 0.78, h * 0.76, d * 0.03, shade(c, 0.8), 0.002);
    p.box(w * 0.38, h * 0.44, d * 0.46, w * 0.05, h * 0.12, d * 0.12, dark, 0.004);
    p.box(-w * 0.08, h * 0.72, d * 0.44, w * 0.3, h * 0.08, d * 0.03, '#f0c36b', 0);
  },

  // --- Vehicles
  'car-sedan': car({ belt: 0.63, cabin: [-0.045, 0.53], roof: [0.55, -0.01] }),
  'car-hatchback': car({ belt: 0.61, cabin: [-0.12, 0.66], roof: [0.66, -0.035] }),
  'car-suv': car({ belt: 0.59, cabin: [-0.11, 0.7], roof: [0.77, -0.035], nose: 0.03, wheels: 1.1 }),
  'car-sport': car({ belt: 0.66, cabin: [-0.09, 0.4], roof: [0.46, -0.02], nose: 0.12, wheels: 1.12 }),
  'car-pickup': car({ belt: 0.6, cabin: [0.06, 0.36], roof: [0.72, -0.01], nose: 0.02, wheels: 1.02, bed: true }),
  'car-van': car({ belt: 0.5, cabin: [-0.075, 0.82], roof: [0.86, -0.045], nose: 0.05, wheels: 0.8, closed: true }),
  'truck-box'(p, { w, h, d, c, a }) {
    const size = min(0.3 * h, 0.14 * d), cab = d * 0.25, deck = size * 0.95, body = w * 0.95;
    p.box(0, size * 0.55, 0, w * 0.5, deck - size * 0.4, d * 0.94, dark, 0.02);
    p.box(0, deck, -cab / 2 - 0.04, w, h - deck, d - cab - 0.1, a, 0.03);
    for (let i = 1; i < 6; i++) for (const s of sides) p.box(s * w / 2, deck + 0.05, -d / 2 + i * (d - cab) / 6, 0.012, h - deck - 0.1, 0.02, shade(a, 0.8), 0);
    for (const s of sides) p.box(s * w * 0.23, deck + 0.06, -d / 2 + 0.005, w * 0.44, h - deck - 0.12, 0.02, shade(a, 0.9), 0.005);
    const z = (d - cab) / 2, low = size * 0.5, top = h * 0.78, belt = low + (top - low) * 0.52;
    p.box(0, low, z, body, belt - low, cab, c, 0.08);
    p.box(0, belt - 0.04, z - 0.03, body * 0.97, top - belt, cab - 0.08, '#1c2e31', 0, { top: [0.93, 0.78, -cab * 0.08] });
    p.box(0, belt - 0.04, z - cab * 0.33, body, top - belt, cab * 0.28, c, 0, { top: [0.93, 0.98] });
    p.box(0, top - 0.07, z - cab * 0.11, body * 0.93, 0.1, cab * 0.8, c, 0.04);
    for (const s of sides) {
      for (const along of [0.36, -0.28]) wheel(p, s * (w / 2 - 0.16), along * d, size, 0.26);
      p.box(s * body * 0.38, low + 0.16, d / 2, body * 0.16, 0.14, 0.05, '#fff1c9', 0.02);
      p.box(s * (w / 2 + 0.06), belt, d / 2 - cab * 0.25, 0.08, 0.34, 0.14, dark, 0.02);
    }
    p.box(0, low + 0.14, d / 2, body * 0.48, 0.2, 0.04, black, 0.015);
    p.box(0, low - 0.1, d / 2 - 0.04, body, 0.18, 0.12, dark, 0.03);
  },
  motorcycle(p, { w, h, d, c }) {
    const size = min(h * 0.56, d * 0.31), at = d / 2 - size / 2;
    for (const s of sides) wheel(p, 0, s * at, size, 0.13);
    p.box(0, size * 0.42, -0.02, 0.26, h * 0.27, d * 0.28, '#5b6866', 0.05);
    p.ball(0, h * 0.5, d * 0.1, 0.32, h * 0.26, d * 0.28, c);
    p.box(0, h * 0.6, -d * 0.16, 0.27, 0.09, d * 0.32, black, 0.04, { tilt: 4 });
    p.box(0, h * 0.54, -d * 0.33, 0.2, 0.09, d * 0.14, c, 0.03, { tilt: 14 });
    for (const s of sides) {
      p.tube(s * 0.1, size * 0.45, at - 0.13 * size / 0.6, 0.04, h * 0.6, 0.04, metal, { tilt: -24 });
      p.tube(s * w * 0.3, h * 0.88, d * 0.22, w * 0.4, 0.04, 0.04, black, { lie: 'x', turn: s * 12 });
      p.tube(s * 0.16, size * 0.34, -d * 0.2, 0.08, 0.08, d * 0.38, metal, { lie: 'z', tilt: 5 });
      p.ball(s * w * 0.36, h * 0.92, d * 0.2, 0.09, 0.07, 0.03, dark);
    }
    p.disc(0, h * 0.77, d * 0.29, 0.18, 0.12, '#fff1c9');
    p.box(0, size * 0.97, at, 0.15, 0.03, size * 0.7, c, 0.01);
  },
  bicycle(p, { w, h, d, c }) {
    const size = min(h * 0.64, d * 0.39), at = d / 2 - size / 2, hub = size / 2;
    const bar = (x: number, y0: number, z0: number, y1: number, z1: number, color = c, thick = 0.035) => {
      const length = Math.hypot(y1 - y0, z1 - z0);
      p.tube(x, (y0 + y1) / 2 - length / 2, (z0 + z1) / 2, thick, length, thick, color, { tilt: Math.atan2(z1 - z0, y1 - y0) * 180 / PI });
    };
    for (const s of sides) {
      const spokes = 20;
      for (let i = 0; i < spokes; i++) {
        const angle = i * 2 * PI / spokes;
        p.box(0, hub + sin(angle) * (hub - 0.02) - size * 0.085, s * at + cos(angle) * (hub - 0.02), 0.035, size * 0.17, 0.035, black, 0.008, { tilt: -angle * 180 / PI });
        if (i < 5) p.box(0, hub - size * 0.47, s * at, 0.006, size * 0.94, 0.006, metal, 0, { tilt: i * 36 });
      }
      p.tube(0, hub - 0.035, s * at, 0.1, 0.07, 0.07, metal, { lie: 'x' });
    }
    const crank = [hub * 0.85, -d * 0.04], saddle = [h * 0.8, -d * 0.13], head = [h * 0.8, d * 0.2];
    bar(0, crank[0], crank[1], saddle[0], saddle[1]);
    bar(0, crank[0], crank[1], head[0] - 0.06, head[1]);
    bar(0, saddle[0] - 0.05, saddle[1] + 0.01, head[0], head[1]);
    for (const x of [-0.04, 0.04]) {
      bar(x, hub, -at, crank[0], crank[1], c, 0.022);
      bar(x, hub, -at, saddle[0] - 0.05, saddle[1], c, 0.022);
      bar(x, hub, at, head[0], head[1], c, 0.026);
    }
    bar(0, head[0], head[1], h * 0.96, head[1] - 0.04, metal);
    p.tube(0, h * 0.94, head[1] - 0.02, w, 0.03, 0.03, dark, { lie: 'x' });
    for (const s of sides) p.tube(s * w * 0.42, h * 0.935, head[1] - 0.02, w * 0.2, 0.042, 0.042, black, { lie: 'x' });
    p.box(0, h * 0.84, saddle[1] - 0.04, 0.15, 0.05, 0.27, black, 0.022, { top: [0.8, 0.9] });
    p.tube(0.05, crank[0] - 0.09, crank[1], 0.02, 0.18, 0.18, metal, { lie: 'x' });
  },

  // --- Tables
  'table-dining'(p, { w, h, d, c }) {
    const top = min(0.045, h * 0.1), leg = min(0.07, w * 0.09, d * 0.12);
    p.box(0, h - top, 0, w, top, d, c, 0.015);
    p.box(0, h - top - 0.07, 0, w - leg * 2.2, 0.07, d - leg * 2.2, shade(c, 0.8), 0.004);
    p.legs(w - 0.08, h - top, d - 0.08, leg, shade(c, 0.88));
  },
  'table-round'(p, { w, h, d, c }) {
    p.tube(0, h - 0.045, 0, w, 0.045, d, c);
    p.tube(0, h - 0.075, 0, w * 0.5, 0.03, d * 0.5, shade(c, 0.8));
    p.tube(0, 0.04, 0, w * 0.12, h - 0.09, d * 0.12, shade(c, 0.88));
    p.tube(0, 0, 0, w * 0.56, 0.06, d * 0.56, shade(c, 0.8), { top: [0.35, 0.35] });
  },
  'table-coffee'(p, { w, h, d, c }) {
    p.box(0, h - 0.045, 0, w, 0.045, d, c, 0.018);
    p.legs(w - 0.06, h - 0.045, d - 0.06, min(0.05, w * 0.1), shade(c, 0.82));
    p.box(0, h * 0.28, 0, w - 0.1, 0.025, d - 0.1, shade(c, 0.9), 0.005);
    if (w > 0.7) {
      p.box(-w * 0.2, h * 0.28 + 0.025, 0, 0.3, 0.035, 0.22, '#33607a', 0.005, { turn: 8 });
      p.box(-w * 0.19, h * 0.28 + 0.06, 0, 0.25, 0.03, 0.19, '#e0a84e', 0.005, { turn: -5 });
    }
  },
  desk(p, { w, h, d, c, a }) {
    p.box(0, h - 0.035, 0, w, 0.035, d, c, 0.012);
    for (const s of sides) {
      for (const z of sides) p.box(s * (w / 2 - 0.07), 0, z * (d / 2 - 0.07), 0.04, h - 0.035, 0.04, a, 0.005);
      p.box(s * (w / 2 - 0.07), 0, 0, 0.045, 0.03, d - 0.04, a, 0.008);
      p.box(s * (w / 2 - 0.07), h - 0.075, 0, 0.04, 0.04, d - 0.16, a, 0.005);
    }
    p.box(0, h * 0.5, -d / 2 + 0.07, w - 0.16, h * 0.34, 0.018, shade(c, 0.82), 0.003);
  },
  'desk-drawers'(p, { w, h, d, c, n }) {
    const stack = min(0.45, w * 0.32), x = (w - stack) / 2 - 0.03, high = h - 0.04;
    p.box(0, high, 0, w, 0.04, d, c, 0.012);
    p.box(x, 0.03, 0, stack, high - 0.03, d - 0.06, shade(c, 0.86), 0.005);
    p.drawers(n, x, 0.06, d / 2 - 0.02, stack - 0.03, high - 0.08, shade(c, 1.08));
    p.box(-w / 2 + 0.05, 0, 0, 0.04, high, d - 0.06, shade(c, 0.86), 0.005);
    p.box((-stack + 0.04) / 2, h * 0.45, -d / 2 + 0.06, w - stack - 0.1, h * 0.45, 0.018, shade(c, 0.78), 0.003);
  },
  workbench(p, { w, h, d, c, a }) {
    p.box(0, h - 0.08, 0, w, 0.08, d, c, 0.01);
    for (let i = 1; i < 4; i++) p.box(0, h - 0.002, -d / 2 + i * d / 4, w * 0.995, 0.004, 0.008, shade(c, 0.7), 0);
    p.legs(w - 0.08, h - 0.08, d - 0.08, 0.09, a);
    p.box(0, h * 0.22, 0, w - 0.12, 0.035, d - 0.12, shade(c, 0.85), 0.004);
    p.box(-w * 0.24, h * 0.22 + 0.035, 0, min(0.5, w * 0.3), h * 0.26, d * 0.5, '#b5533a', 0.02);
    p.box(-w * 0.24, h * 0.48 + 0.045, 0, min(0.24, w * 0.15), 0.025, 0.03, dark, 0.006);
    p.box(w * 0.2, h * 0.22 + 0.035, 0, min(0.45, w * 0.28), h * 0.2, d * 0.55, '#8b9a98', 0.01);
    p.box(w * 0.38, h, d * 0.28, 0.14, 0.12, 0.2, a, 0.015);
  },
  'kitchen-island'(p, { w, h, d, c, a }) {
    p.box(0, 0, 0, w - 0.14, 0.09, d - 0.34, black, 0.002);
    p.box(0, 0.08, -0.08, w - 0.08, h - 0.13, d - 0.24, c, 0.008);
    p.box(0, h - 0.05, 0, w, 0.05, d, a, 0.012);
    const panels = max(1, round(w / 0.6)), each = (w - 0.1) / panels;
    for (let i = 0; i < panels; i++) for (const s of sides) p.box(-w / 2 + 0.05 + (i + 0.5) * each, 0.13, -0.08 + s * (d - 0.24) / 2, each - 0.05, h - 0.23, 0.02, shade(c, 1.12), 0.008);
  },

  // --- Seating
  'chair-dining'(p, { w, h, d, c }) {
    const seat = min(0.46, h * 0.52), leg = 0.038, wood = shade(c, 0.8);
    p.box(0, seat - 0.045, 0, w, 0.045, d, c, 0.018);
    for (const x of sides) {
      p.box(x * (w / 2 - 0.035), 0, d / 2 - 0.04, leg, seat - 0.04, leg, wood, 0.006);
      p.box(x * (w / 2 - 0.035), 0, -d / 2 + 0.04, leg, h * 0.98, leg, wood, 0.006);
      p.box(x * (w / 2 - 0.035), seat * 0.4, 0, 0.022, 0.03, d - 0.08, wood, 0.004);
    }
    p.box(0, h - 0.16, -d / 2 + 0.04, w - 0.05, 0.16, 0.03, c, 0.012);
    p.box(0, h - 0.29, -d / 2 + 0.04, w - 0.08, 0.06, 0.022, c, 0.008);
  },
  'chair-office'(p, { w, h, d, c, a }) {
    const seat = h * 0.44, size = min(w, d);
    for (let i = 0; i < 5; i++) {
      const turn = i * 72 + 18, angle = turn * PI / 180, reach = size * 0.42;
      p.box(cos(angle) * reach / 2, 0.055, -sin(angle) * reach / 2, reach, 0.035, 0.05, a, 0.008, { turn });
      p.ball(cos(angle) * reach, 0, -sin(angle) * reach, 0.06, 0.06, 0.06, black);
    }
    p.tube(0, 0.07, 0, 0.05, seat - 0.1, 0.05, a);
    p.box(0, seat - 0.05, 0.02, w * 0.78, 0.1, d * 0.78, c, 0.045);
    p.box(0, seat + 0.1, -d * 0.36, w * 0.7, h - seat - 0.1, 0.085, c, 0.04, { tilt: -6 });
    p.box(0, seat - 0.04, -d * 0.4, 0.07, 0.3, 0.03, a, 0.008);
    for (const s of sides) {
      p.box(s * w * 0.44, seat, -d * 0.04, 0.03, h * 0.17, 0.05, a, 0.006);
      p.box(s * w * 0.44, seat + h * 0.17, 0, 0.065, 0.03, d * 0.42, dark, 0.014);
    }
  },
  armchair(p, { w, h, d, c }) {
    const arm = w * 0.19, back = d * 0.24, inner = w - arm * 2;
    for (const x of sides) for (const z of sides) p.box(x * (w / 2 - 0.09), 0, z * (d / 2 - 0.09), 0.05, 0.11, 0.05, '#4a3a2c', 0.005);
    p.box(0, 0.09, 0, w, h * 0.27, d, shade(c, 0.88), 0.05);
    p.box(0, 0.1, -d / 2 + back / 2, w, h - 0.1, back, c, 0.09);
    for (const s of sides) p.box(s * (w - arm) / 2, 0.1, 0, arm, h * 0.68 - 0.1, d, c, 0.07);
    p.box(0, h * 0.34, back / 2, inner - 0.01, h * 0.18, d - back - 0.02, shade(c, 1.14), 0.06);
    p.box(0, h * 0.5, -d / 2 + back + 0.05, inner - 0.02, h * 0.4, 0.13, shade(c, 1.07), 0.06, { tilt: -9 });
  },
  stool(p, { w, h, d, c }) {
    p.tube(0, h - 0.045, 0, w, 0.045, d, c);
    for (const x of sides) for (const z of sides) p.box(x * w * 0.3, 0, z * d * 0.3, 0.035, h - 0.03, 0.035, shade(c, 0.8), 0.006, { tilt: -z * 5, roll: x * 5 });
    const y = h * 0.36;
    for (const s of sides) {
      p.box(0, y, s * d * 0.31, w * 0.62, 0.022, 0.022, shade(c, 0.7), 0.004);
      p.box(s * w * 0.31, y, 0, 0.022, 0.022, d * 0.62, shade(c, 0.7), 0.004);
    }
  },
  bench(p, { w, h, d, c }) {
    for (const s of [-1, 0, 1]) p.box(0, h - 0.04, s * d / 3, w, 0.04, d / 3 - 0.012, c, 0.01);
    for (const s of sides) {
      p.box(s * (w / 2 - 0.13), 0, 0, 0.05, h - 0.04, d * 0.86, shade(c, 0.8), 0.008);
      p.box(s * (w / 2 - 0.13), 0, 0, 0.06, h * 0.3, d * 0.4, shade(c, 0.66), 0.004);
    }
    p.box(0, h * 0.42, 0, w - 0.3, 0.06, 0.03, shade(c, 0.8), 0.005);
  },
  sofa,
  'sofa-corner'(p, { w, h, d, c, n }) {
    const deep = min(0.95, d * 0.58), long = min(0.95, w * 0.38);
    const own = new Pen();
    sofa(own, { w, h, d: deep, c, a: c, n });
    for (const part of own.parts) p.parts.push({ ...part, z: part.z - (d - deep) / 2 });
    // The chaise takes the place of the right arm.
    const x = w / 2 - long / 2, ahead = d - deep, z = d / 2 - ahead / 2;
    p.box(x, 0.08, z - 0.06, long, h * 0.3, ahead + 0.12, shade(c, 0.88), 0.05);
    p.box(x - 0.01, h * 0.31, z - 0.1, long - 0.04, h * 0.19, ahead + 0.16, shade(c, 1.14), 0.06);
    for (const s of sides) p.box(x + s * (long / 2 - 0.1), 0, d / 2 - 0.1, 0.05, 0.1, 0.05, '#4a3a2c', 0.005);
  },

  // --- Beds
  bed(p, { w, h, d, c, a }) {
    const top = min(h * 0.62, 0.62), rail = top * 0.5;
    for (const s of sides) p.box(s * (w / 2 - 0.06), 0, d / 2 - 0.08, 0.07, 0.12, 0.07, shade(a, 0.8), 0.006);
    p.box(0, 0.08, 0.02, w, rail - 0.08, d - 0.06, a, 0.02);
    p.box(0, 0, -d / 2 + 0.035, w + 0.04, h, 0.07, a, 0.025);
    p.box(0, h * 0.56, -d / 2 + 0.072, w * 0.9, h * 0.36, 0.02, shade(a, 1.14), 0.01);
    bedding(p, w, d - 0.1, rail, top - rail - 0.03, c, 0.03);
  },
  'bed-bunk'(p, { w, h, d, c, a }) {
    p.legs(w, h, d, 0.07, a);
    for (const y of [h * 0.16, h * 0.66]) {
      for (const s of sides) p.box(s * (w / 2 - 0.03), y, 0, 0.035, 0.13, d - 0.1, a, 0.006);
      for (const s of sides) p.box(0, y, s * (d / 2 - 0.035), w - 0.1, 0.13, 0.035, a, 0.006);
      bedding(p, w - 0.09, d - 0.12, y + 0.06, 0.15, c);
    }
    for (const s of sides) p.box(s * (w / 2 - 0.03), h * 0.9, s < 0 ? 0 : -d * 0.14, 0.03, 0.06, s < 0 ? d - 0.1 : d * 0.66, a, 0.006);
    for (const s of sides) p.box(0, h * 0.9, s * (d / 2 - 0.035), w - 0.1, 0.06, 0.03, a, 0.006);
    for (const z of [0.24, 0.4]) p.box(w / 2 + 0.01, 0, d * z, 0.035, h * 0.98, 0.04, shade(a, 0.84), 0.006);
    for (let i = 1; i < 6; i++) p.box(w / 2 + 0.01, i * h * 0.145, d * 0.32, 0.03, 0.03, d * 0.16, shade(a, 0.84), 0.006);
  },
  crib(p, { w, h, d, c, a }) {
    p.legs(w, h, d, 0.05, c);
    for (const y of [h * 0.28, h - 0.05]) {
      for (const s of sides) p.box(s * (w / 2 - 0.025), y, 0, 0.03, 0.045, d - 0.06, c, 0.006);
      for (const s of sides) p.box(0, y, s * (d / 2 - 0.025), w - 0.06, 0.045, 0.03, c, 0.006);
    }
    const bars = (long: number, put: (at: number) => void) => { const count = round(long / 0.11); for (let i = 1; i < count; i++) put(-long / 2 + i * long / count); };
    for (const s of sides) {
      bars(d, (z) => p.box(s * (w / 2 - 0.025), h * 0.3, z, 0.016, h * 0.66, 0.016, c, 0));
      bars(w, (x) => p.box(x, h * 0.3, s * (d / 2 - 0.025), 0.016, h * 0.66, 0.016, c, 0));
    }
    p.box(0, h * 0.32, 0, w - 0.08, 0.12, d - 0.08, white, 0.03);
    p.box(0, h * 0.34, d * 0.14, w - 0.07, 0.13, d * 0.58, a, 0.03);
  },

  // --- Storage
  'cabinet-doors'(p, { w, h, d, c, n }) {
    p.box(0, 0, -0.01, w - 0.06, 0.06, d - 0.06, shade(c, 0.6), 0.002);
    p.box(0, 0.05, 0, w, h - 0.07, d - 0.02, shade(c, 0.88), 0.006);
    p.box(0, h - 0.03, 0, w + 0.02, 0.03, d + 0.01, c, 0.008);
    p.doors(n, 0, 0.07, d / 2 - 0.01, w - 0.02, h - 0.115, shade(c, 1.1), h > 1.2 ? 'middle' : 'top');
  },
  dresser(p, { w, h, d, c, n }) {
    for (const x of sides) for (const z of sides) p.box(x * (w / 2 - 0.05), 0, z * (d / 2 - 0.05), 0.045, 0.08, 0.045, shade(c, 0.6), 0.004);
    p.box(0, 0.07, 0, w, h - 0.09, d - 0.02, shade(c, 0.84), 0.006);
    p.box(0, h - 0.03, 0, w + 0.02, 0.03, d + 0.01, c, 0.008);
    const columns = w > 1.1 ? 2 : 1, each = (w - 0.03) / columns;
    for (let i = 0; i < columns; i++) p.drawers(n, (i - (columns - 1) / 2) * each, 0.09, d / 2 - 0.01, each - 0.016, h - 0.13, shade(c, 1.1));
  },
  nightstand(p, { w, h, d, c }) {
    p.legs(w - 0.02, h - 0.03, d - 0.03, 0.035, shade(c, 0.74));
    p.box(0, h - 0.028, 0, w, 0.028, d, c, 0.008);
    p.box(0, h * 0.58, 0, w - 0.03, h * 0.36, d - 0.05, shade(c, 0.88), 0.004);
    p.drawers(1, 0, h * 0.59, d / 2 - 0.02, w - 0.07, h * 0.34, shade(c, 1.1));
    p.box(0, h * 0.18, 0, w - 0.04, 0.022, d - 0.04, c, 0.004);
    p.box(-w * 0.1, h * 0.18 + 0.022, 0, w * 0.4, 0.035, d * 0.55, '#33607a', 0.004, { turn: 6 });
    p.box(-w * 0.08, h * 0.18 + 0.057, 0, w * 0.34, 0.03, d * 0.48, '#e0a84e', 0.004, { turn: -4 });
  },
  wardrobe(p, { w, h, d, c, n }) {
    p.box(0, 0, -0.01, w - 0.04, 0.07, d - 0.06, shade(c, 0.6), 0.002);
    p.box(0, 0.06, 0, w, h - 0.06, d - 0.02, shade(c, 0.86), 0.008);
    p.box(0, h - 0.045, 0.005, w + 0.03, 0.045, d + 0.02, c, 0.01);
    p.doors(n, 0, 0.08, d / 2 - 0.01, w - 0.02, h - 0.14, shade(c, 1.08));
    const each = (w - 0.02) / n;
    for (let i = 0; i < n; i++) for (const [y, high] of [[0.12, 0.3], [0.52, 0.4]]) p.box(-w / 2 + 0.01 + (i + 0.5) * each, h * y, d / 2 + 0.002, each * 0.62, h * high - 0.02, 0.012, shade(c, 0.97), 0.006);
  },
  'wardrobe-sliding'(p, { w, h, d, c, a, n }) {
    p.box(0, 0, 0, w, h, d - 0.06, shade(c, 0.86), 0.006);
    for (const s of sides) p.box(s * (w / 2 - 0.02), 0, 0, 0.04, h, d, c, 0.006);
    for (const y of [0, h - 0.05]) p.box(0, y, 0, w, 0.05, d, c, 0.006);
    const each = (w - 0.06) / n;
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + 0.03 + (i + 0.5) * each, z = d / 2 - (i % 2 ? 0.014 : 0.03);
      p.box(x, 0.05, z, each + 0.02, h - 0.1, 0.018, shade(c, 0.72), 0.004);
      p.box(x, 0.085, z + 0.008, each - 0.04, h - 0.17, 0.008, a, 0.002);
      p.box(x - each * 0.14, h * 0.55, z + 0.0125, each * 0.1, h * 0.3, 0.003, shade(a, 1.4), 0, { roll: -18 });
    }
  },
  'closet-open'(p, { w, h, d, c }) {
    for (const s of sides) p.box(s * (w / 2 - 0.015), 0, 0, 0.03, h, d, c, 0.005);
    p.box(0, 0, -d / 2 + 0.008, w, h, 0.016, shade(c, 0.84), 0.002);
    for (const y of [h * 0.84, h - 0.03, 0.06]) p.box(0, y, 0, w - 0.04, 0.03, d - 0.02, c, 0.005);
    p.tube(0, h * 0.78, 0, w - 0.05, 0.03, 0.03, metal, { lie: 'x' });
    const colors = ['#33607a', '#efe6d2', '#b5533a', '#7c8f6a', '#e0a84e', '#4b5552', '#9db3b0', '#8d6b86'];
    for (let x = -w / 2 + 0.12, i = 0; x < w / 2 - 0.16 - w * 0.12; x += 0.085, i++) {
      const long = h * (0.34 + (i * 5 % 4) * 0.05);
      p.box(x, h * 0.775 - long, 0, 0.055, long, d * 0.72, colors[i * 3 % 8], 0.02, { top: [0.6, 0.72] });
    }
    for (const [x, color] of [[-0.25, '#8b6a4c'], [0.22, '#b9c2c0']] as const) p.box(x * w, 0.09, 0.02, w * 0.3, h * 0.11, d * 0.66, color, 0.01);
    p.box(-w * 0.2, h * 0.84 + 0.03, 0, w * 0.36, h * 0.09, d * 0.6, '#c69c6d', 0.008);
  },
  bookshelf(p, { w, h, d, c, n }) {
    for (const s of sides) p.box(s * (w / 2 - 0.0125), 0, 0, 0.025, h, d, c, 0.004);
    p.box(0, 0, -d / 2 + 0.006, w - 0.02, h, 0.012, shade(c, 0.74), 0);
    const room = (h - 0.05) / n;
    for (let i = 0; i <= n; i++) {
      const y = 0.025 + i * room;
      p.box(0, y, 0, w - 0.03, 0.025, d - 0.01, c, 0.004);
      if (i === n) break;
      const free = room - 0.03;
      if (i % 4 === 2) {
        p.tube(w * 0.28, y + 0.025, 0, min(0.13, d * 0.5), free * 0.6, min(0.13, d * 0.5), '#9db3b0', { top: [0.6, 0.6] });
        books(p, -w / 2 + 0.03, w * 0.08, y + 0.025, 0, free, d, i + 1);
      } else books(p, -w / 2 + 0.03, w / 2 - 0.04, y + 0.025, 0, free, d, i);
    }
  },
  'shelf-rack'(p, { w, h, d, c, n }) {
    // The height includes what stands on the top shelf.
    const posts = h - min(0.3, h * 0.2);
    p.legs(w, posts, d, 0.04, shade(c, 0.72));
    const room = (posts - 0.1) / max(1, n - 1), colors = ['#c69c6d', '#33607a', '#b9c2c0', '#c69c6d', '#b5533a'];
    for (let i = 0; i < n; i++) {
      const y = 0.06 + i * room;
      p.box(0, y, 0, w - 0.02, 0.035, d - 0.02, c, 0.004);
      for (let j = 0, x = -w / 2 + 0.08; j < 4; j++) {
        const wide = w * (0.19 + (i * 3 + j * 5) % 4 * 0.03);
        if (x + wide > w / 2 - 0.05) break;
        if ((i + j) % 4 !== 3) p.box(x + wide / 2, y + 0.035, 0, wide - 0.02, min(room, 0.5, h - posts + 0.1) * (0.5 + (i + j * 2) % 3 * 0.1), d * 0.74, colors[(i * 2 + j) % 5], 0.012);
        x += wide + 0.02;
      }
    }
  },
  'shelf-wall'(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, min(0.035, h * 0.2), d, c, 0.006);
    const y = min(0.035, h * 0.2), free = h - y;
    books(p, -w * 0.4, w * 0.06, y, 0, free, d * 0.9, 1);
    p.tube(w * 0.3, y, 0, min(0.12, d * 0.5), free * 0.4, min(0.12, d * 0.5), '#c9714b', { top: [1.25, 1.25] });
    p.ball(w * 0.3, y + free * 0.36, 0, min(0.18, d * 0.8), free * 0.6, min(0.18, d * 0.8), '#4f8a5b');
  },

  // --- Kitchen and laundry
  'kitchen-base': baseCabinet,
  'kitchen-sink'(p, size) {
    baseCabinet(p, size);
    const { w, h, d } = size, wide = min(0.62, w * 0.7);
    p.box(0, h - 0.008, 0.03, wide, 0.014, d * 0.62, metal, 0.006);
    p.box(0, h - 0.002, 0.03, wide - 0.05, 0.012, d * 0.62 - 0.05, '#5f6d6b', 0.02);
    p.tube(0, h, -d * 0.36, 0.045, 0.03, 0.045, metal);
    p.tube(0, h, -d * 0.36, 0.025, 0.28, 0.025, metal);
    p.tube(0, h + 0.265, -d * 0.24, 0.025, 0.025, d * 0.26, metal, { lie: 'z' });
    p.tube(0, h + 0.215, -d * 0.12, 0.025, 0.07, 0.025, metal);
  },
  'kitchen-wall'(p, { w, h, d, c, n }) {
    p.box(0, 0, 0, w, h, d - 0.02, c, 0.006);
    p.doors(n, 0, 0.015, d / 2 - 0.01, w - 0.01, h - 0.03, shade(c, 1.12), 'bottom');
  },
  fridge(p, size) {
    const { w, h, d, c, n } = size, split = h > 1.2 ? h * (n > 1 ? 0.34 : 0.3) : 0.05;
    appliance(p, { ...size, d: d - 0.05 });
    const z = d / 2 - 0.02, front = shade(c, 1.25);
    if (h > 1.2) {
      p.box(0, 0.06, z, w - 0.006, split - 0.07, 0.05, front, 0.014);
      p.box(0, split - 0.1, z + 0.045, w * 0.6, 0.026, 0.03, '#7f8b89', 0.008);
    }
    for (let i = 0; i < n; i++) {
      const x = (i - (n - 1) / 2) * w / n, side = n > 1 ? (i ? -1 : 1) : 1;
      p.box(x, split, z, w / n - 0.006, h - split - 0.005, 0.05, front, 0.014);
      p.box(x + side * (w / n / 2 - 0.05), split + (h - split) * 0.12, z + 0.045, 0.026, (h - split) * 0.46, 0.03, '#7f8b89', 0.008);
    }
  },
  stove(p, size) {
    const { w, h, d, a } = size, top = h - 0.06;
    appliance(p, { ...size, h: top });
    p.box(0, top, 0, w, 0.02, d, a, 0.004);
    for (const x of sides) for (const z of sides) {
      p.tube(x * w * 0.23, top + 0.018, z * d * 0.22, w * 0.3, 0.008, w * 0.3, '#5f6d6b');
      p.tube(x * w * 0.23, top + 0.024, z * d * 0.22, w * 0.2, 0.012, w * 0.2, black);
    }
    p.box(0, top + 0.01, -d / 2 + 0.03, w, 0.11, 0.05, size.c, 0.01);
    p.box(0, h * 0.2, d / 2, w - 0.03, h * 0.5, 0.03, shade(size.c, 1.25), 0.012);
    p.box(0, h * 0.27, d / 2 + 0.014, w * 0.66, h * 0.28, 0.01, a, 0.008);
    p.box(0, h * 0.635, d / 2 + 0.035, w * 0.78, 0.022, 0.025, '#7f8b89', 0.008);
    p.box(0, h * 0.05, d / 2, w - 0.03, h * 0.13, 0.025, shade(size.c, 1.15), 0.01);
    for (let i = 0; i < 5; i++) p.disc((i - 2) * w * 0.17, h * 0.81, d / 2 + 0.014, 0.045, 0.03, a);
  },
  'range-hood'(p, { w, h, d, c }) {
    const low = min(0.08, h * 0.16), slope = min(0.24, h * 0.34);
    p.box(0, 0, 0, w, low, d, c, 0.006);
    p.box(0, low, 0, w, slope, d, shade(c, 1.15), 0, { top: [0.36, 0.5, -d * 0.24] });
    p.box(0, low + slope - 0.01, -d * 0.24, w * 0.36, h - low - slope + 0.01, d * 0.5, c, 0.004);
    p.box(0, low * 0.3, d / 2, w * 0.26, low * 0.4, 0.008, dark, 0.002);
    for (const s of sides) p.tube(s * w * 0.28, -0.004, d * 0.1, 0.07, 0.008, 0.07, '#fff1cf', { light: true });
  },
  microwave(p, { w, h, d, c }) {
    p.box(0, 0.01, 0, w, h - 0.01, d, c, 0.012);
    for (const s of sides) p.box(s * w * 0.4, 0, 0, 0.03, 0.015, d * 0.8, black, 0);
    p.box(-w * 0.13, h * 0.1, d / 2, w * 0.68, h * 0.8, 0.014, shade(c, 1.2), 0.006);
    p.box(-w * 0.15, h * 0.2, d / 2 + 0.007, w * 0.5, h * 0.6, 0.008, black, 0.006);
    p.box(w * 0.17, h * 0.16, d / 2 + 0.02, 0.018, h * 0.68, 0.02, metal, 0.006);
    p.box(w * 0.36, h * 0.72, d / 2 + 0.002, w * 0.2, h * 0.14, 0.008, led, 0.002);
    for (let i = 0; i < 9; i++) p.box(w * (0.3 + i % 3 * 0.06), h * (0.2 + Math.floor(i / 3) * 0.15), d / 2 + 0.002, w * 0.04, h * 0.08, 0.008, shade(c, 1.5), 0.002);
  },
  dishwasher(p, size) {
    const { w, h, d, c } = size;
    appliance(p, size);
    p.box(0, 0.09, d / 2, w - 0.02, h * 0.74, 0.03, shade(c, 1.2), 0.01);
    p.box(0, h * 0.86, d / 2, w - 0.02, h * 0.12, 0.03, dark, 0.008);
    p.box(w * 0.3, h * 0.9, d / 2 + 0.014, w * 0.14, 0.02, 0.008, led, 0.002);
    p.box(0, h * 0.76, d / 2 + 0.03, w * 0.7, 0.024, 0.026, '#7f8b89', 0.008);
  },
  washer(p, size) {
    const { w, h, d, c } = size, size2 = min(w * 0.7, h * 0.52), y = h * 0.44;
    appliance(p, size);
    p.box(0, h * 0.82, d / 2, w - 0.02, h * 0.15, 0.018, shade(c, 0.9), 0.006);
    p.disc(w * 0.02, h * 0.895, d / 2 + 0.016, h * 0.085, 0.024, metal);
    p.box(w * 0.3, h * 0.865, d / 2 + 0.008, w * 0.24, h * 0.06, 0.01, dark, 0.003);
    p.box(-w * 0.32, h * 0.85, d / 2 + 0.008, w * 0.24, h * 0.09, 0.01, shade(c, 1.3), 0.003);
    p.disc(0, y, d / 2 + 0.008, size2, 0.03, '#8b9a98');
    p.disc(0, y, d / 2 + 0.022, size2 * 0.84, 0.024, '#dfe5e4');
    p.disc(0, y, d / 2 + 0.032, size2 * 0.7, 0.022, '#2f4a52');
    p.ball(-size2 * 0.1, y + size2 * 0.02, d / 2 + 0.04, size2 * 0.34, size2 * 0.2, 0.012, '#5f8590', { roll: 24 });
    p.box(size2 * 0.44, y - 0.05, d / 2 + 0.034, 0.03, 0.1, 0.02, metal, 0.006);
  },
  'water-heater'(p, { w, h, d, c }) {
    const size = min(w, d);
    p.tube(0, 0.05, 0, size, h * 0.84, size, c);
    p.tube(0, 0, 0, size * 0.86, 0.06, size * 0.86, dark);
    p.tube(0, 0.05 + h * 0.84, 0, size, h * 0.035, size, shade(c, 0.88), { top: [0.7, 0.7] });
    for (const y of [0.2, 0.7]) p.tube(0, h * y, 0, size * 1.01, 0.018, size * 1.01, shade(c, 0.78));
    for (const [x, color] of [[-0.2, '#c9714b'], [0.2, '#5d86a3']] as const) p.tube(x * size, h * 0.88, 0, 0.035, h * 0.12, 0.035, color);
    p.box(0, h * 0.28, size * 0.46, size * 0.36, h * 0.13, size * 0.14, dark, 0.012);
    p.disc(0, h * 0.345, size * 0.545, 0.05, 0.02, '#d2513e');
  },

  // --- Bathroom
  toilet(p, { w, h, d, c }) {
    const seat = h * 0.52, tank = d * 0.27, long = d - tank;
    p.box(0, 0, -d * 0.02, w * 0.56, seat * 0.7, d * 0.62, shade(c, 0.95), 0.06);
    p.ball(0, seat * 0.16, tank / 2, w * 0.94, seat * 0.9, long * 0.98, c);
    p.tube(0, seat - 0.02, tank / 2, w * 0.98, 0.045, long, shade(c, 0.9));
    p.tube(0, seat + 0.02, tank / 2, w, 0.025, long * 1.01, c);
    p.box(0, seat * 0.72, -d / 2 + tank / 2, w * 0.96, h - seat * 0.72 - 0.035, tank, c, 0.03);
    p.box(0, h - 0.045, -d / 2 + tank / 2, w, 0.045, tank + 0.02, shade(c, 0.96), 0.015);
    p.tube(0, h - 0.004, -d / 2 + tank / 2, 0.055, 0.012, 0.055, metal);
  },
  bathtub(p, { w, h, d, c }) {
    const rim = 0.07, water = h * 0.72;
    for (const s of sides) p.box(0, 0, s * (d - rim) / 2, w, h, rim, c, 0.025);
    for (const s of sides) p.box(s * (w - rim) / 2, 0, 0, rim, h, d, c, 0.025);
    p.box(0, 0.01, 0, w - 0.05, water, d - 0.05, shade(c, 0.9), 0.01);
    p.box(0, water, 0, w - rim * 1.9, 0.012, d - rim * 1.9, '#a9d0d6', 0.004);
    p.tube(-w * 0.43, h - 0.01, 0, 0.03, 0.16, 0.03, metal);
    p.tube(-w * 0.43 + 0.07, h + 0.13, 0, 0.16, 0.028, 0.028, metal, { lie: 'x' });
    for (const s of sides) p.tube(-w * 0.43, h - 0.01, s * 0.1, 0.045, 0.06, 0.045, metal);
  },
  shower(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, 0.09, d, white, 0.02);
    p.tube(0, 0.088, 0, 0.1, 0.008, 0.1, metal);
    p.box(0, 0.08, -d / 2 + 0.012, w, h - 0.08, 0.024, c, 0.002);
    p.box(w / 2 - 0.01, 0.09, 0, 0.012, h - 0.12, d - 0.04, glass, 0, { glass: true });
    p.box(0, 0.09, d / 2 - 0.01, w - 0.03, h - 0.12, 0.012, glass, 0, { glass: true });
    for (const x of sides) p.box(x * (w / 2 - 0.014), 0.08, d / 2 - 0.014, 0.028, h - 0.08, 0.028, metal, 0.004);
    p.box(0, h - 0.035, d / 2 - 0.014, w, 0.035, 0.028, metal, 0.004);
    p.box(w / 2 - 0.014, h - 0.035, 0, 0.028, 0.035, d, metal, 0.004);
    p.box(w * 0.12, h * 0.44, d / 2 + 0.012, 0.022, 0.26, 0.03, metal, 0.006);
    p.tube(-w * 0.12, h * 0.42, -d / 2 + 0.05, 0.022, h * 0.5, 0.022, metal);
    p.tube(-w * 0.12, h * 0.9, -d / 2 + 0.17, 0.2, 0.025, 0.2, metal);
    p.box(-w * 0.12, h * 0.42, -d / 2 + 0.05, 0.16, 0.04, 0.05, metal, 0.01);
  },
  vanity(p, size) {
    baseCabinet(p, size);
    const { w, h, d, a } = size, wide = min(0.5, w * 0.7);
    p.tube(0, h - 0.02, 0.03, wide, 0.07, d * 0.74, a, { top: [1.06, 1.06] });
    p.tube(0, h + 0.046, 0.03, wide * 0.9, 0.008, d * 0.64, shade(a, 0.84));
    p.tube(0, h, -d * 0.4, 0.03, 0.17, 0.03, metal);
    p.tube(0, h + 0.15, -d * 0.29, 0.026, 0.026, d * 0.24, metal, { lie: 'z' });
  },

  // --- Electronics
  tv(p, { w, h, d, c }) {
    p.box(0, h * 0.25, -d * 0.25, w * 0.4, h * 0.5, d * 0.5, shade(c, 0.8), 0.004);
    screen(p, 0, w, h, d * 0.6, c, d * 0.15);
  },
  'tv-stand'(p, { w, h, d, c }) {
    const foot = min(0.1, h * 0.12);
    for (const s of sides) {
      p.box(s * w * 0.34, 0, 0, 0.04, 0.02, d, c, 0.006);
      p.box(s * w * 0.34, 0, 0, 0.03, foot + 0.03, 0.03, c, 0.004);
    }
    screen(p, foot, w, h - foot, min(0.05, d * 0.3), c);
  },
  monitor(p, { w, h, d, c }) {
    const low = h * 0.28;
    p.box(0, 0, 0, w * 0.4, 0.014, d, metal, 0.005);
    p.box(0, 0.01, -d * 0.2, 0.05, h * 0.5, 0.025, metal, 0.005);
    screen(p, low, w, h - low, min(0.035, d * 0.3), c);
  },
  computer(p, { w, h, d, c }) {
    p.box(0, 0.015, 0, w, h - 0.015, d, c, 0.01);
    for (const z of sides) p.box(0, 0, z * d * 0.36, w * 0.9, 0.02, 0.04, black, 0.002);
    p.box(0, h * 0.05, d / 2, w * 0.86, h * 0.88, 0.012, shade(c, 1.12), 0.006);
    for (let i = 0; i < 6; i++) p.box(0, h * (0.14 + i * 0.07), d / 2 + 0.006, w * 0.6, h * 0.025, 0.008, black, 0);
    p.disc(0, h * 0.85, d / 2 + 0.008, w * 0.16, 0.01, led);
  },
  laptop(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, 0.018, d, c, 0.007);
    p.box(0, 0.017, -d * 0.12, w * 0.86, 0.004, d * 0.46, dark, 0.002);
    p.box(0, 0.017, d * 0.3, w * 0.34, 0.003, d * 0.24, shade(c, 0.86), 0.002);
    const high = h - 0.01;
    p.box(0, 0.012, -d / 2 - high * 0.1, w, high, 0.01, c, 0.004, { tilt: -12 });
    p.box(0, 0.022, -d / 2 - high * 0.1 + 0.007, w * 0.94, high * 0.9, 0.004, '#3f6b78', 0, { tilt: -12 });
  },
  'server-rack'(p, { w, h, d, c, n }) {
    p.legs(w, h, d, 0.04, shade(c, 0.8));
    for (const y of [0, h - 0.04]) p.box(0, y, 0, w, 0.04, d, c, 0.006);
    p.box(0, 0.04, -d * 0.03, w - 0.05, h - 0.08, d * 0.86, black, 0.002);
    const each = (h - 0.12) / n;
    for (let i = 0; i < n; i++) {
      const y = 0.06 + i * each;
      p.box(0, y + each * 0.06, d * 0.41, w - 0.09, each * 0.84, 0.03, i % 3 === 1 ? '#5f6d6b' : shade(c, 1.14), 0.006);
      for (let j = 0; j < 3; j++) p.box(w * 0.2 + j * w * 0.07, y + each * 0.4, d * 0.41 + 0.016, 0.018, min(0.02, each * 0.24), 0.008, j === i % 3 ? '#8fd2ff' : led, 0.002);
      p.box(-w * 0.18, y + each * 0.3, d * 0.41 + 0.014, w * 0.34, each * 0.36, 0.006, black, 0.002);
    }
  },
  router(p, { w, h, d, c }) {
    const low = min(0.045, h * 0.3);
    p.box(0, 0, 0, w, low, d, c, low * 0.35);
    for (const s of [-1, 0, 1]) p.box(s * w * 0.38, low * 0.3, -d * 0.44, 0.016, h - low * 0.3, 0.012, shade(c, 0.5), 0.004, { roll: -s * 7 });
    for (let i = 0; i < 4; i++) p.box(-w * 0.2 + i * w * 0.08, low * 0.45, d / 2, w * 0.03, low * 0.16, 0.005, i ? led : '#8fd2ff', 0);
  },
  speaker(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, h, d, c, 0.015);
    p.box(0, h * 0.02, d / 2, w * 0.92, h * 0.96, 0.012, shade(c, 1.12), 0.008);
    const big = min(w * 0.74, h * 0.48), small = min(w * 0.36, h * 0.2);
    for (const [y, size] of [[h * 0.33, big], [h * 0.76, small]]) {
      p.disc(0, y, d / 2 + 0.01, size, 0.014, '#7f8b89');
      p.disc(0, y, d / 2 + 0.016, size * 0.86, 0.012, black);
      p.ball(0, y - size * 0.16, d / 2 + 0.018, size * 0.32, size * 0.32, 0.03, '#5f6d6b');
    }
  },
  printer(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, h * 0.72, d, c, 0.02);
    p.box(0, h * 0.68, -d * 0.03, w * 0.96, h * 0.12, d * 0.9, shade(c, 0.8), 0.012);
    p.box(0, h * 0.24, d / 2 - 0.01, w * 0.7, h * 0.2, 0.03, dark, 0.005);
    p.box(0, h * 0.24, d / 2 + 0.05, w * 0.56, 0.01, 0.14, white, 0);
    p.box(0, h * 0.7, -d * 0.42, w * 0.56, h * 0.34, 0.012, white, 0, { tilt: -14 });
    p.box(w * 0.3, h * 0.52, d / 2, w * 0.24, h * 0.12, 0.012, '#2f4a52', 0.003);
  },
  camera(p, { w, h, d, c }) {
    p.disc(0, h * 0.35, -d / 2 + 0.01, min(w, h) * 0.6, 0.02, metal);
    p.tube(0, h * 0.3, -d * 0.33, 0.024, 0.024, d * 0.3, metal, { lie: 'z', tilt: -16 });
    p.box(0, h * 0.25, d * 0.08, w * 0.76, h * 0.62, d * 0.74, c, min(w, h) * 0.2, { tilt: 8 });
    p.box(0, h * 0.84, d * 0.1, w * 0.86, h * 0.1, d * 0.8, shade(c, 0.9), 0.005, { tilt: 8 });
    p.disc(0, h * 0.51, d * 0.45, min(w, h) * 0.56, 0.02, black, { tilt: 8 });
    p.disc(0, h * 0.505, d * 0.49, min(w, h) * 0.28, 0.012, '#8fd2ff', { tilt: 8 });
  },
  'robot-vacuum'(p, { w, h, d, c }) {
    p.tube(0, h * 0.1, 0, w, h * 0.7, d, c);
    p.tube(0, h * 0.78, 0, w * 0.94, h * 0.07, d * 0.94, shade(c, 1.2));
    p.tube(0, h * 0.84, -d * 0.12, w * 0.3, h * 0.16, d * 0.3, black);
    p.tube(0, h * 0.84, d * 0.22, w * 0.09, h * 0.04, d * 0.09, led);
  },

  // --- Doors and windows. Both sides look the same.
  'door-panel'(p, { w, h, d, c }) { panelDoor(p, 0, w, h, d, c, 1); },
  'door-double'(p, { w, h, d, c }) {
    for (const s of sides) panelDoor(p, s * w / 4, w / 2 - 0.006, h, d, c, -s);
  },
  'door-glass'(p, { w, h, d, c, n }) {
    frame(p, w, h, d, 0.05, shade(c, 0.9));
    const each = (w - 0.08) / n;
    // The pane with the handle slides in front of the next one, or beside the frame.
    const opens: DoorMove = { slide: each * 0.92 };
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + 0.04 + (i + 0.5) * each, z = (i % 2 ? 1 : -1) * d * 0.16;
      const look = i ? {} : { opens };
      p.box(x, 0.06, z, each - 0.06, h - 0.12, d * 0.1, glass, 0, { glass: true, ...look });
      for (const s of sides) p.box(x + s * (each / 2 - 0.015), 0.04, z, 0.05, h - 0.08, d * 0.26, c, 0.005, look);
      for (const y of [0.04, h - 0.1]) p.box(x, y, z, each, 0.06, d * 0.26, c, 0.005, look);
    }
    p.box(-w / 2 + 0.04 + each * 0.93, h * 0.44, 0, 0.022, 0.24, d * 0.9, dark, 0.006, { opens });
  },
  'door-opening'(p, { w, h, d, c }) { frame(p, w, h, d, min(0.08, w * 0.1), c, false); },
  window: pane,
  'window-blinds'(p, size) {
    const { w, h, d, a } = size;
    pane(p, { ...size, n: 1 });
    p.box(0, h - 0.06, d * 0.3, w - 0.08, 0.06, d * 0.4, a, 0.008);
    const slats = max(4, round((h - 0.16) / 0.075));
    for (let i = 0; i < slats; i++) p.box(0, 0.08 + i * (h - 0.16) / slats, d * 0.32, w - 0.12, 0.012, 0.05, a, 0, { tilt: 34 });
    for (const s of sides) p.box(s * w * 0.3, 0.08, d * 0.34, 0.008, h - 0.12, 0.008, shade(a, 0.7), 0);
  },
  'window-curtains'(p, size) {
    const { w, h, d, a } = size, glassWide = w * 0.78, low = h * 0.12;
    const own = new Pen();
    pane(own, { ...size, w: glassWide, h: h * 0.78, d: d * 0.5, n: 2 });
    for (const part of own.parts) p.parts.push({ ...part, y: part.y + low, z: part.z - d * 0.2 });
    p.tube(0, h - 0.035, d * 0.25, w, 0.025, 0.025, '#7b5a40', { lie: 'x' });
    for (const s of sides) {
      p.ball(s * w / 2, h - 0.045, d * 0.25, 0.045, 0.045, 0.045, '#7b5a40');
      const folds = max(3, round(w * 0.24 / 0.07)), each = w * 0.24 / folds;
      for (let i = 0; i < folds; i++) p.tube(s * (w / 2 - 0.02 - (i + 0.5) * each), 0, d * 0.25, each * 1.25, h - 0.03, min(0.07, d * 0.4), i % 2 ? shade(a, 0.9) : a);
    }
  },
  'garage-door'(p, { w, h, d, c, n }) {
    const each = h / n, across = max(2, round(w / 0.65));
    p.box(0, 0, 0, w - 0.01, h, d * 0.4, shade(c, 0.66), 0);
    for (let i = 0; i < n; i++) {
      p.box(0, i * each + 0.006, 0, w, each - 0.012, d * 0.62, c, 0.01);
      for (let j = 0; j < across; j++) {
        const x = -w / 2 + (j + 0.5) * w / across, wide = w / across - 0.1;
        // Windows in the upper row, pressed panels below.
        const look = i === n - 1 ? '#3c555a' : shade(c, 0.9);
        p.box(x, i * each + each * 0.2, 0, wide, each * 0.6, d * 0.72, shade(c, 0.8), 0.006);
        p.box(x, i * each + each * 0.2 + 0.015, 0, wide - 0.03, each * 0.6 - 0.03, d * 0.82, look, 0.008);
      }
    }
    for (const s of sides) p.box(0, each * 0.07, s * d * 0.4, 0.22, 0.025, 0.03, dark, 0.006);
  },

  // --- Decoration and other things
  plant(p, { w, h, d, c, a }) {
    const top = pot(p, min(w, d), h, a), free = h - top;
    p.tube(0, top, 0, 0.035, free * 0.4, 0.035, '#6d4e36');
    for (const [x, y, z, r] of [[0, 0.2, 0, 0.82], [0.2, 0.1, 0.12, 0.5], [-0.2, 0.16, -0.1, 0.54], [0.03, 0.55, 0.03, 0.56], [-0.13, 0.36, 0.17, 0.46]]) {
      p.ball(x * w, top + y * free, z * d, r * w, min(r * 0.78, 1 - y) * free, r * d, x ? shade(c, 1.12) : c);
    }
  },
  'plant-leaves'(p, { w, h, d, c, a }) {
    const top = pot(p, min(w, d) * 0.9, h, a), free = h - top;
    for (let i = 0; i < 13; i++) {
      const turn = i * 137.5, angle = turn * PI / 180, lean = 8 + (i * 7 % 5) * 7, long = free * (1 - lean / 130) * (0.82 + (i % 3) * 0.08);
      const reach = sin(lean * PI / 180) * long / 2;
      const x = sin(angle) * min(reach, w * 0.3), z = cos(angle) * min(reach, d * 0.3);
      p.ball(x, top - free * 0.03, z, w * 0.15, long, 0.018, i % 2 ? c : shade(c, 1.16), { tilt: lean, turn });
    }
  },
  picture(p, { w, h, d, c, a }) {
    const edge = min(w, h) * 0.06;
    p.box(0, 0, 0, w, h, d, c, 0.005);
    p.box(0, edge, d * 0.4, w - edge * 2, h - edge * 2, d * 0.4, white, 0);
    const inner = [w - edge * 5, h - edge * 5], y = edge * 2.5;
    p.box(0, y, d * 0.5, inner[0], inner[1], d * 0.3, shade(a, 1.3), 0);
    p.box(0, y, d * 0.56, inner[0], inner[1] * 0.36, d * 0.26, a, 0);
    p.disc(inner[0] * 0.2, y + inner[1] * 0.66, d * 0.58, min(...inner) * 0.24, d * 0.2, '#f0c36b');
  },
  mirror(p, { w, h, d, c }) {
    const edge = min(w, h) * 0.07;
    p.box(0, 0, 0, w, h, d, c, 0.008);
    p.box(0, edge, d * 0.4, w - edge * 2, h - edge * 2, d * 0.3, '#c3d9dd', 0.002);
    for (const [x, wide] of [[-0.12, 0.09], [0.04, 0.035]]) p.box(x * w, h * 0.3, d * 0.55, w * wide, h * 0.46, 0.003, '#e9f3f4', 0, { roll: -24 });
  },
  rug(p, { w, h, d, c, a }) {
    const high = min(h, 0.03);
    p.box(0, 0.001, 0, w, high * 0.8, d, a, 0.004);
    p.box(0, high * 0.3, 0, w - 0.16, high * 0.7, d - 0.16, c, 0.003);
    p.box(0, high * 0.45, 0, w - 0.36, high * 0.6, d - 0.36, a, 0.002);
    p.box(0, high * 0.55, 0, w - 0.4, high * 0.6, d - 0.4, c, 0.002);
  },
  'trash-bin'(p, { w, h, d, c }) {
    p.box(0, 0, 0, w * 0.82, h * 0.86, d * 0.82, c, 0, { top: [1.18, 1.18] });
    p.box(0, h * 0.84, 0, w, h * 0.1, d, shade(c, 0.78), 0.015);
    p.box(0, h * 0.93, 0, w * 0.86, h * 0.07, d * 0.86, shade(c, 0.88), 0.015);
    p.box(0, 0.01, d * 0.42, w * 0.3, 0.025, 0.06, dark, 0.006);
  },
  box(p, { w, h, d, c }) {
    p.box(0, 0, 0, w, h, d, c, 0.004);
    p.box(0, h - 0.002, 0, min(0.07, w * 0.18), 0.005, d * 1.003, shade(c, 1.45), 0);
    for (const s of sides) p.box(0, h * 0.7, s * d / 2, min(0.07, w * 0.18), h * 0.3, 0.006, shade(c, 1.45), 0);
    p.box(0, h - 0.001, 0, 0.006, 0.006, d, shade(c, 0.6), 0);
    for (const s of sides) p.box(s * w / 2, h * 0.58, 0, 0.006, h * 0.12, d * 0.24, shade(c, 0.5), 0);
  },
  'laundry-basket'(p, { w, h, d, c, a }) {
    p.box(0, 0, 0, w * 0.84, h * 0.84, d * 0.84, c, 0, { top: [1.12, 1.12] });
    for (let i = 1; i < 5; i++) p.box(0, h * i * 0.15, 0, w * (0.86 + i * 0.018), 0.014, d * (0.86 + i * 0.018), shade(c, 0.78), 0);
    p.box(0, h * 0.8, 0, w, h * 0.06, d, shade(c, 0.88), 0.012);
    p.ball(-w * 0.14, h * 0.7, 0, w * 0.6, h * 0.28, d * 0.8, a);
    p.ball(w * 0.18, h * 0.7, d * 0.06, w * 0.5, h * 0.24, d * 0.7, white);
  },
  stairs(p, { w, h, d, c, n }) {
    const rise = h / n, run = d / n;
    for (let i = 0; i < n; i++) {
      const z = d / 2 - (i + 0.5) * run;
      p.box(0, 0, z, w * 0.97, (i + 1) * rise - 0.03, run, shade(c, 1.45), 0);
      p.box(0, (i + 1) * rise - 0.035, z + 0.012, w, 0.035, run + 0.024, c, 0.006);
    }
  },
  piano(p, { w, h, d, c }) {
    const keys = h * 0.6, shelf = d * 0.42, back = d - shelf;
    p.box(0, 0, -d / 2 + back / 2, w, h - 0.03, back, c, 0.01);
    p.box(0, h - 0.035, -d / 2 + back / 2, w + 0.03, 0.035, back + 0.03, shade(c, 1.12), 0.008);
    p.box(0, keys - 0.09, d / 2 - shelf / 2, w, 0.09, shelf, c, 0.008);
    p.box(0, keys - 0.002, d / 2 - shelf * 0.36, w - 0.12, 0.018, shelf * 0.6, white, 0.002);
    const count = 30;
    for (let i = 0; i < count; i++) if (![2, 6].includes(i % 7)) p.box(-w / 2 + 0.06 + (i + 1) * (w - 0.12) / count, keys + 0.014, d / 2 - shelf * 0.46, 0.018, 0.014, shelf * 0.38, black, 0.002);
    for (const s of sides) {
      p.box(s * (w / 2 - 0.03), 0, d / 2 - 0.07, 0.06, keys - 0.08, 0.06, c, 0.008);
      p.box(s * (w / 2 - 0.03), keys - 0.01, d / 2 - shelf / 2, 0.06, 0.05, shelf, c, 0.008);
    }
    p.box(0, h * 0.72, -d / 2 + back, w * 0.44, h * 0.18, 0.015, '#f4efe4', 0, { tilt: -10 });
    for (const x of [-0.05, 0.05]) p.box(x, 0.03, d / 2 - shelf + 0.05, 0.03, 0.015, 0.1, brass, 0.004);
  },
};

interface CatalogEntry {
  id: string; kind: string; size: number[]; color: string; accent?: string; mount?: string; back?: boolean; count?: number[];
  /** A larger object has more doors or shelves, unless it says how many. */
  along?: string;
}

/** Every drawing, in the order in which the editor lists them. The first of a kind is its usual look. */
export const houseCatalog: readonly HouseDrawing[] = (catalog as CatalogEntry[]).map(({ id, kind, size: [width, height, depth], color, accent, mount, back, count, along }) => ({
  id, kind: kind as HouseKind, nameKey: `house3d.drawing_${id}`, width, height, depth,
  mount: mount as HouseDrawing['mount'], back, count: count as HouseDrawing['count'],
  parts: (item) => {
    const pen = new Pen(), [usual, least, most] = count ?? [1, 1, 1];
    const w = item.width || width, h = item.height || height;
    const larger = along === 'width' ? w / width : along === 'height' ? h / height : 1;
    draw[id](pen, {
      w, h, d: item.depth || depth,
      c: item.color || color, a: item.accent || accent || shade(item.color || color, 0.75),
      n: min(most, max(least, round(item.count || usual * larger))),
    });
    return pen.parts;
  },
}));

const byId = new Map(houseCatalog.map((drawing) => [drawing.id, drawing]));
export const houseDrawing = (id?: string): HouseDrawing | undefined => byId.get(id ?? '');
export const drawingsFor = (kind: HouseKind): HouseDrawing[] => houseCatalog.filter((drawing) => drawing.kind === kind);

/** What an object looks like without a drawing or parts of its own. Nothing is usual for "other". */
export const usualDrawing = (kind: HouseKind): HouseDrawing | undefined => kind === 'other' ? undefined : houseCatalog.find((drawing) => drawing.kind === kind);

/**
 * Quarter turns that bring the front of something on a wall into the room. A scan tells on which wall it
 * hangs, but often not its rotation: then the size along the wall is its depth, or it faces the wall.
 */
export function wallTurn(item: { x: number; z: number; rotation: number }, width: number, depth: number): 0 | 1 | 2 | 3 {
  const sideways = depth > width ? 1 : 0;
  const angle = item.rotation * PI / 180 + sideways * PI / 2;
  const away = item.x * sin(angle) + item.z * cos(angle) > 0.01;
  return (sideways + (away ? 2 : 0)) as 0 | 1 | 2 | 3;
}
