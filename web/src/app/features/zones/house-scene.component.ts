import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnChanges, OnDestroy, SimpleChanges, inject, input, output, signal, viewChild } from '@angular/core';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { clampScale, houseElevation } from './house-drawing';
import { HouseLayout, HouseMove, HouseObject, HouseResize, HouseRoom, HouseSelection } from './house3d.service';
import type { HouseDeviceState } from './house-effects';
import { HouseModel } from './house-model';
import { disposeHouseScan, loadHouseScans } from './house-scan';
import type { PlacedScan } from './house-scan';

@Component({
  selector: 'app-house-scene',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateModule],
  template: `
    <div #viewport class="viewport" role="img" [attr.aria-label]="'house3d.sceneLabel' | translate" data-testid="house3d-scene"></div>
    @if (error()) { <p role="alert">{{ error() }}</p> }
  `,
  styles: `
    :host { display: block; min-width: 0; }
    .viewport { width: 100%; height: var(--house-scene-height, clamp(24rem, 60vh, 48rem)); border-radius: 1rem; overflow: hidden;
      background: var(--iaut-surface-soft); touch-action: none; }
    .viewport canvas { display: block; width: 100%; height: 100%; }
    p { color: var(--mat-sys-error); }
  `,
})
export class HouseSceneComponent implements AfterViewInit, OnChanges, OnDestroy {
  readonly layout = input.required<HouseLayout>();
  readonly editMode = input(false);
  readonly activeObject = input('');
  /** What the axes on the active object do while editing. */
  readonly handles = input<'move' | 'resize'>('move');
  /** Keys of the devices whose objects can be used as controls. */
  readonly linkedDevices = input<ReadonlySet<string>>(new Set());
  /** What those devices are doing. */
  readonly deviceStates = input<ReadonlyMap<string, HouseDeviceState>>(new Map());
  readonly scans = input<PlacedScan[]>([]);
  readonly showScan = input(false);
  readonly planView = input(false);
  readonly selected = output<string>();
  readonly objectSelected = output<HouseSelection>();
  readonly moved = output<HouseMove>();
  readonly resized = output<HouseResize>();
  protected readonly error = signal('');
  private readonly viewport = viewChild.required<ElementRef<HTMLDivElement>>('viewport');
  private readonly t = inject(TranslateService);
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.1, 2000);
  private readonly planCamera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 2000);
  private readonly model = new HouseModel();
  private readonly building = this.model.group;
  private readonly scanGroup = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private renderer?: THREE.WebGLRenderer;
  private controls?: OrbitControls;
  private axes?: TransformControls;
  private grabbed?: { position: THREE.Vector3; scale: THREE.Vector3 };
  private resize?: ResizeObserver;
  private frame = 0;
  private lastFrame = 0;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private destroyed = false;
  private fitted = false;
  private lastScans: PlacedScan[] = [];
  private scanGeneration = 0;
  private lastPlan = false;
  private lastShowScan = false;
  private down?: { x: number; y: number };
  private drag?: { node: THREE.Object3D; selection: HouseSelection; offset: THREE.Vector3; initial: THREE.Vector3; pointer: number };

  ngAfterViewInit(): void {
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true });
    } catch {
      this.error.set(this.t.instant('house3d.webglUnavailable'));
      return;
    }
    const element = this.viewport().nativeElement;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    element.appendChild(this.renderer.domElement);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x879a91, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(12, 20, 10);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, far: 100 });
    sun.shadow.bias = -0.0004;
    this.scene.add(sun, this.building, this.scanGroup);
    this.camera.position.set(12, 14, 16);
    const canvas = this.renderer.domElement;
    // Capture object drags before OrbitControls begins rotating the camera.
    canvas.addEventListener('pointerdown', this.pointerDown, true);
    canvas.addEventListener('pointermove', this.pointerMove);
    canvas.addEventListener('pointerup', this.pointerUp);
    canvas.addEventListener('pointercancel', this.pointerCancel);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 1500;
    this.controls.maxPolarAngle = Math.PI / 2.05;
    canvas.tabIndex = 0;
    this.controls.listenToKeyEvents(canvas);
    this.axes = new TransformControls(this.camera, canvas);
    this.axes.addEventListener('mouseDown', () => {
      const node = this.axes!.object!;
      this.grabbed = { position: node.position.clone(), scale: node.scale.clone() };
    });
    this.axes.addEventListener('objectChange', () => this.limitAxes());
    this.axes.addEventListener('mouseUp', () => this.releaseAxes());
    this.scene.add(this.axes.getHelper());
    this.resize = new ResizeObserver(() => this.resizeScene());
    this.resize.observe(element);
    this.resizeScene();
    this.rebuild();
    this.updateView();
    void this.updateScan();
    this.animate();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (this.renderer) {
      if (Object.keys(changes).every((name) => name === 'deviceStates')) {
        // A device that changes must not interrupt someone who is moving an object.
        this.model.showDevices(this.deviceStates());
        return;
      }
      this.pointerCancel();
      this.rebuild();
      this.updateView();
      void this.updateScan();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    this.pointerCancel();
    this.resize?.disconnect();
    this.controls?.dispose();
    this.axes?.detach();
    this.axes?.dispose();
    const canvas = this.renderer?.domElement;
    canvas?.removeEventListener('pointerdown', this.pointerDown, true);
    canvas?.removeEventListener('pointermove', this.pointerMove);
    canvas?.removeEventListener('pointerup', this.pointerUp);
    canvas?.removeEventListener('pointercancel', this.pointerCancel);
    this.model.clear();
    this.scanGeneration++;
    this.clearScan();
    this.renderer?.dispose();
    canvas?.remove();
  }

  private aim(event: PointerEvent): void {
    const rect = this.renderer!.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1,
      -(event.clientY - rect.top) / rect.height * 2 + 1), this.planView() ? this.planCamera : this.camera);
  }

  private hit(): THREE.Object3D | undefined {
    // Badges are drawn over everything, so they also come first here.
    for (const hit of [...this.raycaster.intersectObjects(this.model.badges, false), ...this.raycaster.intersectObject(this.building, true)]) {
      let node: THREE.Object3D | null = hit.object;
      while (node && node !== this.building) {
        // Highlights stay visible behind other objects; only editing needs the objects without a device.
        if (typeof node.userData['id'] === 'string' && (this.editMode() || this.linkedDevices().has(node.userData['deviceKey']))) return node;
        node = node.parent;
      }
    }
    return undefined;
  }

  private readonly pointerDown = (event: PointerEvent): void => {
    if (!this.renderer || event.button !== 0 || this.drag) return;
    this.down = { x: event.clientX, y: event.clientY };
    if (!this.editMode() || this.showScan()) return;
    if (this.axes?.object) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      // It takes normalized coordinates, although its types ask for an event.
      this.axes.pointerHover({ x: (event.clientX - rect.left) / rect.width * 2 - 1, y: 1 - (event.clientY - rect.top) / rect.height * 2, button: event.button } as PointerEvent);
      if (this.axes.axis) {
        // The axes handle the rest of this drag themselves.
        if (this.controls) this.controls.enabled = false;
        return;
      }
    }
    this.aim(event);
    const node = this.hit();
    if (!node) return;
    const point = this.raycaster.ray.intersectPlane(this.ground, new THREE.Vector3());
    if (!point) return;
    const selection = { roomId: String(node.userData['roomId']), id: String(node.userData['id']) };
    this.drag = { node, selection, offset: node.position.clone().sub(point), initial: node.position.clone(), pointer: event.pointerId };
    if (this.controls) this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(event.pointerId);
  };

  private readonly pointerMove = (event: PointerEvent): void => {
    if (!this.renderer) return;
    if (this.axes?.dragging) return;
    if (!this.drag && !event.buttons && event.pointerType === 'mouse') {
      this.aim(event);
      this.renderer.domElement.style.cursor = this.hit() ? 'pointer' : '';
    }
    if (!this.drag || this.drag.pointer !== event.pointerId) return;
    this.aim(event);
    const point = this.raycaster.ray.intersectPlane(this.ground, new THREE.Vector3());
    const room = this.layout().rooms.find((room) => room.id === this.drag!.selection.roomId);
    if (!point || !room) return;
    point.add(this.drag.offset);
    this.drag.node.position.x = room.x + THREE.MathUtils.clamp(point.x - room.x, -room.width / 2, room.width / 2);
    this.drag.node.position.z = room.z + THREE.MathUtils.clamp(point.z - room.z, -room.depth / 2, room.depth / 2);
  };

  private readonly pointerUp = (event: PointerEvent): void => {
    if (!this.renderer) return;
    if (this.drag?.pointer === event.pointerId) {
      const drag = this.drag;
      const room = this.layout().rooms.find((room) => room.id === drag.selection.roomId);
      const x = drag.node.position.x, z = drag.node.position.z;
      this.pointerCancel();
      this.objectSelected.emit(drag.selection);
      if (room && Math.hypot(x - drag.initial.x, z - drag.initial.z) > 0.01) {
        this.moved.emit({ ...drag.selection, x: x - room.x, z: z - room.z });
      }
      return;
    }
    if (this.editMode() || !this.down || Math.hypot(event.clientX - this.down.x, event.clientY - this.down.y) > 5) return;
    this.down = undefined;
    this.aim(event);
    const key = this.hit()?.userData['deviceKey'];
    if (typeof key === 'string' && key) this.selected.emit(key);
  };

  private activeItem(): { room: HouseRoom; item: HouseObject } | undefined {
    for (const room of this.layout().rooms) {
      const item = room.objects.find(({ id }) => id === this.activeObject());
      if (item) return { room, item };
    }
    return undefined;
  }

  /** Keeps an object that is moved by its axes in its room, and above the floor. */
  private limitAxes(): void {
    const node = this.axes?.object, active = this.activeItem();
    if (!node || !this.grabbed || !active) return;
    const { room, item } = active;
    const { position, scale } = this.grabbed;
    if (this.handles() === 'move') {
      const elevation = houseElevation(item);
      node.position.set(THREE.MathUtils.clamp(node.position.x, room.x - room.width / 2, room.x + room.width / 2),
        position.y + THREE.MathUtils.clamp(node.position.y - position.y, -elevation, 10 - elevation),
        THREE.MathUtils.clamp(node.position.z, room.z - room.depth / 2, room.z + room.depth / 2));
    } else {
      const before = item.scale ?? [1, 1, 1];
      const after = clampScale(node.scale.toArray().map((value, axis) => value / scale.getComponent(axis) * before[axis]));
      node.scale.copy(scale).multiply(new THREE.Vector3(...after.map((value, axis) => value / before[axis])));
    }
  }

  private releaseAxes(): void {
    const node = this.axes?.object, grabbed = this.grabbed, active = this.activeItem();
    this.grabbed = undefined;
    if (this.controls) this.controls.enabled = true;
    if (!node || !grabbed || !active) return;
    const { room, item } = active;
    const selection = { roomId: room.id, id: item.id };
    if (this.handles() === 'move') {
      const moved = node.position.clone().sub(grabbed.position);
      if (moved.length() < 0.002) return;
      this.moved.emit({ ...selection, x: node.position.x - room.x, z: node.position.z - room.z,
        ...(Math.abs(moved.y) > 0.002 ? { elevation: houseElevation(item) + moved.y } : {}) });
    } else if (!node.scale.equals(grabbed.scale)) {
      const before = item.scale ?? [1, 1, 1];
      this.resized.emit({ ...selection, scale: clampScale(node.scale.toArray().map((value, axis) => value / grabbed.scale.getComponent(axis) * before[axis])) });
    }
  }

  private readonly pointerCancel = (): void => {
    if (this.axes && this.grabbed) {
      const node = this.axes.object;
      node?.position.copy(this.grabbed.position);
      node?.scale.copy(this.grabbed.scale);
      this.axes.dragging = false;
      this.axes.axis = null;
      this.grabbed = undefined;
    }
    if (this.drag) {
      this.drag.node.position.copy(this.drag.initial);
      const canvas = this.renderer?.domElement;
      if (canvas?.hasPointerCapture(this.drag.pointer)) canvas.releasePointerCapture(this.drag.pointer);
    }
    this.drag = undefined;
    this.down = undefined;
    if (this.controls) this.controls.enabled = true;
  };

  private resizeScene(): void {
    if (!this.renderer) return;
    const { clientWidth, clientHeight } = this.viewport().nativeElement;
    if (!clientWidth || !clientHeight) return;
    const aspect = clientWidth / clientHeight;
    // Keep the same width in view when the viewport becomes narrower, as when a phone goes full screen.
    const narrowing = Math.min(1, this.camera.aspect) / Math.min(1, aspect);
    if (this.controls) this.camera.position.sub(this.controls.target).multiplyScalar(narrowing).add(this.controls.target);
    this.planCamera.zoom /= narrowing;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.planCamera.left = -10 * aspect;
    this.planCamera.right = 10 * aspect;
    this.planCamera.top = 10;
    this.planCamera.bottom = -10;
    this.planCamera.updateProjectionMatrix();
    this.renderer.setSize(clientWidth, clientHeight);
    // Their size follows the height of the picture; fingers need more in a low one.
    if (this.axes) this.axes.size = THREE.MathUtils.clamp(600 / clientHeight, 1, 2);
  }

  private animate(): void {
    if (this.destroyed || !this.renderer) return;
    this.controls?.update();
    const camera = this.planView() ? this.planCamera : this.camera;
    const now = performance.now();
    // Without a long jump after the page was in the background. Slow motion still tells what is on.
    this.model.animate(Math.min(0.1, (now - this.lastFrame) / 1000) * (this.reducedMotion.matches ? 0.15 : 1));
    this.lastFrame = now;
    this.model.updateHighlights(camera, this.renderer.domElement.clientHeight);
    this.renderer.render(this.scene, camera);
    this.frame = requestAnimationFrame(() => this.animate());
  }

  fit(): void {
    if (!this.controls) return;
    const bounds = new THREE.Box3().setFromObject(this.showScan() ? this.scanGroup : this.building);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const distance = Math.max(6, size.x, size.y, size.z) * 1.4;
    this.controls.target.copy(center);
    if (this.planView()) {
      const aspect = this.planCamera.right / this.planCamera.top;
      this.planCamera.zoom = Math.min(20 * aspect / Math.max(1, size.x * 1.25), 20 / Math.max(1, size.z * 1.25));
      this.planCamera.updateProjectionMatrix();
      this.planCamera.position.set(center.x, center.y + distance * 3, center.z + 0.001);
    } else {
      // Fit the bounding sphere into the narrower direction of the viewport.
      const reach = Math.max(1, size.length() / 2) / Math.sin(this.camera.fov * Math.PI / 360) / Math.min(1, this.camera.aspect);
      const offset = Math.max(this.controls.minDistance, reach) / Math.sqrt(3);
      this.camera.position.set(center.x + offset, center.y + offset, center.z + offset);
    }
    this.controls.update();
    this.fitted = true;
  }

  private updateView(): void {
    if (!this.controls) return;
    this.scanGroup.visible = this.showScan();
    this.controls.object = this.planView() ? this.planCamera : this.camera;
    this.controls.enableRotate = !this.planView();
    if (this.axes) this.axes.camera = this.planView() ? this.planCamera : this.camera;
    if (this.lastPlan !== this.planView() || this.lastShowScan !== this.showScan()) {
      this.lastPlan = this.planView();
      this.lastShowScan = this.showScan();
      this.fit();
    }
  }

  private clearScan(): void {
    for (const child of [...this.scanGroup.children]) {
      this.scanGroup.remove(child);
      disposeHouseScan(child);
    }
  }

  private async updateScan(): Promise<void> {
    const scans = this.scans();
    if (this.lastScans === scans) return;
    this.lastScans = scans;
    const generation = ++this.scanGeneration;
    this.clearScan();
    this.error.set('');
    if (!scans.length) return;
    try {
      const scan = await loadHouseScans(scans);
      if (this.destroyed || generation !== this.scanGeneration) {
        disposeHouseScan(scan);
        return;
      }
      this.scanGroup.add(scan);
      if (this.showScan()) this.fit();
    } catch (error) {
      if (!this.destroyed && generation === this.scanGeneration) {
        this.error.set(error instanceof Error ? error.message : this.t.instant('house3d.serviceError'));
      }
    }
  }

  private rebuild(): void {
    // The original view shows the linked objects at their places in the scan.
    this.axes?.detach();
    this.model.build(this.layout(), { active: this.activeObject(), linked: this.linkedDevices(), linkedOnly: this.showScan() });
    this.model.showDevices(this.deviceStates());
    if (this.planView() && !this.showScan()) this.model.label(this.layout());
    const active = this.editMode() && !this.showScan() && this.building.children.find((node) => node.userData['id'] === this.activeObject());
    if (this.axes && active) {
      this.axes.setMode(this.handles() === 'move' ? 'translate' : 'scale');
      this.axes.attach(active);
    }
    if (!this.fitted && this.layout().rooms.length) this.fit();
  }
}
