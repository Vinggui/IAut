// Water and air for the house on the front page. Each effect is an object for the scene with an
// update(level, time): level fades it in and out (0 to 1), time is in seconds.
import * as THREE from 'three';

const noise = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };

/** Droplets that fly in arcs from every sprinkler and fall back on the ground. */
export function createWater(sprinklers, drop) {
  const each = 130, count = sprinklers.length * each, gravity = 5, top = 0.24;
  const geometry = new THREE.BufferGeometry(), spots = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  geometry.setAttribute('position', spots);
  const points = new THREE.Points(geometry, new THREE.PointsMaterial({ map: drop, color: '#c4ecff', size: 0.55, toneMapped: false, transparent: true, depthWrite: false }));
  points.frustumCulled = false;
  return {
    object: points,
    update(level, time) {
      points.visible = level > 0;
      if (!points.visible) return;
      points.material.opacity = level * 0.95;
      for (let i = 0; i < count; i++) {
        const { x, z, reach } = sprinklers[Math.floor(i / each)];
        const far = reach * (0.35 + 0.65 * noise(i)) * level, up = 1.9 + noise(i + 0.5) * 0.7;
        const flight = (up + Math.sqrt(up * up + 2 * gravity * top)) / gravity;
        const t = (time / flight + noise(i + 0.25)) % 1, angle = i * 2.39996 + time * 0.5;
        const seconds = t * flight;
        spots.setXYZ(i, x + Math.cos(angle) * far * t, Math.max(0, top + up * seconds - gravity * seconds * seconds / 2), z + Math.sin(angle) * far * t);
      }
      spots.needsUpdate = true;
    },
  };
}

/** Ribbons of air that leave the unit, sink and spread. Local +z is the way it blows. */
export function createAir(width) {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [128, 32];
  const context = canvas.getContext('2d'), image = context.createImageData(128, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 128; x++) {
    const edge = Math.sin((y + 0.5) / 32 * Math.PI) ** 2, wave = Math.max(0, Math.sin(x / 128 * Math.PI * 2)) ** 1.5;
    image.data.set([255, 255, 255, 255 * edge * (0.25 + 0.75 * wave)], (y * 128 + x) * 4);
  }
  context.putImageData(image, 0, 0);
  const object = new THREE.Group(), steps = 24;
  const ribbons = [-1, -0.5, 0, 0.5, 1].map((side, n) => {
    const map = new THREE.CanvasTexture(canvas);
    map.wrapS = THREE.RepeatWrapping;
    const geometry = new THREE.PlaneGeometry(1, 1, steps, 1), corner = geometry.attributes.position, colors = [];
    for (let i = 0; i < corner.count; i++) {
      const along = corner.getX(i) + 0.5, across = corner.getY(i);
      const reach = along * (1.75 - Math.abs(side) * 0.25);
      corner.setXYZ(i, side * width * (0.36 + along * 0.38) + across * (0.14 + along * 0.16), -0.02 - along ** 1.7 * 1.05 + Math.sin(along * 5 + n) * 0.05, reach);
      colors.push(1, 1, 1, Math.min(1, along * 8) * (1 - along) ** 0.8);
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    const ribbon = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map, toneMapped: false, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    object.add(ribbon);
    return ribbon;
  });
  const shown = new THREE.Color('#fff');
  return {
    object,
    update(level, time, color, still) {
      object.visible = level > 0;
      shown.lerp(color, still ? 1 : 0.1);
      ribbons.forEach(({ material }, n) => {
        material.opacity = level * 0.95;
        material.color.copy(shown);
        material.map.offset.x = n * 0.37 - time * (0.75 + (n % 2) * 0.15);
      });
    },
  };
}

/** What the TV shows: a sunset over hills, with the light that it throws into the room. */
export function createPicture(width, height) {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [512, 288];
  const context = canvas.getContext('2d'), sky = context.createLinearGradient(0, 0, 0, 200);
  sky.addColorStop(0, '#2b4f8f');
  sky.addColorStop(0.55, '#e88a6a');
  sky.addColorStop(1, '#ffd48a');
  context.fillStyle = sky;
  context.fillRect(0, 0, 512, 288);
  context.fillStyle = '#fff1c4';
  context.beginPath();
  context.arc(340, 150, 34, 0, Math.PI * 2);
  context.fill();
  for (const [tone, top, wave, shift] of [['#7a5a86', 165, 34, 0.4], ['#3f5d78', 200, 26, 2.1], ['#1f4a4c', 238, 18, 4]]) {
    context.fillStyle = tone;
    context.beginPath();
    context.moveTo(0, 288);
    for (let x = 0; x <= 512; x += 8) context.lineTo(x, top - Math.sin(x / 90 + shift) * wave - Math.sin(x / 37 + shift) * wave * 0.25);
    context.lineTo(512, 288);
    context.fill();
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshBasicMaterial({ map, transparent: true, toneMapped: false }));
  const light = new THREE.PointLight('#ffc9a0', 0, 3.5, 1.6);
  light.position.z = 0.5;
  const object = new THREE.Group().add(screen, light);
  return {
    object,
    update(level) {
      object.visible = level > 0;
      screen.material.opacity = level;
      light.intensity = level * 3;
    },
  };
}
