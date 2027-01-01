// The house behind the story. Scrolling sets the time of day, which sets the light, the camera and
// which lamps are on; visitors can also tap the lamps themselves.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import house from '../house/house.json';

const color = (hex) => new THREE.Color(hex);
/** One entry per chapter. Angles in degrees; reach is the height of the view in meters. */
const moments = [
  { sky: '#1b3538', sun: '#ffb27a', sunLight: 1.5, sunAt: [-9, 3.5, 7], ambient: 0.75, turn: 38, tilt: 30, reach: 11.5, look: [0.4, 0.4, 0], on: ['ceiling-light', 'desk-light'] },
  { sky: '#172d31', sun: '#e48a62', sunLight: 0.7, sunAt: [-10, 1.8, 6], ambient: 0.5, turn: 52, tilt: 38, reach: 10.5, look: [0.4, 0.4, 0], on: ['ceiling-light', 'floor-lamp', 'kitchen-lights', 'bedside-lamp', 'desk-light', 'garage-light'] },
  { sky: '#122529', sun: '#9db8d8', sunLight: 0.35, sunAt: [7, 9, 5], ambient: 0.4, turn: 28, tilt: 44, reach: 7.4, look: [-1.6, 0.3, -1.9], on: ['ceiling-light', 'floor-lamp', 'kitchen-lights'] },
  { sky: '#0e1e22', sun: '#9db8d8', sunLight: 0.4, sunAt: [7, 9, 5], ambient: 0.32, turn: 46, tilt: 44, reach: 10.5, look: [0.4, 0.4, 0], on: ['bedside-lamp'] },
  { sky: '#0a171b', sun: '#8fb0dc', sunLight: 0.4, sunAt: [5, 9, 6], ambient: 0.26, turn: 24, tilt: 36, reach: 6, look: [-0.5, 0.4, 1.2], on: ['server'] },
  { sky: '#f3f5f1', sun: '#ffe3b8', sunLight: 3, sunAt: [10, 6, 7], ambient: 1.9, turn: 62, tilt: 34, reach: 11.5, look: [0.6, 0.2, 0], on: [] },
];
const mix = THREE.MathUtils.lerp, smooth = (t) => t * t * (3 - 2 * t);

export async function createScene(stage, { still, onChange }) {
  const canvas = stage.querySelector('canvas'), spots = stage.querySelector('.spots');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 1, 1, 120);
  const ambient = new THREE.HemisphereLight('#dfeaf0', '#40514a', 1);
  const sun = new THREE.DirectionalLight('#fff', 1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 0.5, far: 50 });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  scene.add(ambient, sun);

  const { scene: model } = await new GLTFLoader().loadAsync(house.model);
  model.position.set(house.placement.x, 0, house.placement.z);
  model.rotation.y = -house.placement.rotation * Math.PI / 180;
  model.traverse((node) => {
    if (!node.isMesh) return;
    node.castShadow = !node.material.transparent;
    node.receiveShadow = true;
  });
  scene.add(model);

  // Every lamp in house.json gets a light, a glow and a button.
  const glow = new THREE.CanvasTexture(glowImage());
  const lamps = house.rooms.flatMap((room) => room.objects.filter((item) => item.deviceKey && ['lamp', 'bulb', 'other'].includes(item.kind)).map((item) => {
    const server = item.id === 'server';
    const height = (item.elevation ?? 0) + (item.height ?? 0.4) * (item.kind === 'lamp' ? 0.85 : 0.4);
    const position = new THREE.Vector3(room.x + item.x, height, room.z + item.z);
    const light = new THREE.PointLight(server ? '#62f0b8' : '#ffbe6b', 0, server ? 3.5 : 7, 1.6);
    light.position.copy(position);
    if (item.kind === 'bulb') light.position.y -= 0.15;
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: server ? '#62f0b8' : '#ffd28f', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
    halo.position.copy(position);
    halo.scale.setScalar(server ? 1.1 : 1.5);
    scene.add(light, halo);
    const power = server ? 5 : item.kind === 'bulb' ? 15 : 7;
    const lamp = { id: item.id, name: item.label, position, light, halo, power, level: 0, on: false };
    if (!server) {
      lamp.button = document.createElement('button');
      lamp.button.type = 'button';
      lamp.button.className = 'spot';
      lamp.button.onclick = () => { lamp.on = !lamp.on; show(lamp); onChange?.(); request(); };
      spots.append(lamp.button);
    }
    return lamp;
  }));
  const show = (lamp) => {
    if (!lamp.button) return;
    lamp.button.setAttribute('aria-pressed', lamp.on);
    lamp.button.setAttribute('aria-label', `${lamp.name} in the picture`);
  };

  let wanted = 0, at = 0, chapter = -1, width = 0, heightPx = 0, queued = false, visible = true;
  const sky = color(moments[0].sky), vector = new THREE.Vector3(), look = new THREE.Vector3();

  function resize() {
    width = stage.clientWidth;
    heightPx = stage.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio, width < 720 ? 1.75 : 2));
    renderer.setSize(width, heightPx, false);
    camera.aspect = width / heightPx;
    // The text covers the left of a wide screen and the bottom of a narrow one; the house takes the rest.
    if (width >= 900) camera.setViewOffset(width, heightPx, -width * 0.19, 0, width, heightPx);
    else camera.setViewOffset(width, heightPx, 0, heightPx * 0.2, width, heightPx);
    camera.updateProjectionMatrix();
    request();
  }

  function request() {
    if (queued || !visible) return;
    queued = true;
    requestAnimationFrame(draw);
  }

  function draw() {
    queued = false;
    at = still ? Math.round(wanted) : Math.abs(wanted - at) < 0.0008 ? wanted : mix(at, wanted, 0.11);
    const index = Math.min(moments.length - 1, Math.floor(at)), t = smooth(at - index);
    const from = moments[index], to = moments[Math.min(moments.length - 1, index + 1)];
    const now = Math.round(at);
    if (now !== chapter) {
      chapter = now;
      for (const lamp of lamps) { lamp.on = moments[now].on.includes(lamp.id); show(lamp); }
    }

    sky.copy(color(from.sky)).lerp(color(to.sky), t);
    stage.style.backgroundColor = '#' + sky.getHexString();
    sun.color.copy(color(from.sun)).lerp(color(to.sun), t);
    sun.intensity = mix(from.sunLight, to.sunLight, t);
    sun.position.set(...from.sunAt.map((value, i) => mix(value, to.sunAt[i], t)));
    ambient.intensity = mix(from.ambient, to.ambient, t);

    const turn = mix(from.turn, to.turn, t) * Math.PI / 180, tilt = mix(from.tilt, to.tilt, t) * Math.PI / 180;
    look.set(...from.look.map((value, i) => mix(value, to.look[i], t)));
    const free = width >= 900 ? 0.62 : 1, reach = mix(from.reach, to.reach, t);
    const distance = Math.max(reach, reach * 1.35 / (camera.aspect * free)) / 2 / Math.tan(camera.fov * Math.PI / 360);
    camera.position.set(Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)).multiplyScalar(distance).add(look);
    camera.lookAt(look);
    camera.updateMatrixWorld();

    let moving = at !== wanted;
    for (const lamp of lamps) {
      const target = lamp.on ? 1 : 0;
      lamp.level = still || Math.abs(target - lamp.level) < 0.01 ? target : mix(lamp.level, target, 0.14);
      moving ||= lamp.level !== target;
      lamp.light.intensity = lamp.level * lamp.power;
      lamp.halo.material.opacity = lamp.level * (1 - mix(from === moments.at(-1) ? 1 : 0, to === moments.at(-1) ? 1 : 0, t) * 0.6) * 0.85;
      if (!lamp.button) continue;
      vector.copy(lamp.position).project(camera);
      const x = (vector.x + 1) / 2 * width, y = (1 - vector.y) / 2 * heightPx;
      lamp.button.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      lamp.button.hidden = x < 24 || x > width - 24 || y < 80 || y > heightPx - 24;
    }
    renderer.render(scene, camera);
    if (moving && !(still && at === Math.round(wanted) && lamps.every((lamp) => lamp.level === (lamp.on ? 1 : 0)))) request();
  }

  new ResizeObserver(resize).observe(stage);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; request(); }).observe(stage);
  resize();
  return { moveTo(progress) { wanted = progress; request(); } };
}

function glowImage() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d'), gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(255,255,255,.9)');
  gradient.addColorStop(0.25, 'rgba(255,255,255,.3)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  return canvas;
}
