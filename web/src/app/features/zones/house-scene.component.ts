import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnChanges, OnDestroy, inject, input, output, signal, viewChild } from '@angular/core';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { HouseKind, HouseLayout, HouseMove, HouseObject, HouseSelection } from './house3d.service';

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
    .viewport { width: 100%; height: clamp(24rem, 60vh, 48rem); border-radius: 1rem; overflow: hidden;
      background: var(--iaut-surface-soft); touch-action: none; }
    .viewport canvas { display: block; width: 100%; height: 100%; }
    p { color: var(--mat-sys-error); }
  `,
})
export class HouseSceneComponent implements AfterViewInit, OnChanges, OnDestroy {
  readonly layout = input.required<HouseLayout>();
  readonly editMode = input(false);
  readonly activeObject = input('');
  readonly selected = output<string>();
  readonly objectSelected = output<HouseSelection>();
  readonly moved = output<HouseMove>();
  protected readonly error = signal('');
  private readonly viewport = viewChild.required<ElementRef<HTMLDivElement>>('viewport');
  private readonly t = inject(TranslateService);
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.1, 500);
  private readonly building = new THREE.Group();
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private renderer?: THREE.WebGLRenderer;
  private controls?: OrbitControls;
  private resize?: ResizeObserver;
  private frame = 0;
  private destroyed = false;
  private fitted = false;
  private down?: { x: number; y: number };
  private drag?: { node: THREE.Object3D; selection: HouseSelection; offset: THREE.Vector3; initial: THREE.Vector3; pointer: number };

  ngAfterViewInit(): void {
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      this.error.set(this.t.instant('house3d.webglUnavailable'));
      return;
    }
    const element = this.viewport().nativeElement;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    element.appendChild(this.renderer.domElement);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x879a91, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(12, 20, 10);
    this.scene.add(sun, this.building);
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
    this.controls.maxDistance = 150;
    this.controls.maxPolarAngle = Math.PI / 2.05;
    canvas.tabIndex = 0;
    this.controls.listenToKeyEvents(canvas);
    this.resize = new ResizeObserver(() => this.resizeScene());
    this.resize.observe(element);
    this.resizeScene();
    this.rebuild();
    this.animate();
  }

  ngOnChanges(): void {
    if (this.renderer) {
      this.pointerCancel();
      this.rebuild();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    this.pointerCancel();
    this.resize?.disconnect();
    this.controls?.dispose();
    const canvas = this.renderer?.domElement;
    canvas?.removeEventListener('pointerdown', this.pointerDown, true);
    canvas?.removeEventListener('pointermove', this.pointerMove);
    canvas?.removeEventListener('pointerup', this.pointerUp);
    canvas?.removeEventListener('pointercancel', this.pointerCancel);
    this.clearBuilding();
    this.renderer?.dispose();
    canvas?.remove();
  }

  private aim(event: PointerEvent): void {
    const rect = this.renderer!.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1,
      -(event.clientY - rect.top) / rect.height * 2 + 1), this.camera);
  }

  private hit(): THREE.Object3D | undefined {
    for (const hit of this.raycaster.intersectObject(this.building, true)) {
      let node: THREE.Object3D | null = hit.object;
      while (node && node !== this.building) {
        if (typeof node.userData['id'] === 'string') return node;
        node = node.parent;
      }
    }
    return undefined;
  }

  private readonly pointerDown = (event: PointerEvent): void => {
    if (!this.renderer || event.button !== 0 || this.drag) return;
    this.down = { x: event.clientX, y: event.clientY };
    if (!this.editMode()) return;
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
    if (!this.drag || this.drag.pointer !== event.pointerId || !this.renderer) return;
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

  private readonly pointerCancel = (): void => {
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
    this.camera.aspect = clientWidth / clientHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(clientWidth, clientHeight);
  }

  private animate(): void {
    if (this.destroyed || !this.renderer) return;
    this.controls?.update();
    this.renderer.render(this.scene, this.camera);
    this.frame = requestAnimationFrame(() => this.animate());
  }

  fit(): void {
    if (!this.controls || !this.layout().rooms.length) return;
    const bounds = new THREE.Box3().setFromObject(this.building);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const distance = Math.max(6, size.x, size.z) * 1.4;
    this.controls.target.set(center.x, 0, center.z);
    this.camera.position.set(center.x + distance, distance, center.z + distance);
    this.controls.update();
    this.fitted = true;
  }

  private clearBuilding(): void {
    this.building.clear();
    this.geometries.forEach((geometry) => geometry.dispose());
    this.materials.forEach((material) => material.dispose());
    this.geometries.clear();
    this.materials.clear();
  }

  private mesh(geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.Mesh {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
    this.geometries.add(geometry);
    this.materials.add(material);
    return new THREE.Mesh(geometry, material);
  }

  private box(width: number, height: number, depth: number, color: THREE.ColorRepresentation): THREE.Mesh {
    return this.mesh(new THREE.BoxGeometry(width, height, depth), color);
  }

  private rebuild(): void {
    this.clearBuilding();
    for (const room of this.layout().rooms) {
      const floor = this.box(room.width, 0.12, room.depth, 0xe7ded0);
      floor.position.set(room.x, -0.06, room.z);
      this.building.add(floor);
      for (const z of [-room.depth / 2, room.depth / 2]) {
        const wall = this.box(room.width, 0.5, 0.09, 0xf8f8f3);
        wall.position.set(room.x, 0.25, room.z + z);
        this.building.add(wall);
      }
      for (const x of [-room.width / 2, room.width / 2]) {
        const wall = this.box(0.09, 0.5, room.depth, 0xf8f8f3);
        wall.position.set(room.x + x, 0.25, room.z);
        this.building.add(wall);
      }
      for (const item of room.objects) {
        const object = this.makeObject(item);
        object.position.set(room.x + item.x, 0, room.z + item.z);
        object.rotation.y = item.rotation * Math.PI / 180;
        object.userData = { id: item.id, roomId: room.id, deviceKey: item.deviceKey };
        if (item.id === this.activeObject()) object.traverse((node) => {
          if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) {
            node.material.emissive.set(0x245b82);
            node.material.emissiveIntensity = 0.5;
          }
        });
        this.building.add(object);
      }
    }
    if (!this.fitted && this.layout().rooms.length) this.fit();
  }

  private makeObject(item: HouseObject): THREE.Group {
    const sizes: Record<HouseKind, [number, number, number]> = {
      lamp: [0.35, 1.1, 0.35], bulb: [0.15, 0.22, 0.15], 'garage-door': [2.5, 2.2, 0.15], ac: [0.9, 0.3, 0.2],
      outlet: [0.2, 0.25, 0.08], switch: [0.16, 0.2, 0.08], fan: [1, 0.2, 1],
      sofa: [1.8, 0.65, 0.8], bed: [1.5, 0.45, 2], table: [1.2, 0.65, 0.7], chair: [0.55, 0.75, 0.55],
      cabinet: [0.8, 1.1, 0.4], plant: [0.45, 0.8, 0.45], other: [0.45, 0.45, 0.45],
    };
    const [w, h, d] = sizes[item.kind];
    const color = item.color || (item.deviceKey ? '#41967b' : '#b7c4b8');
    const group = new THREE.Group();
    const add = (mesh: THREE.Mesh, y: number) => { mesh.position.y = y; group.add(mesh); };
    if (item.kind === 'lamp') {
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
      add(this.box(w, h, d, color), h / 2);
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
    const elevation = item.kind === 'fan' || item.kind === 'bulb' ? 2.4 : item.kind === 'ac' ? 2 :
      item.kind === 'switch' || item.kind === 'outlet' ? 1.1 : 0;
    for (const child of group.children) child.position.y += elevation / group.scale.y;
    return group;
  }
}
