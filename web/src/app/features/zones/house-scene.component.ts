import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnChanges, OnDestroy, inject, input, output, signal, viewChild } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { HouseKind, HouseLayout, HouseObject } from './house3d.service';
import { HouseAssets } from './house-assets';

@Component({
  selector: 'app-house-scene',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateModule],
  template: `
    <div #viewport class="viewport" role="img" [attr.aria-label]="'house3d.sceneLabel' | translate" [attr.data-assets-loaded]="loadedAssets()" data-testid="house3d-scene"></div>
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
  readonly selected = output<string>();
  protected readonly error = signal('');
  protected readonly loadedAssets = signal(0);
  private readonly viewport = viewChild.required<ElementRef<HTMLDivElement>>('viewport');
  private readonly t = inject(TranslateService);
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.1, 500);
  private readonly building = new THREE.Group();
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly abort = new AbortController();
  private readonly assetLoader = new HouseAssets(inject(HttpClient), this.abort.signal);
  private readonly assets = new Map<string, THREE.Object3D>();
  private readonly failedAssets = new Set<string>();
  private loadingAssets = false;
  private readonly raycaster = new THREE.Raycaster();
  private renderer?: THREE.WebGLRenderer;
  private controls?: OrbitControls;
  private resize?: ResizeObserver;
  private frame = 0;
  private destroyed = false;
  private fitted = false;
  private down?: { x: number; y: number };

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
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 150;
    this.controls.maxPolarAngle = Math.PI / 2.05;
    this.controls.target.set(0, 0, 0);
    this.renderer.domElement.tabIndex = 0;
    this.controls.listenToKeyEvents(this.renderer.domElement);
    this.renderer.domElement.addEventListener('pointerdown', this.pointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.pointerUp);
    this.resize = new ResizeObserver(() => this.resizeScene());
    this.resize.observe(element);
    this.resizeScene();
    this.rebuild();
    this.animate();
  }

  ngOnChanges(): void {
    if (this.renderer) this.rebuild();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.abort.abort();
    cancelAnimationFrame(this.frame);
    this.resize?.disconnect();
    this.controls?.dispose();
    const canvas = this.renderer?.domElement;
    canvas?.removeEventListener('pointerdown', this.pointerDown);
    canvas?.removeEventListener('pointerup', this.pointerUp);
    this.clearBuilding();
    this.assets.forEach((asset) => this.disposeAsset(asset));
    this.renderer?.dispose();
    canvas?.remove();
  }

  private readonly pointerDown = (event: PointerEvent): void => { this.down = { x: event.clientX, y: event.clientY }; };
  private readonly pointerUp = (event: PointerEvent): void => {
    if (!this.down || Math.hypot(event.clientX - this.down.x, event.clientY - this.down.y) > 5 || !this.renderer) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1), this.camera);
    for (const hit of this.raycaster.intersectObject(this.building, true)) {
      let node: THREE.Object3D | null = hit.object;
      while (node && node !== this.building) {
        if (typeof node.userData['deviceKey'] === 'string') {
          this.selected.emit(node.userData['deviceKey']);
          return;
        }
        node = node.parent;
      }
    }
  };

  private resizeScene(): void {
    if (!this.renderer) return;
    const { clientWidth, clientHeight } = this.viewport().nativeElement;
    if (!clientWidth || !clientHeight) return;
    this.camera.aspect = clientWidth / clientHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(clientWidth, clientHeight, false);
  }

  private animate(): void {
    if (this.destroyed || !this.renderer) return;
    this.controls?.update();
    this.renderer.render(this.scene, this.camera);
    this.frame = requestAnimationFrame(() => this.animate());
  }

  private query(item: HouseObject): string {
    return (item.assetQuery?.trim() || (item.kind === 'other' ? '' : item.kind)).toLowerCase();
  }

  private wantedAssets(): Set<string> {
    return new Set(this.layout().rooms.flatMap((room) => room.objects.map((item) => this.query(item))).filter(Boolean));
  }

  private async loadAssets(): Promise<void> {
    if (this.loadingAssets || this.destroyed) return;
    this.loadingAssets = true;
    try {
      while (!this.destroyed) {
        const wanted = this.wantedAssets();
        const query = [...wanted].find((item) => !this.assets.has(item) && !this.failedAssets.has(item));
        if (!query) break;
        if (this.assets.size >= 40) {
          this.error.set(this.t.instant('house3d.assetError'));
          break;
        }
        try {
          const asset = await this.assetLoader.load(query);
          if (this.destroyed || !this.wantedAssets().has(query)) this.disposeAsset(asset);
          else {
            this.assets.set(query, asset);
            this.loadedAssets.set(this.assets.size);
          }
        } catch {
          if (!this.destroyed) {
            this.failedAssets.add(query);
            this.error.set(this.t.instant('house3d.assetError'));
          }
        }
        if (!this.destroyed) this.rebuild();
      }
    } finally { this.loadingAssets = false; }
  }

  private disposeAsset(asset: THREE.Object3D): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    asset.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      geometries.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material);
    });
    materials.forEach((material) => {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      material.dispose();
    });
    geometries.forEach((geometry) => geometry.dispose());
    textures.forEach((texture) => texture.dispose());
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

  private box(width: number, height: number, depth: number, color: number): THREE.Mesh {
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
    this.geometries.add(geometry);
    this.materials.add(material);
    return new THREE.Mesh(geometry, material);
  }

  private rebuild(): void {
    this.clearBuilding();
    const wanted = this.wantedAssets();
    for (const [query, asset] of this.assets) {
      if (!wanted.has(query)) { this.disposeAsset(asset); this.assets.delete(query); }
    }
    this.loadedAssets.set(this.assets.size);
    for (const query of this.failedAssets) if (!wanted.has(query)) this.failedAssets.delete(query);
    if (!this.failedAssets.size && this.assets.size < 40) this.error.set('');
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
        if (item.deviceKey) object.userData['deviceKey'] = item.deviceKey;
        this.building.add(object);
      }
    }
    if (!this.fitted && this.layout().rooms.length) this.fit();
    void this.loadAssets();
  }

  private makeObject(item: HouseObject): THREE.Object3D {
    const asset = this.assets.get(this.query(item));
    if (asset) return asset.clone(true);
    const size: Record<HouseKind, [number, number, number]> = {
      lamp: [0.35, 1.1, 0.35], outlet: [0.2, 0.25, 0.2], sofa: [1.8, 0.65, 0.8],
      bed: [1.5, 0.45, 2], table: [1.2, 0.65, 0.7], chair: [0.55, 0.75, 0.55],
      cabinet: [0.8, 1.1, 0.4], plant: [0.45, 0.8, 0.45], other: [0.45, 0.45, 0.45],
    };
    const [width, height, depth] = size[item.kind];
    const object = this.box(width, height, depth, item.deviceKey ? 0x41967b : 0xb7c4b8);
    object.position.y = height / 2;
    const group = new THREE.Group();
    group.add(object);
    return group;
  }
}
