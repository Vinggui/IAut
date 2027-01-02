// Makes house.glb, the made-up house used until a real scan replaces it. Run: npm run house
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

// The exporter was written for browsers and reads its result through a FileReader.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) { blob.arrayBuffer().then((result) => { this.result = result; this.onloadend(); }); }
};

const house = JSON.parse(readFileSync(new URL('house.json', import.meta.url)));
const H = 2.3, T = 0.12;
/** One mesh per color keeps the file small and quick to draw. */
const still = new Map();
/** Parts that the front page moves: each gets its own node, placed at the point it turns around. */
const moving = new Map();
let byColor = still, toPivot = null;
function movable(name, pivot, drawIt) {
  const colors = new Map();
  moving.set(name, { pivot, colors });
  [byColor, toPivot] = [colors, pivot.clone().invert()];
  drawIt();
  [byColor, toPivot] = [still, null];
}

function put(geometry, color, matrix) {
  const clean = geometry.index ? geometry.toNonIndexed() : geometry;
  for (const name of Object.keys(clean.attributes)) if (!['position', 'normal'].includes(name)) clean.deleteAttribute(name);
  clean.applyMatrix4(matrix);
  // The app puts the lowest point of a scan on the floor, so nothing may reach below it.
  const points = clean.attributes.position;
  for (let i = 0; i < points.count; i++) points.setY(i, Math.max(0, points.getY(i)));
  if (toPivot) clean.applyMatrix4(toPivot);
  if (!byColor.has(color)) byColor.set(color, []);
  byColor.get(color).push(clean);
}
const at = (x, y, z, turn = 0) => new THREE.Matrix4().makeRotationY(turn * Math.PI / 180).setPosition(x, y, z);
const rounded = (w, h, d, r = 0.04) => new RoundedBoxGeometry(w, h, d, 1, Math.min(r, w / 2.01, h / 2.01, d / 2.01));

/** Draws in the object's own space: y is up from its underside, -z is its back. */
function tools(room, item) {
  const base = at(room.x + item.x, item.elevation ?? 0, room.z + item.z, item.rotation);
  const place = (x, y, z, turn) => base.clone().multiply(at(x, y, z, turn));
  return {
    movable: (name, x, y, z, drawIt) => movable(name, place(x, y, z), drawIt),
    box: (x, y, z, w, h, d, color, r) => put(rounded(w, h, d, r), color, place(x, y + h / 2, z)),
    tube: (x, y, z, top, bottom, h, color, sides = 20) => put(new THREE.CylinderGeometry(top, bottom, h, sides), color, place(x, y + h / 2, z)),
    frustum(x, y, z, [w, d], [topW, topD], h, color) {
      const geometry = new THREE.BoxGeometry(w, h, d), corners = geometry.attributes.position;
      for (let i = 0; i < corners.count; i++) if (corners.getY(i) > 0) { corners.setX(i, Math.sign(corners.getX(i)) * topW / 2); corners.setZ(i, Math.sign(corners.getZ(i)) * topD / 2); }
      const flat = geometry.toNonIndexed();
      flat.computeVertexNormals();
      put(flat, color, place(x, y + h / 2, z));
    },
    wheel(x, y, z, r, w) {
      put(new THREE.CylinderGeometry(r, r, w, 20).rotateZ(Math.PI / 2), '#1e2424', place(x, y, z));
      put(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w + 0.02, 12).rotateZ(Math.PI / 2), '#b9c2c0', place(x, y, z));
    },
    ball: (x, y, z, r, color, squash = 1) => put(new THREE.IcosahedronGeometry(r, 2).scale(1, squash, 1), color, place(x, y, z)),
  };
}
const darker = (color, by = 0.75) => '#' + new THREE.Color(color).multiplyScalar(by).getHexString();

const draw = {
  sofa({ box }, { width: w, height: h, depth: d, color: c }) {
    box(0, 0.08, 0, w, 0.3, d, c, 0.08);
    box(0, 0.3, -d / 2 + 0.12, w, h - 0.3, 0.24, c, 0.1);
    for (const s of [-1, 1]) box(s * (w / 2 - 0.1), 0.2, 0, 0.2, 0.38, d, c, 0.09);
    for (const s of [-1, 1]) box(s * w * 0.21, 0.36, 0.1, w * 0.4, 0.15, d * 0.68, darker(c, 1.15), 0.06);
    box(-w * 0.28, 0.5, -0.12, 0.4, 0.34, 0.14, '#e0a84e', 0.07);
    box(w * 0.28, 0.5, -0.12, 0.4, 0.34, 0.14, '#efe6d2', 0.07);
  },
  table({ box }, { width: w = 1.2, height: h = 0.7, depth: d = 0.7, color: c }) {
    box(0, h - 0.05, 0, w, 0.05, d, c, 0.02);
    for (const x of [-1, 1]) for (const z of [-1, 1]) box(x * (w / 2 - 0.07), 0, z * (d / 2 - 0.07), 0.05, h - 0.05, 0.05, darker(c), 0.01);
  },
  chair({ box }, { color: c }) {
    box(0, 0.42, 0, 0.44, 0.06, 0.44, c, 0.03);
    box(0, 0.5, -0.2, 0.42, 0.4, 0.04, c, 0.02);
    for (const x of [-1, 1]) for (const z of [-1, 1]) box(x * 0.18, 0, z * 0.18, 0.035, 0.42, 0.035, '#4a3a2c', 0.01);
  },
  lamp({ tube }, { width: w, height: h, color: c }) {
    tube(0, 0, 0, w * 0.35, w * 0.4, 0.03, '#39433f');
    tube(0, 0.03, 0, 0.014, 0.014, h * 0.7, '#39433f', 8);
    tube(0, h * 0.7, 0, w * 0.32, w * 0.5, h * 0.3, c);
  },
  bulb({ tube, ball }, { width: w, height: h, color: c, elevation: e }) {
    tube(0, 0, 0, w * 0.18, w * 0.5, h * 0.7, '#2f4a47');
    ball(0, 0.02, 0, w * 0.26, c);
    tube(0, h * 0.7, 0, 0.008, 0.008, Math.max(0.02, H - e - h * 0.7), '#39433f', 6);
  },
  bookshelf({ box }, { width: w, height: h, depth: d, color: c }) {
    for (const s of [-1, 1]) box(s * (w / 2 - 0.02), 0, 0, 0.04, h, d, c, 0.005);
    const shelves = Math.round(h / 0.4), colors = ['#b5533a', '#3d6f68', '#e0a84e', '#efe6d2', '#33607a', '#7c8f6a'];
    for (let i = 0; i <= shelves; i++) {
      const y = i * (h - 0.03) / shelves;
      box(0, y, 0, w, 0.03, d, c, 0.005);
      if (i === shelves) break;
      for (let x = -w / 2 + 0.07, n = i * 5; x < w / 2 - 0.12 - (i % 3) * 0.14; n++) {
        const thick = 0.035 + (n * 7 % 4) * 0.009;
        box(x + thick / 2, y + 0.03, 0.02, thick, 0.2 + (n * 5 % 5) * 0.022, d * 0.7, colors[(n * 11 + i) % 6], 0.003);
        x += thick + 0.004;
      }
    }
  },
  plant({ tube, ball }, { height: h, width: w, color: c }) {
    tube(0, 0, 0, w * 0.34, w * 0.25, 0.3, '#c9714b');
    tube(0, 0.3, 0, 0.02, 0.025, h * 0.3, '#6d4e36', 6);
    for (const [x, y, z, r] of [[0, 0.72, 0, 0.5], [0.16, 0.56, 0.08, 0.36], [-0.14, 0.6, -0.1, 0.38], [0.02, 0.92, 0.04, 0.34]]) ball(x, y * h, z, r * w, x ? darker(c, 1.15) : c, 0.85);
  },
  switch({ box }, { width: w = 0.16, height: h = 0.2, color: c }) {
    box(0, 0, 0, w, h, 0.04, c, 0.03);
    box(0, h * 0.25, 0.018, w * 0.55, h * 0.5, 0.02, '#2f4a47', 0.02);
  },
  door({ box, ball, movable }, { id, width: w, height: h, color: c }) {
    movable(id, -w / 2, 0, 0, () => {
      box(0, 0, 0, w, h, 0.07, c, 0.01);
      for (const y of [0.25, 1.15]) box(0, y, 0.02, w * 0.68, 0.68, 0.05, darker(c, 0.85), 0.01);
      ball(w * 0.38, 1.02, 0.08, 0.045, '#e0c27a');
    });
  },
  bed({ box }, { width: w, height: h, depth: d, color: c }) {
    box(0, 0, 0, w, 0.24, d, '#7b5a40', 0.03);
    box(0, 0, -d / 2 - 0.02, w + 0.06, 0.95, 0.07, '#7b5a40', 0.03);
    box(0, 0.22, 0, w * 0.96, h - 0.27, d * 0.97, '#f2ede2', 0.07);
    box(0, 0.25, d * 0.15, w, h - 0.24, d * 0.7, c, 0.07);
    for (const s of [-1, 1]) box(s * w * 0.23, h - 0.07, -d * 0.35, w * 0.4, 0.14, 0.38, '#fbf8f0', 0.07);
  },
  fan({ box, tube, movable }, { id, width: w, color: c }) {
    tube(0, 0, 0, 0.1, 0.13, 0.12, '#39433f');
    tube(0, 0.12, 0, 0.015, 0.015, 0.1, '#39433f', 8);
    movable(id, 0, 0, 0, () => {
      box(0, 0.05, 0, w, 0.02, 0.14, c, 0.01);
      box(0, 0.05, 0, 0.14, 0.02, w, c, 0.01);
    });
  },
  ac({ box }, { width: w, height: h, depth: d, color: c }) {
    box(0, 0, 0, w, h, d, c, 0.05);
    box(0, 0.03, d / 2 - 0.01, w * 0.88, 0.05, 0.04, '#39433f', 0.01);
    box(w * 0.36, h * 0.6, d / 2, 0.05, 0.02, 0.01, '#7ff0c4', 0.002);
  },
  outlet({ box, tube }, { width: w, height: h, depth: d, color: c }) {
    box(0, 0, 0, w, 0.05, d, '#242d2d', 0.02);
    box(0, 0, -d * 0.3, w, h, d * 0.38, c, 0.03);
    box(0, h - 0.11, 0, w, 0.11, d, c, 0.03);
    tube(0, 0.05, d * 0.1, 0.075, 0.07, 0.14, '#9fb6b3');
  },
  'garage-door'({ box, movable }, { id, width: w, height: h, color: c }) {
    for (let i = 0; i < 5; i++) movable(`${id}-${i}`, 0, i * h / 5, 0, () => box(0, i * h / 5, 0, w, h / 5 - 0.02, 0.06, c, 0.02));
  },
  cabinet({ box, tube, movable }, { id, width: w, height: h, depth: d, color: c }) {
    if (id === 'fridge') {
      const inside = '#f7fafa', front = d / 2 - 0.06;
      for (const s of [-1, 1]) box(s * (w / 2 - 0.025), 0, -0.03, 0.05, h, d - 0.06, c, 0.01);
      for (const y of [0, h - 0.05]) box(0, y, -0.03, w, 0.05, d - 0.06, c, 0.01);
      box(0, 0, -d / 2 + 0.03, w - 0.02, h - 0.02, 0.05, inside, 0.005);
      for (let i = 0; i < 4; i++) {
        const y = 0.3 + i * 0.38;
        box(0, y, -0.03, w - 0.1, 0.02, d - 0.14, inside, 0.005);
        ['#b5533a', '#7c8f6a', '#e0a84e'].forEach((food, n) => box(-0.2 + n * 0.2, y + 0.02, 0.06, 0.12, 0.13 + ((n + i) % 3) * 0.05, 0.14, food, 0.03));
      }
      // Turns around its outer corner, so that it does not reach into the wall next to it.
      movable(id, -w / 2, 0, d / 2, () => {
        box(0, 0.01, front + 0.03, w, h - 0.02, 0.06, c, 0.015);
        box(w * 0.4, h * 0.42, d / 2 + 0.02, 0.025, 0.5, 0.03, '#8b9a98', 0.008);
      });
      return;
    }
    const doors = Math.max(1, Math.round(w / 0.6));
    box(0, 0, 0, w, h, d, c, 0.015);
    for (let i = 0; i < doors; i++) {
      const x = -w / 2 + (i + 0.5) * w / doors;
      box(x, 0.06, d / 2, w / doors - 0.03, h - 0.12, 0.02, darker(c, 1.12), 0.01);
      box(x + (w / doors) * 0.34, h * 0.5, d / 2 + 0.015, 0.02, Math.min(0.2, h * 0.2), 0.02, '#e0c27a', 0.005);
    }
    if (id === 'counter') {
      box(0, h, 0.02, w + 0.02, 0.04, d + 0.06, '#e9e4d8', 0.01);
      box(-0.5, h + 0.02, 0.02, 0.6, 0.025, 0.4, '#8b9a98', 0.01);
      tube(-0.5, h + 0.04, -0.2, 0.015, 0.015, 0.26, '#8b9a98', 8);
      box(0.25, h + 0.04, 0, 0.58, 0.01, 0.46, '#1e2424', 0.004);
    }
  },
  other({ box, frustum, wheel }, { width: w, height: h, depth: d, color: c, parts, id }) {
    if (id === 'car') {
      // Four-sided cones cut at the top give the cabin its sloping windows.
      const cabin = (y, low, top, tall, paint) => frustum(0, y, -0.15, low, top, tall, paint);
      box(0, 0.24, 0, 1.7, 0.46, 3.3, c, 0.16);
      cabin(0.69, [1.56, 2.0], [1.22, 1.1], 0.44, '#1c2e31');
      box(0, 1.1, -0.15, 1.24, 0.06, 1.14, c, 0.02);
      for (const s of [-1, 1]) {
        for (const z of [-1.02, 1.02]) wheel(s * 0.76, 0.29, z, 0.29, 0.2);
        box(s * 0.56, 0.45, 1.62, 0.34, 0.12, 0.06, '#fff1c9', 0.02);
        box(s * 0.56, 0.45, -1.62, 0.34, 0.12, 0.06, '#8d2f2a', 0.02);
      }
      return;
    }
    if (id === 'tv') {
      box(0, 0.05, 0, w, h - 0.05, 0.05, c, 0.015);
      box(0, 0, 0, 0.5, 0.06, d, c, 0.01);
      return;
    }
    for (const p of parts ?? []) box(p.x, p.y, p.z, p.width, p.height, p.depth, p.color, 0.02);
    if (parts) return;
    box(0, 0, 0, w, h, d, c, 0.03);
    for (let i = 0; i < 3; i++) box(0, 0.1 + i * 0.16, d / 2, w * 0.84, 0.1, 0.02, '#33474a', 0.01);
    for (let i = 0; i < 3; i++) box(w * 0.32, 0.14 + i * 0.16, d / 2 + 0.012, 0.03, 0.02, 0.01, '#7ff0c4', 0.002);
  },
};

/** A wall along one axis, with openings given as [from, to, sill, top]. */
function wall(axis, fixed, from, to, color, openings = []) {
  const piece = (a, b, low, high) => {
    if (b - a < 0.01 || high - low < 0.01) return;
    const size = axis === 'x' ? [b - a, high - low, T] : [T, high - low, b - a];
    put(new THREE.BoxGeometry(...size), color, axis === 'x' ? at((a + b) / 2, (low + high) / 2, fixed) : at(fixed, (low + high) / 2, (a + b) / 2));
  };
  let start = from;
  for (const [a, b, sill, top] of openings) {
    piece(start, a, 0, H);
    piece(a, b, 0, sill);
    piece(a, b, top, H);
    if (sill > 0) { // a window: frame and glass
      const size = axis === 'x' ? [b - a, 0.05, T + 0.08] : [T + 0.08, 0.05, b - a];
      for (const y of [sill, top]) put(new THREE.BoxGeometry(...size), '#fbf8f0', axis === 'x' ? at((a + b) / 2, y, fixed) : at(fixed, y, (a + b) / 2));
      const glass = axis === 'x' ? [b - a, top - sill, 0.02] : [0.02, top - sill, b - a];
      put(new THREE.BoxGeometry(...glass), '#8fb9bd', axis === 'x' ? at((a + b) / 2, (sill + top) / 2, fixed) : at(fixed, (sill + top) / 2, (a + b) / 2));
    }
    start = b;
  }
  piece(start, to, 0, H);
}

// The garden is drawn below, in more detail than its illustration.
for (const room of house.rooms.filter(({ id }) => id !== 'garden')) {
  put(new THREE.BoxGeometry(room.width, 0.01, room.depth), room.floorColor, at(room.x, 0.005, room.z));
  for (const item of room.objects) if (item.drawing !== 'door-opening') draw[item.kind](tools(room, item), item);
}
// Ground plate, back and side walls, and low inner walls, so that every room is open to the viewer.
put(new THREE.BoxGeometry(12.1, 0.004, 9.1), '#d6d0c0', at(0, 0.002, 0));
wall('x', -4.31, -5.81, 5.81, '#efe8d9', [[-4.6, -1.9, 1.5, 2.1], [2.2, 4.4, 1.25, 2.05]]);
wall('z', -5.81, -4.25, 4.25, '#e9e2d2', [[-2.82, -1.78, 0, 2.08], [1.6, 3.2, 0.9, 2.0]]);
const low = (axis, fixed, from, to, openings) => wall(axis, fixed, from, to, '#f3eee2', openings);
/** The doorways of house.json between the rooms, on walls along X or along Z. */
const doorways = (axis) => house.rooms.flatMap((room) => room.objects.filter((item) => item.drawing === 'door-opening' && (item.rotation % 180 ? 'z' : 'x') === axis)
  .map((item) => [room[axis] + item[axis] - item.width / 2, room[axis] + item[axis] + item.width / 2, 0, item.height])).sort((a, b) => a[0] - b[0]);
low('z', 0.75, -4.25, 0.25, doorways('z'));
low('x', 0.25, -5.75, 5.75, doorways('x'));
low('z', -1.55, 0.25, 4.25);
low('z', 1.45, 0.25, 4.25);
// Rugs and pictures.
put(rounded(2.9, 0.02, 1.9, 0.01), '#d9c9a8', at(-3.1, 0.012, -2.2));
put(rounded(2.3, 0.02, 1.3, 0.01), '#c7d3d1', at(-3.85, 0.012, 2.9));
for (const [x, c] of [[-5.0, '#e0a84e'], [-4.72, '#3d6f68']]) put(rounded(0.22, 0.3, 0.03, 0.005), c, at(x - 0.3, 1.5, -4.23));
// Garden strip with bushes and a bed of vegetables.
put(new THREE.BoxGeometry(3.1, 0.004, 9.1), '#7d9a63', at(7.75, 0.002, 0));
for (let i = 0; i < 5; i++) put(new THREE.IcosahedronGeometry(0.34 + (i % 2) * 0.1, 2).scale(1, 0.85, 1), i % 2 ? '#4f8a5b' : '#3f7550', at(8.85, 0.16, -3.9 + i * 0.85));
put(rounded(1.7, 0.18, 2.6, 0.03), '#6d4e36', at(7.6, 0.0, 2.4));
for (let r = 0; r < 3; r++) for (let i = 0; i < 6; i++) put(new THREE.IcosahedronGeometry(0.12, 1), r === 1 ? '#c9714b' : '#6fa05f', at(7.1 + r * 0.5, 0.16, 1.4 + i * 0.4));

// Two sprinklers, and a security camera on a pole at the front of the house.
for (const { x, z } of house.sprinklers) {
  put(new THREE.CylinderGeometry(0.05, 0.07, 0.16, 12), '#39433f', at(x, 0.0, z));
  put(new THREE.CylinderGeometry(0.03, 0.03, 0.1, 12), '#b9c2c0', at(x, 0.12, z));
}
{
  const aim = at(5.72, 2.5, 4.2, -35).multiply(new THREE.Matrix4().makeRotationX(0.16)).scale(new THREE.Vector3(1.7, 1.7, 1.7));
  const part = (geometry, color, x, y, z) => put(geometry, color, aim.clone().multiply(at(x, y, z)));
  put(new THREE.CylinderGeometry(0.04, 0.05, 2.5, 12), '#39433f', at(5.72, 1.2, 4.2));
  part(rounded(0.2, 0.18, 0.4, 0.05), '#fbf8f0', 0, 0, 0);
  part(rounded(0.24, 0.03, 0.46, 0.01), '#fbf8f0', 0, 0.105, 0.03);
  part(rounded(0.21, 0.19, 0.1, 0.03), '#141b1b', 0, 0, 0.17);
  part(new THREE.CylinderGeometry(0.075, 0.075, 0.03, 20).rotateX(Math.PI / 2), '#141b1b', 0, 0, 0.225);
  part(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 16).rotateX(Math.PI / 2), '#8fd2ff', 0, 0, 0.245);
}

const scene = new THREE.Scene();
function build(colors, parent, prefix = '') {
  for (const [color, list] of colors) {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 });
    if (color === '#8fb9bd') Object.assign(material, { transparent: true, opacity: 0.45 });
    const mesh = new THREE.Mesh(mergeVertices(mergeGeometries(list)), material);
    mesh.name = prefix + 'color-' + color.slice(1);
    parent.add(mesh);
  }
}
build(still, scene);
for (const [name, { pivot, colors }] of moving) {
  const node = new THREE.Group();
  node.name = name;
  node.applyMatrix4(pivot);
  build(colors, node, name + '-');
  scene.add(node);
}
// The app puts the middle of a scan at its placement, so the yard counts too.
const middle = new THREE.Box3().setFromObject(scene).getCenter(new THREE.Vector3()), { placement } = house;
if (Math.hypot(middle.x - placement.x, middle.z - placement.z) > 0.01 || placement.rotation % 360) {
  throw new Error(`house.json: set placement to "x": ${middle.x.toFixed(3)}, "z": ${middle.z.toFixed(3)}, "rotation": 0, or the scan and the rooms do not line up`);
}
const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
writeFileSync(new URL('house.glb', import.meta.url), Buffer.from(glb));
console.log(`house.glb: ${(glb.byteLength / 1024).toFixed(0)} KB, ${still.size} colors`);
