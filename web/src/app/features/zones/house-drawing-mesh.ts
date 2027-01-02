import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { DrawingPart } from './house-catalog';

const radians = Math.PI / 180;
const glassOpacity = 0.45;

function shape({ shape, width, height, depth, round = 0, top, lie }: DrawingPart): THREE.BufferGeometry {
  if (shape === 'sphere') return new THREE.SphereGeometry(0.5, 20, 14).scale(width, height, depth);
  if (shape === 'cylinder') {
    const geometry = new THREE.CylinderGeometry(0.5 * (top?.[0] ?? 1), 0.5, 1, 24);
    if (lie === 'x') geometry.rotateZ(Math.PI / 2);
    if (lie === 'z') geometry.rotateX(Math.PI / 2);
    return geometry.scale(width, height, depth);
  }
  if (top) {
    const geometry = new THREE.BoxGeometry(width, height, depth).toNonIndexed(), corners = geometry.getAttribute('position');
    for (let i = 0; i < corners.count; i++) {
      if (corners.getY(i) > 0) corners.setXYZ(i, corners.getX(i) * top[0], corners.getY(i), corners.getZ(i) * top[1] + (top[2] ?? 0));
    }
    geometry.computeVertexNormals();
    return geometry;
  }
  const radius = Math.min(round, width / 2.02, height / 2.02, depth / 2.02);
  return radius > 0.0015 ? new RoundedBoxGeometry(width, height, depth, radius > 0.03 ? 2 : 1, radius) : new THREE.BoxGeometry(width, height, depth);
}

/** Builds a catalog drawing with one mesh per color, so that detailed objects stay quick to draw. */
export function drawingMeshes(parts: DrawingPart[]): THREE.Group {
  const group = new THREE.Group();
  const batches = new Map<string, { part: DrawingPart; list: THREE.BufferGeometry[] }>();
  const turn = new THREE.Euler(), matrix = new THREE.Matrix4();
  for (const part of parts) {
    let geometry = shape(part);
    if (geometry.index) {
      const flat = geometry.toNonIndexed();
      geometry.dispose();
      geometry = flat;
    }
    geometry.deleteAttribute('uv');
    turn.set((part.tilt ?? 0) * radians, (part.turn ?? 0) * radians, (part.roll ?? 0) * radians, 'YXZ');
    geometry.applyMatrix4(matrix.makeRotationFromEuler(turn).setPosition(part.x, part.y + part.height / 2, part.z));
    const key = [part.color, !!part.light, !!part.glass, !!part.screen, JSON.stringify(part.spin ?? part.opens)].join(' ');
    const batch = batches.get(key);
    if (batch) batch.list.push(geometry);
    else batches.set(key, { part, list: [geometry] });
  }
  const movers = new Map<string, THREE.Group>();
  for (const { part: { color, light, glass, screen, spin, opens }, list } of batches.values()) {
    const geometry = mergeGeometries(list);
    list.forEach((piece) => piece.dispose());
    // Outlines grow from the middle of a mesh.
    geometry.computeBoundingBox();
    const middle = geometry.boundingBox!.getCenter(new THREE.Vector3());
    geometry.translate(-middle.x, -middle.y, -middle.z);
    const material = new THREE.MeshStandardMaterial({ color, roughness: glass ? 0.2 : 0.8 });
    if (glass) Object.assign(material, { transparent: true, opacity: glassOpacity, depthWrite: false });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(middle);
    mesh.castShadow = !glass;
    mesh.receiveShadow = true;
    if (light) mesh.userData['light'] = true;
    if (screen) mesh.userData['screen'] = true;
    if (!spin && !opens) { group.add(mesh); continue; }
    const key = JSON.stringify(spin ?? opens);
    let mover = movers.get(key);
    if (!mover) {
      movers.set(key, mover = new THREE.Group());
      if (spin) {
        mover.position.set(spin.x, spin.y, spin.z);
        mover.userData['spin'] = spin.axis;
      } else mover.userData['opens'] = opens;
      group.add(mover);
    }
    mesh.position.sub(mover.position);
    mover.add(mesh);
  }
  return group;
}
