// The house behind the story. Scrolling sets the time of day, which sets the light, the camera and
// which devices are on; visitors can also tap the devices themselves.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import house from '../house/house.json';
import { createAir, createPicture, createWater } from './effects.js';
// The same icons as on the device cards in the app.
import acUnit from '@material-design-icons/svg/filled/ac_unit.svg';
import fanIcon from '@material-design-icons/svg/filled/air.svg';
import desk from '@material-design-icons/svg/filled/desk.svg';
import fridgeIcon from '@material-design-icons/svg/filled/kitchen.svg';
import garageIcon from '@material-design-icons/svg/filled/garage.svg';
import waterDrop from '@material-design-icons/svg/filled/water_drop.svg';
import lightIcon from '@material-design-icons/svg/filled/light.svg';
import lightbulb from '@material-design-icons/svg/filled/lightbulb.svg';
import lock from '@material-design-icons/svg/filled/lock.svg';
import lockOpen from '@material-design-icons/svg/filled/lock_open.svg';
import tvIcon from '@material-design-icons/svg/filled/tv.svg';
import wbIncandescent from '@material-design-icons/svg/filled/wb_incandescent.svg';

const lampIcons = { 'ceiling-light': lightIcon, 'kitchen-lights': lightbulb, 'garage-light': wbIncandescent, 'floor-lamp': lightIcon, 'bedside-lamp': lightIcon, 'desk-light': desk };

const color = (hex) => new THREE.Color(hex);
/** One entry per chapter. Angles in degrees; reach is the height of the view in meters. */
const moments = [
  { sky: '#1b3538', sun: '#ffb27a', sunLight: 1.5, sunAt: [-9, 3.5, 7], ambient: 0.75, turn: 38, tilt: 30, reach: 11.5, look: [0.4, 0.4, 0], on: ['ceiling-light', 'desk-light', 'bedroom-fan', 'irrigation', 'front-door'] },
  { sky: '#172d31', sun: '#e48a62', sunLight: 0.7, sunAt: [-10, 1.8, 6], ambient: 0.5, turn: 52, tilt: 38, reach: 10.5, look: [0.4, 0.4, 0], on: ['ceiling-light', 'floor-lamp', 'kitchen-lights', 'bedside-lamp', 'desk-light', 'garage-light', 'bedroom-ac', 'front-door', 'garage-door'] },
  { sky: '#122529', sun: '#9db8d8', sunLight: 0.35, sunAt: [7, 9, 5], ambient: 0.4, turn: 28, tilt: 44, reach: 7.4, look: [-1.6, 0.3, -1.9], on: ['ceiling-light', 'floor-lamp', 'kitchen-lights', 'tv', 'front-door', 'garage-door'] },
  { sky: '#0e1e22', sun: '#9db8d8', sunLight: 0.4, sunAt: [7, 9, 5], ambient: 0.32, turn: 46, tilt: 44, reach: 10.5, look: [0.4, 0.4, 0], on: ['bedside-lamp', 'bedroom-fan', 'front-door'] },
  { sky: '#0a171b', sun: '#8fb0dc', sunLight: 0.4, sunAt: [5, 9, 6], ambient: 0.26, turn: 24, tilt: 36, reach: 6, look: [-0.5, 0.4, 1.2], on: ['server', 'front-door'] },
  { sky: '#f3f5f1', sun: '#ffe3b8', sunLight: 3, sunAt: [10, 6, 7], ambient: 1.9, turn: 62, tilt: 34, reach: 11.5, look: [0.6, 0.2, 0], on: ['irrigation'] },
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
  // As in the app: the middle of the scan goes to its placement, and its lowest point to the floor.
  const bounds = new THREE.Box3().setFromObject(model), middle = bounds.getCenter(new THREE.Vector3());
  model.position.sub(middle.setY(bounds.min.y));
  const placed = new THREE.Group().add(model);
  placed.position.set(house.placement.x, 0, house.placement.z);
  placed.rotation.y = house.placement.rotation * Math.PI / 180;
  model.traverse((node) => {
    if (!node.isMesh) return;
    node.castShadow = !node.material.transparent;
    node.receiveShadow = true;
  });
  scene.add(placed);
  for (const { x, z, width, depth, color: tone } of house.plinths ?? []) {
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(width + 0.02, 0.2, depth + 0.02), new THREE.MeshStandardMaterial({ color: tone, roughness: 0.85 }));
    plinth.position.set(x, -0.099, z); // just below the top of the scan's ground
    plinth.receiveShadow = true;
    scene.add(plinth);
  }

  // Every lamp in house.json gets a light, a glow and a button.
  const glow = new THREE.CanvasTexture(glowImage());
  const lamps = house.rooms.flatMap((room) => room.objects.filter((item) => item.deviceKey && (['lamp', 'bulb'].includes(item.kind) || item.id === 'server')).map((item) => {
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
    return {
      id: item.id, name: item.label, position, lift: 30, button: !server && addButton(lampIcons[item.id] ?? lightbulb),
      update(level, { dawn }) {
        light.intensity = level * power;
        halo.material.opacity = level * (1 - dawn * 0.6) * 0.85;
      },
    };
  }));
  const devices = [...lamps, ...others()].map((item) => Object.assign(item, { level: 0, on: false }));
  for (const item of devices) if (item.button) item.button.onclick = () => { item.on = !item.on; show(item); onChange?.(); request(); };

  function addButton(icon) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'spot';
    button.innerHTML = icon;
    for (const drawing of button.children) drawing.setAttribute('aria-hidden', 'true');
    return spots.appendChild(button);
  }
  function show({ name, on, button }) {
    if (!button) return;
    button.setAttribute('aria-pressed', on);
    button.setAttribute('aria-label', `${name} in the picture`);
  }

  /** The air conditioner's slider. It is there while the unit is on. */
  function addModes() {
    const stops = [['Auto', '#e2f6ee'], ['Cold', '#63b9ff'], ['Heat', '#ff9a3d']].map(([name, tone]) => ({ name, tone, color: color(tone) }));
    const element = document.createElement('div');
    element.className = 'modes';
    element.innerHTML = `<input type="range" min="0" max="2" step="1" value="1" aria-label="Air conditioner mode in the picture">${stops.map(({ name }) => `<span aria-hidden="true">${name}</span>`).join('')}`;
    const slider = element.firstChild, chosen = () => stops[slider.value];
    const show = () => {
      slider.setAttribute('aria-valuetext', chosen().name);
      element.style.setProperty('--tone', chosen().tone);
      element.dataset.mode = slider.value;
    };
    show();
    slider.oninput = () => { show(); request(); };
    spots.append(element);
    return { element, color: () => chosen().color };
  }

  /** The devices that are not lamps. "flows" marks those that keep moving while they are on. */
  function others() {
    const find = (id) => {
      const room = house.rooms.find(({ objects }) => objects.some((item) => item.id === id)), item = room.objects.find((object) => object.id === id);
      return { item, part: model.getObjectByName(id), at: (up) => new THREE.Vector3(room.x + item.x, (item.elevation ?? 0) + up, room.z + item.z) };
    };
    const up = new THREE.Vector3(0, 1, 0);
    const tv = find('tv'), fridge = find('fridge'), fan = find('bedroom-fan'), unit = find('bedroom-ac'), door = find('front-door'), garage = find('garage-door');

    const air = createAir(unit.item.width);
    air.object.position.copy(unit.at(0.04));
    air.object.rotation.y = unit.item.rotation * Math.PI / 180;
    air.object.translateZ(unit.item.depth / 2);
    const water = createWater(house.sprinklers, dropImage());
    scene.add(air.object, water.object);

    const closed = door.part?.rotation.y, hinge = door.at(door.item.height), swing = (door.item.rotation * Math.PI) / 180;
    hinge.add(new THREE.Vector3(-door.item.width / 2, 0, 0).applyAxisAngle(up, swing));
    const slats = [0, 1, 2, 3, 4].map((i) => model.getObjectByName(`garage-door-${i}`)).filter(Boolean), slat = garage.item.height / 5;
    const rest = slats.map((part) => part.position.y), doorTop = door.at(door.item.height), garageSpot = garage.at(1);
    const modes = addModes();
    const picture = createPicture(tv.item.width - 0.06, tv.item.height - 0.11);
    picture.object.position.copy(tv.at(tv.item.height / 2 + 0.025));
    picture.object.rotation.y = tv.item.rotation * Math.PI / 180;
    picture.object.translateZ(0.032);
    scene.add(picture.object);
    // Over the TV's end, because the ceiling light hangs in front of its middle.
    const tvEnd = tv.at(tv.item.height).add(new THREE.Vector3(-tv.item.width / 2, 0, 0).applyAxisAngle(up, tv.item.rotation * Math.PI / 180));
    const cold = new THREE.PointLight('#dff1ff', 0, 3, 1.6);
    cold.position.copy(fridge.at(fridge.item.height * 0.75)).z += fridge.item.depth / 2;
    scene.add(cold);
    return [
      // On is open, with its light on.
      { id: 'fridge', name: 'Fridge door', position: fridge.at(fridge.item.height), lift: 24, button: addButton(fridgeIcon),
        update(level) {
          if (fridge.part) fridge.part.rotation.y = -level * Math.PI / 2;
          cold.intensity = level * 4;
        } },
      { id: 'tv', name: 'TV', position: tvEnd, lift: 24, button: addButton(tvIcon), update: picture.update },
      { id: 'bedroom-fan', name: 'Ceiling fan', position: fan.at(fan.item.height), lift: 24, flows: true, button: addButton(fanIcon),
        update(level, { step }) { if (fan.part) fan.part.rotation.y -= level * step * 7; } },
      { id: 'bedroom-ac', name: 'Air conditioner', position: unit.at(0.62), flows: true, button: addButton(acUnit),
        extra: modes.element, update: (level, { time }) => air.update(level, time, modes.color(), still) },
      { id: 'irrigation', name: 'Irrigation', position: new THREE.Vector3(house.sprinklers[0].x, 0.15, house.sprinklers[0].z), flows: true, button: addButton(waterDrop),
        update: (level, { time }) => water.update(level, time) },
      // On is locked. Unlocked, the door stands wide open and its button goes with it.
      { id: 'front-door', name: 'Front door lock', position: doorTop, lift: 20, button: addButton(lockOpen + lock),
        update(level) {
          const turn = (1 - level) * Math.PI / 2;
          if (door.part) door.part.rotation.y = closed - turn;
          doorTop.set(door.item.width / 2, 0, 0).applyAxisAngle(up, swing - turn).add(hinge);
        } },
      // On is open. The slats slide up behind the top one, which stays in view.
      { id: 'garage-door', name: 'Garage door', position: garageSpot, slow: true, button: addButton(garageIcon),
        update(level) {
          slats.forEach((part, i) => { part.position.y = rest[i] + Math.min(4 - i, level * 4) * slat; });
          garageSpot.y = garage.at(mix(1, garage.item.height - slat / 2, level)).y;
        } },
    ];
  }

  let wanted = 0, at = 0, chapter = -1, width = 0, heightPx = 0, queued = false, visible = true, last = 0, time = 0, slow = 0;
  const sky = color(moments[0].sky), vector = new THREE.Vector3(), look = new THREE.Vector3();

  function resize() {
    width = stage.clientWidth;
    heightPx = stage.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio, slow > 20 ? 1 : width < 720 ? 1.75 : 2));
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

  function draw(clock) {
    queued = false;
    at = still ? Math.round(wanted) : Math.abs(wanted - at) < 0.0008 ? wanted : mix(at, wanted, 0.11);
    const index = Math.min(moments.length - 1, Math.floor(at)), t = smooth(at - index);
    const from = moments[index], to = moments[Math.min(moments.length - 1, index + 1)];
    const now = Math.round(at);
    if (now !== chapter) {
      chapter = now;
      for (const item of devices) { item.on = moments[now].on.includes(item.id); show(item); }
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

    // A long pause, such as a hidden tab, counts as one short step.
    const step = still ? 0 : Math.min(0.05, (clock - last) / 1000);
    // Moving parts draw all the time, so a device that cannot keep up gets a coarser picture.
    if (slow < 21 && clock - last < 500) {
      slow = step === 0.05 ? slow + 1 : Math.max(0, slow - 1);
      if (slow === 21) resize();
    }
    last = clock;
    time += step;
    const dawn = mix(from === moments.at(-1) ? 1 : 0, to === moments.at(-1) ? 1 : 0, t);
    let moving = !still && at !== wanted;
    for (const item of devices) {
      const target = item.on ? 1 : 0;
      item.level = still || Math.abs(target - item.level) < 0.01 ? target : mix(item.level, target, item.flows || item.slow ? 0.05 : 0.14);
      moving ||= item.level !== target || (item.flows && item.on && !still);
      item.update(item.level, { dawn, step, time });
      if (!item.button) continue;
      vector.copy(item.position).project(camera);
      const x = (vector.x + 1) / 2 * width, y = (1 - vector.y) / 2 * heightPx - (item.lift ?? 0) * (width < 720 ? 0.6 : 1);
      item.button.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      item.button.hidden = x < 24 || x > width - 24 || y < 80 || y > heightPx - 24;
      if (!item.extra) continue;
      item.extra.hidden = !item.on || item.button.hidden;
      // Above its button, or below where the top bar is in the way.
      item.extra.style.transform = `translate(${Math.max(8, Math.min(width - 176, x - 84)).toFixed(1)}px, ${(y < 140 ? y + 24 : y - 62).toFixed(1)}px)`;
    }
    renderer.render(scene, camera);
    if (moving) request();
  }

  new ResizeObserver(resize).observe(stage);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; request(); }).observe(stage);
  resize();
  return { moveTo(progress) { wanted = progress; request(); } };
}

/** One drop: solid in the middle, so that it also shows against a bright lawn. */
function dropImage() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const context = canvas.getContext('2d'), gradient = context.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, '#fff');
  gradient.addColorStop(0.3, '#fff');
  gradient.addColorStop(0.55, '#fff0');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(canvas);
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
