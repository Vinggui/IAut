import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { DeviceStore } from '../../core/device-store';
import { AiConfig, Device, Zone } from '../../core/models';
import { AuthService } from '../../service/auth.service';
import { CardCommand, DeviceCardComponent } from '../devices/device-card.component';
import { HouseKind, HouseLayout, HouseMedia, HouseMediaKind, HouseMove, HouseNarration, HouseObject, HouseRoom, HouseSelection, House3dService } from './house3d.service';
import { HouseSceneComponent } from './house-scene.component';

interface VideoFrameChoice {
  best: { time: number; score: number };
  alternative?: { time: number; score: number };
}

@Component({
  selector: 'app-house3d',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatButtonModule, MatCardModule, MatCheckboxModule, MatFormFieldModule, MatIconModule, MatInputModule,
    TranslateModule, DeviceCardComponent, HouseSceneComponent],
  templateUrl: './house3d.component.html',
  styleUrl: './house3d.component.scss',
})
export class House3dComponent implements OnDestroy {
  readonly zones = input.required<Zone[]>();
  readonly zonesCreated = output<Zone[]>();
  protected readonly house = inject(House3dService);
  protected readonly auth = inject(AuthService);
  protected readonly devices = inject(DeviceStore);
  private readonly http = inject(HttpClient);
  private readonly t = inject(TranslateService);
  private readonly preview = viewChild<ElementRef<HTMLVideoElement>>('preview');
  protected readonly kinds: HouseKind[] = ['lamp', 'bulb', 'garage-door', 'ac', 'outlet', 'switch', 'fan', 'sofa', 'bed', 'table', 'chair', 'cabinet', 'plant', 'other'];
  protected readonly draft = signal<HouseLayout>({ rooms: [] });
  protected readonly snapshot = computed(() => {
    const project = (x: number, z: number) => ({ x: (x - z) * 0.866, y: (x + z) * 0.5 });
    const points = (values: { x: number; y: number }[]) => values.map((p) => `${p.x},${p.y}`).join(' ');
    const rooms = this.draft().rooms.map((room) => {
      const x1 = room.x - room.width / 2, x2 = room.x + room.width / 2;
      const z1 = room.z - room.depth / 2, z2 = room.z + room.depth / 2;
      const corners = [project(x1, z1), project(x2, z1), project(x2, z2), project(x1, z2)];
      const lower = (p: { x: number; y: number }) => ({ x: p.x, y: p.y + 0.8 });
      return {
        id: room.id, name: room.name, corners,
        floor: points(corners),
        wall1: points([corners[1], corners[2], lower(corners[2]), lower(corners[1])]),
        wall2: points([corners[2], corners[3], lower(corners[3]), lower(corners[2])]),
        objects: room.objects.map((item) => ({ id: item.id, ...project(room.x + item.x, room.z + item.z), device: !!item.deviceKey })),
      };
    });
    const corners = rooms.flatMap((room) => room.corners);
    if (!corners.length) return { rooms, viewBox: '0 0 1 1' };
    const minX = Math.min(...corners.map((p) => p.x)) - 1;
    const minY = Math.min(...corners.map((p) => p.y)) - 1;
    const maxX = Math.max(...corners.map((p) => p.x)) + 1;
    const maxY = Math.max(...corners.map((p) => p.y)) + 1.8;
    return { rooms, viewBox: `${minX} ${minY} ${maxX - minX} ${maxY - minY}` };
  });
  protected readonly editing = signal(false);
  protected readonly canvasEditing = signal(false);
  protected readonly selection = signal<HouseSelection | null>(null);
  protected readonly selectedObject = computed(() => {
    const selection = this.selection();
    return this.draft().rooms.find((room) => room.id === selection?.roomId)?.objects.find((item) => item.id === selection?.id);
  });
  protected readonly history = signal<HouseLayout[]>([]);
  protected readonly analysisStage = signal<'audio' | 'geometry' | 'objects' | null>(null);
  protected readonly narrationSeconds = signal(0);
  protected readonly selectedKey = signal('');
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  protected readonly generating = signal(false);
  protected readonly processing = signal(false);
  protected readonly recording = signal(false);
  protected readonly frames = signal<string[]>([]);
  protected readonly mediaName = signal('');
  protected readonly mediaError = signal('');
  protected readonly processingStage = signal<'camera' | 'images' | 'video' | 'pdf' | 'upload' | 'download' | 'delete' | null>(null);
  protected readonly uploadPercent = signal(0);
  protected readonly mediaItems = signal<HouseMedia[]>([]);
  protected readonly selectedMedia = signal<string[]>([]);
  protected readonly mediaLoading = signal(false);
  protected readonly mediaLoadFailed = signal(false);
  protected readonly videoProgress = signal(0);
  protected readonly videoTotal = signal(0);
  protected readonly videoFrameCount = signal(0);
  protected readonly analyzedFrames = signal(0);
  protected readonly reviewingAlternates = signal(false);
  protected readonly cameraAvailable = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
  protected readonly message = signal('');
  protected readonly consent = signal(false);
  protected readonly aiConfig = signal<AiConfig | null>(null);
  private revision = 0;
  private destroyed = false;
  private media?: MediaStream;
  private mediaAbort?: AbortController;
  private analysisAbort?: AbortController;
  private videoFile?: Blob;
  private loadedMediaId = '';
  private loadedMediaKind?: HouseMediaKind;
  private readonly completedMedia = new Set<string>();
  private readonly narration = new Map<string, HouseNarration[]>();
  private videoChoices: VideoFrameChoice[] = [];
  private recorder?: MediaRecorder;
  private recordingTimer?: ReturnType<typeof setTimeout>;
  private editGeneration = 0;
  private recordingAccepted = false;
  private identity = '';

  constructor() {
    effect(() => {
      const layout = this.house.layout();
      const revision = this.house.revision();
      if (!this.editing()) {
        this.draft.set(structuredClone(layout));
        this.revision = revision;
      }
    });
    effect(() => {
      const identity = `${this.auth.activeSystem()?.id ?? ''}:${this.auth.user()?.id ?? ''}`;
      const admin = this.auth.isAdmin();
      if (this.identity && this.identity !== identity) this.cancel();
      this.identity = identity;
      this.aiConfig.set(null);
      if (admin) {
        void firstValueFrom(this.http.get<AiConfig>('/api/v1/ai/config')).then(
          (config) => { if (!this.destroyed && this.identity === identity) this.aiConfig.set(config); },
          (error: unknown) => { if (!this.destroyed && this.identity === identity) this.error.set(this.house.failure(error)); },
        );
      }
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.editGeneration++;
    this.recordingAccepted = false;
    this.cancelMediaProcessing();
    this.analysisAbort?.abort();
    this.stopMedia();
    this.house.editing.set(false);
    this.frames.set([]);
  }

  protected selectedDevice(): Device | undefined {
    return this.devices.devices().find((device) => device.key === this.selectedKey());
  }

  protected begin(): void {
    this.draft.set(structuredClone(this.house.layout()));
    this.revision = this.house.revision();
    this.error.set('');
    this.mediaError.set('');
    this.editGeneration++;
    this.editing.set(true);
    this.history.set([]);
    this.selection.set(null);
    this.canvasEditing.set(false);
    this.house.editing.set(true);
    void this.loadMedia(this.editGeneration);
  }

  protected async loadMedia(generation = this.editGeneration): Promise<void> {
    this.mediaLoading.set(true);
    this.mediaLoadFailed.set(false);
    this.mediaError.set('');
    try {
      const items = await this.house.listMedia();
      if (this.destroyed || generation !== this.editGeneration) return;
      this.mediaItems.set(items);
      this.selectedMedia.set(items.map((item) => item.id));
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) {
        this.mediaLoadFailed.set(true);
        this.mediaError.set(this.house.failure(error));
      }
    } finally {
      if (!this.destroyed && generation === this.editGeneration) this.mediaLoading.set(false);
    }
  }

  protected cancel(): void {
    this.editGeneration++;
    this.analysisAbort?.abort();
    this.recordingAccepted = false;
    this.cancelMediaProcessing();
    this.stopMedia();
    this.clearSelectedMedia();
    this.mediaItems.set([]);
    this.selectedMedia.set([]);
    this.mediaLoading.set(false);
    this.mediaLoadFailed.set(false);
    this.completedMedia.clear();
    this.narration.clear();
    this.history.set([]);
    this.selection.set(null);
    this.canvasEditing.set(false);
    this.analysisStage.set(null);
    this.message.set('');
    this.consent.set(false);
    this.processing.set(false);
    this.generating.set(false);
    this.error.set('');
    this.mediaError.set('');
    this.editing.set(false);
    this.house.editing.set(false);
  }

  protected fromZones(): void {
    const zones = this.zones();
    const assigned = this.devices.devices().filter((device) => zones.some((zone) => zone.id === device.zoneId));
    if (zones.length > 50 || assigned.length > 400) {
      this.error.set(this.t.instant('house3d.layoutLimit'));
      return;
    }
    let cursorX = 0;
    let cursorZ = 0;
    let rowDepth = 0;
    const rooms: HouseRoom[] = zones.map((zone, index) => {
      const zoneDevices = assigned.filter((device) => device.zoneId === zone.id);
      const columns = Math.max(1, Math.ceil(Math.sqrt(zoneDevices.length)));
      const rows = Math.max(1, Math.ceil(zoneDevices.length / columns));
      const width = Math.max(4, columns * 0.7 + 1);
      const depth = Math.max(4, rows * 0.7 + 1);
      if (cursorX + width > 100) {
        cursorX = 0;
        cursorZ += rowDepth + 1;
        rowDepth = 0;
      }
      const x = cursorX + width / 2;
      const z = cursorZ + depth / 2;
      cursorX += width + 1;
      rowDepth = Math.max(rowDepth, depth);
      const objects: HouseObject[] = zoneDevices.map((device, i) => ({
        id: `item-${index}-${i}`, kind: this.guessKind(device), deviceKey: device.key,
        x: ((i % columns) - (columns - 1) / 2) * 0.7,
        z: (Math.floor(i / columns) - (rows - 1) / 2) * 0.7, rotation: 0,
      }));
      return { id: `room-${index}`, zoneId: zone.id, name: zone.name, x, z, width, depth, objects };
    });
    if (rooms.some((room) => room.z > 100)) {
      this.error.set(this.t.instant('house3d.layoutLimit'));
      return;
    }
    this.error.set('');
    this.changeDraft({ rooms });
  }

  private guessKind(device: Device): HouseKind {
    const text = `${device.name} ${device.domain ?? ''} ${device.icon ?? ''}`.toLowerCase();
    if (/fan|ventilador/.test(text)) return 'fan';
    if (/garage|garagem/.test(text)) return 'garage-door';
    if (/air.condition|climate|ar.condicionado/.test(text)) return 'ac';
    if (/light|lamp|luz|lâmpada/.test(text)) return 'lamp';
    if (/outlet|socket|plug|tomada/.test(text)) return 'outlet';
    if (/switch|interruptor/.test(text)) return 'switch';
    return 'other';
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.error.set('');
    try {
      const created = await this.house.save(structuredClone(this.draft()), this.revision);
      if (!this.destroyed) {
        this.zonesCreated.emit(created);
        this.cancel();
        this.house.sceneOpen.set(false);
      }
    } catch (error) {
      if (!this.destroyed) this.error.set(this.house.failure(error));
    } finally { if (!this.destroyed) this.saving.set(false); }
  }

  protected async send(device: Device, command: CardCommand): Promise<void> {
    try {
      await this.devices.command(device, command.io, command.value);
    } catch (error) {
      this.error.set(this.house.failure(error));
      await this.devices.load();
    }
  }

  private changeDraft(next: HouseLayout): void {
    if (JSON.stringify(next) === JSON.stringify(this.draft())) return;
    this.history.update((history) => [...history.slice(-29), structuredClone(this.draft())]);
    this.draft.set(next);
    this.completedMedia.clear();
    this.analyzedFrames.set(0);
  }

  protected undo(): void {
    if (this.generating() || !this.history().length) return;
    this.draft.set(this.history().at(-1)!);
    this.history.update((history) => history.slice(0, -1));
    this.selection.set(null);
    this.completedMedia.clear();
    this.analyzedFrames.set(0);
  }

  protected moveObject(move: HouseMove): void {
    if (this.generating()) return;
    const next = structuredClone(this.draft());
    const room = next.rooms.find((room) => room.id === move.roomId);
    const object = room?.objects.find((item) => item.id === move.id);
    if (!room || !object || !Number.isFinite(move.x) || !Number.isFinite(move.z)) return;
    object.x = Math.max(-room.width / 2, Math.min(room.width / 2, move.x));
    object.z = Math.max(-room.depth / 2, Math.min(room.depth / 2, move.z));
    this.changeDraft(next);
  }

  protected nudge(x: number, z: number): void {
    const selection = this.selection(), object = this.selectedObject();
    if (selection && object) this.moveObject({ ...selection, x: object.x + x, z: object.z + z });
  }

  protected selectNextObject(): void {
    const items = this.draft().rooms.flatMap((room) => room.objects.map((item) => ({ roomId: room.id, id: item.id })));
    const index = items.findIndex((item) => item.id === this.selection()?.id);
    this.selection.set(items[(index + 1) % items.length] ?? null);
  }

  protected editObject(field: 'color' | 'deviceKey' | 'rotation' | 'kind', value: string): void {
    if (this.generating()) return;
    const selection = this.selection();
    const next = structuredClone(this.draft());
    const object = next.rooms.find((room) => room.id === selection?.roomId)?.objects.find((item) => item.id === selection?.id);
    if (!object) return;
    if (field === 'kind') {
      const kind = this.kinds.find((kind) => kind === value);
      if (!kind) return;
      object.kind = kind;
    } else if (field === 'rotation') object.rotation = Number(value);
    else object[field] = value;
    this.changeDraft(next);
  }

  protected addRoom(): void {
    const zone = this.zones()[0];
    this.changeDraft({ rooms: [...this.draft().rooms, {
      id: this.nextId('room'), zoneId: zone?.id ?? '', name: zone?.name ?? this.t.instant('house3d.newRoom'), x: 0, z: 0, width: 4, depth: 4, objects: [],
    }] });
  }

  protected addObject(roomId: string): void {
    const next = structuredClone(this.draft());
    next.rooms.find((room) => room.id === roomId)?.objects.push({ id: this.nextId('item'), kind: 'other', x: 0, z: 0, rotation: 0 });
    this.changeDraft(next);
  }

  protected addSceneObject(): void {
    const roomId = this.selection()?.roomId ?? this.draft().rooms[0]?.id;
    if (!roomId) return;
    this.addObject(roomId);
    const room = this.draft().rooms.find((room) => room.id === roomId);
    const object = room?.objects.at(-1);
    if (object) this.selection.set({ roomId, id: object.id });
  }

  protected removeObject(roomId: string, id: string): void {
    const next = structuredClone(this.draft());
    const room = next.rooms.find((entry) => entry.id === roomId);
    if (room) room.objects = room.objects.filter((object) => object.id !== id);
    this.changeDraft(next);
    this.selection.set(null);
  }

  private nextId(prefix: string): string {
    const ids = new Set(this.draft().rooms.flatMap((room) => [room.id, ...room.objects.map((object) => object.id)]));
    let number = 1;
    while (ids.has(`${prefix}-${number}`)) number++;
    return `${prefix}-${number}`;
  }

  protected async chooseMedia(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    this.error.set('');
    this.mediaError.set('');
    try {
      if (files.length > 6) throw new Error(this.t.instant('house3d.mediaLimit'));
      if (!files.every((file) => this.mediaType(file, 'image') || this.mediaType(file, 'video') || this.mediaType(file, 'pdf'))) throw new Error(this.t.instant('house3d.mediaFormat'));
      if (files.some((file) => !file.size || file.size > (this.mediaType(file, 'video') ? 512 : 60) * 1024 * 1024)) throw new Error(this.t.instant('house3d.mediaLimit'));
      await this.uploadMedia(files.map((file) => ({ file, name: file.name, kind: this.mediaType(file, 'video') ? 'video' : this.mediaType(file, 'pdf') ? 'pdf' : 'image' })));
    } catch (error) {
      if (!this.destroyed) this.mediaError.set(this.house.failure(error));
    }
  }

  private async uploadMedia(files: { file: Blob; name: string; kind: HouseMediaKind }[]): Promise<void> {
    if (!files.length || files.some(({ file }) => !file.size)) throw new Error(this.t.instant('house3d.mediaLimit'));
    const generation = this.editGeneration;
    this.processing.set(true);
    this.processingStage.set('upload');
    this.uploadPercent.set(0);
    this.completedMedia.clear();
    const total = files.reduce((sum, entry) => sum + entry.file.size, 0);
    let completed = 0;
    let first: { item: HouseMedia; file: Blob } | undefined;
    try {
      for (const { file, name, kind } of files) {
        const item = await this.house.uploadMedia(file, name, kind, (sent) => {
          if (!this.destroyed && generation === this.editGeneration) {
            const percent = total ? Math.floor(100 * (completed + Math.min(file.size, sent)) / total) : 0;
            this.uploadPercent.update((previous) => Math.max(previous, Math.min(100, percent)));
          }
        }, () => !this.destroyed && generation === this.editGeneration);
        if (this.destroyed || generation !== this.editGeneration) return;
        completed += file.size;
        this.uploadPercent.set(Math.floor(100 * completed / total));
        this.mediaItems.update((items) => [...items, item]);
        this.selectedMedia.update((ids) => [...ids, item.id]);
        first ??= { item, file };
      }
    } finally {
      if (!this.destroyed && generation === this.editGeneration) {
        this.processing.set(false);
        this.processingStage.set(null);
        this.uploadPercent.set(0);
      }
    }
    if (first && !this.destroyed && generation === this.editGeneration) {
      await this.prepareMedia(first.item, first.file);
    }
  }

  protected selectMedia(id: string, selected: boolean): void {
    this.selectedMedia.update((ids) => selected ? [...ids, id] : ids.filter((entry) => entry !== id));
    this.completedMedia.clear();
    this.clearSelectedMedia();
  }

  protected async removeMedia(item: HouseMedia): Promise<void> {
    if (this.processing()) return;
    const generation = this.editGeneration;
    this.mediaError.set('');
    this.processing.set(true);
    this.processingStage.set('delete');
    try {
      await this.house.deleteMedia(item.id);
      if (this.destroyed || generation !== this.editGeneration) return;
      this.mediaItems.update((items) => items.filter((entry) => entry.id !== item.id));
      this.selectedMedia.update((ids) => ids.filter((id) => id !== item.id));
      this.completedMedia.clear();
      if (this.loadedMediaId === item.id) this.clearSelectedMedia();
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) this.mediaError.set(this.house.failure(error));
    } finally {
      if (!this.destroyed && generation === this.editGeneration) {
        this.processing.set(false);
        this.processingStage.set(null);
      }
    }
  }

  private mediaType(file: File, type: HouseMediaKind): boolean {
    if (type === 'pdf') return file.type === 'application/pdf' || (!file.type || file.type === 'application/octet-stream') && /\.pdf$/i.test(file.name);
    if (file.type.startsWith(`${type}/`)) return true;
    if (file.type && file.type !== 'application/octet-stream') return false;
    return type === 'video' ? /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(file.name)
      : /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name);
  }

  protected clearSelectedMedia(): void {
    this.frames.set([]);
    this.videoFile = undefined;
    this.videoChoices = [];
    this.videoFrameCount.set(0);
    this.analyzedFrames.set(0);
    this.mediaName.set('');
    this.loadedMediaId = '';
    this.loadedMediaKind = undefined;
  }

  protected cancelMediaProcessing(): void {
    this.mediaAbort?.abort();
    this.mediaAbort = undefined;
    this.processing.set(false);
    this.processingStage.set(null);
    this.videoProgress.set(0);
    this.videoTotal.set(0);
  }

  private async prepareMedia(item: HouseMedia, file?: Blob): Promise<boolean> {
    const generation = this.editGeneration;
    this.processing.set(true);
    this.processingStage.set('download');
    try {
      file ??= await this.house.media(item);
      if (this.destroyed || generation !== this.editGeneration) return false;
      return await this.processMedia([file], item.kind === 'video' ? 'video' : item.kind === 'pdf' ? 'pdf' : 'images', item.name, item.id);
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) this.mediaError.set(this.house.failure(error));
      return false;
    } finally {
      if (!this.destroyed && generation === this.editGeneration && this.processingStage() === 'download') {
        this.processing.set(false);
        this.processingStage.set(null);
      }
    }
  }

  private async processMedia(files: Blob[], type: 'video' | 'images' | 'pdf', name: string, id: string): Promise<boolean> {
    const controller = new AbortController();
    const generation = this.editGeneration;
    this.mediaAbort = controller;
    this.processing.set(true);
    this.processingStage.set(type);
    this.videoProgress.set(0);
    this.mediaError.set('');
    this.clearSelectedMedia();
    try {
      const choices = type === 'video' ? await this.videoFrames(files[0], controller.signal) : [];
      const frames = type === 'images' ? await Promise.all(files.map((file) => this.imageFrame(file)))
        : type === 'pdf' ? await this.pdfFrames(files[0], controller.signal) : [];
      if (!this.destroyed && generation === this.editGeneration && !controller.signal.aborted) {
        this.frames.set(frames);
        if (type === 'video') {
          this.videoFile = files[0];
          this.videoChoices = choices;
          this.videoFrameCount.set(choices.length);
        }
        this.mediaName.set(name);
        this.loadedMediaId = id;
        this.loadedMediaKind = type === 'images' ? 'image' : type;
        return true;
      }
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration && !controller.signal.aborted) {
        const pageLimit = this.t.instant('house3d.pdfPageLimit');
        this.mediaError.set(type === 'video' ? this.t.instant('house3d.videoError')
          : type === 'pdf' ? error instanceof Error && error.message === pageLimit ? pageLimit : this.t.instant('house3d.pdfError')
            : this.t.instant('house3d.mediaError'));
      }
    } finally {
      if (this.mediaAbort === controller) this.cancelMediaProcessing();
    }
    return false;
  }

  private async imageFrame(file: Blob): Promise<string> {
    const bitmap = await createImageBitmap(file);
    try { return this.frame(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
  }

  private async pdfFrames(file: Blob, signal: AbortSignal): Promise<string[]> {
    const pdfjs = await import('pdfjs-dist');
    const data = await file.arrayBuffer();
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const assets = new URL('assets/pdfjs/', document.baseURI).href;
    pdfjs.GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.min.mjs`;
    const task = pdfjs.getDocument({
      data, cMapUrl: `${assets}cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${assets}standard_fonts/`, wasmUrl: `${assets}wasm/`,
    });
    let destroying: Promise<void> | undefined;
    const abort = () => { destroying = task.destroy(); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      const document = await task.promise;
      if (document.numPages > 40) throw new Error(this.t.instant('house3d.pdfPageLimit'));
      const frames: string[] = [];
      for (let number = 1; number <= document.numPages; number++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const page = await document.getPage(number);
        const original = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 1024 / Math.max(original.width, original.height) });
        const canvas = window.document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        await page.render({ canvas, viewport }).promise;
        frames.push(canvas.toDataURL('image/jpeg', 0.75).split(',')[1]);
        page.cleanup();
      }
      return frames;
    } finally {
      signal.removeEventListener('abort', abort);
      await (destroying ?? task.destroy());
    }
  }

  private frame(source: CanvasImageSource, width: number, height: number): string {
    const scale = Math.min(1, 1024 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error(this.t.instant('house3d.mediaError'));
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.75).split(',')[1];
  }

  private async videoFrames(file: Blob, signal: AbortSignal): Promise<VideoFrameChoice[]> {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    try {
      await this.videoEvent(video, 'loadeddata', signal, () => { video.src = url; });
      if (!Number.isFinite(video.duration)) {
        await this.videoEvent(video, 'seeked', signal, () => { video.currentTime = 1e101; });
      }
      const duration = Number.isFinite(video.duration) ? video.duration : video.currentTime;
      if (!Number.isFinite(duration) || duration <= 0) throw new Error(this.t.instant('house3d.mediaError'));
      const choices: VideoFrameChoice[] = [];
      const count = Math.ceil(duration * 6);
      this.videoTotal.set(count);
      const canvas = document.createElement('canvas');
      const scale = 128 / Math.max(video.videoWidth, video.videoHeight);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error(this.t.instant('house3d.mediaError'));
      for (let i = 0; i < count; i++) {
        const target = duration * (i + 0.5) / count;
        if (Math.abs(video.currentTime - target) > 0.001) {
          await this.videoEvent(video, 'seeked', signal, () => { video.currentTime = target; });
        }
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const score = this.sharpness(context.getImageData(0, 0, canvas.width, canvas.height));
        const candidate = { time: target, score };
        const second = Math.floor(target);
        const choice = choices[second];
        if (!choice) choices[second] = { best: candidate };
        else if (score > choice.best.score) {
          choice.alternative = choice.best;
          choice.best = candidate;
        } else if (!choice.alternative || score > choice.alternative.score) {
          choice.alternative = candidate;
        }
        if (!signal.aborted) this.videoProgress.set(i + 1);
      }
      return choices;
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  }

  private sharpness(image: ImageData): number {
    const { data, width, height } = image;
    let sum = 0;
    let squared = 0;
    let count = 0;
    const gray = (pixel: number) => 0.299 * data[pixel] + 0.587 * data[pixel + 1] + 0.114 * data[pixel + 2];
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const p = (y * width + x) * 4;
        const edge = 4 * gray(p) - gray(p - 4) - gray(p + 4) - gray(p - width * 4) - gray(p + width * 4);
        sum += edge;
        squared += edge * edge;
        count++;
      }
    }
    return count ? squared / count - (sum / count) ** 2 : 0;
  }

  private async videoFrame(video: HTMLVideoElement, time: number, signal: AbortSignal): Promise<string> {
    if (Math.abs(video.currentTime - time) > 0.001) {
      await this.videoEvent(video, 'seeked', signal, () => { video.currentTime = time; });
    }
    return this.frame(video, video.videoWidth, video.videoHeight);
  }

  private videoEvent(video: HTMLVideoElement, type: string, signal: AbortSignal, start: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(false), 15000);
      const ok = () => finish(true);
      const fail = () => finish(false);
      const finish = (success: boolean) => {
        clearTimeout(timer);
        video.removeEventListener(type, ok);
        video.removeEventListener('error', fail);
        signal.removeEventListener('abort', fail);
        success ? resolve() : reject(new Error(this.t.instant('house3d.mediaError')));
      };
      video.addEventListener(type, ok, { once: true });
      video.addEventListener('error', fail, { once: true });
      signal.addEventListener('abort', fail, { once: true });
      if (signal.aborted) { finish(false); return; }
      try { start(); } catch { finish(false); }
    });
  }

  protected async startRecording(): Promise<void> {
    if (!this.cameraAvailable || this.processing() || this.recording()) return;
    const generation = this.editGeneration;
    this.processing.set(true);
    this.processingStage.set('camera');
    this.error.set('');
    this.mediaError.set('');
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error(this.t.instant('house3d.cameraUnavailable'));
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (this.destroyed || generation !== this.editGeneration) { media.getTracks().forEach((track) => track.stop()); return; }
      this.media = media;
      const recorder = new MediaRecorder(media);
      this.recorder = recorder;
      const parts: Blob[] = [];
      let total = 0;
      this.recordingAccepted = true;
      recorder.ondataavailable = (event) => {
        if (this.recorder !== recorder || generation !== this.editGeneration) return;
        total += event.data.size;
        if (total > 512 * 1024 * 1024) {
          this.recordingAccepted = false;
          this.error.set(this.t.instant('house3d.mediaLimit'));
          this.finishRecording();
        } else if (event.data.size) parts.push(event.data);
      };
      recorder.onstop = () => {
        if (this.recorder !== recorder) return;
        const accepted = this.recordingAccepted;
        this.recordingAccepted = false;
        this.stopMedia();
        if (this.destroyed || !accepted || generation !== this.editGeneration) return;
        const file = new Blob(parts, { type: recorder.mimeType || 'video/webm' });
        void this.uploadMedia([{ file, name: this.t.instant('house3d.recordedVideo'), kind: 'video' }]).catch((error: unknown) => {
          if (!this.destroyed && generation === this.editGeneration) this.mediaError.set(this.house.failure(error));
        });
      };
      recorder.start(1000);
      this.recording.set(true);
      setTimeout(() => {
        const preview = this.preview()?.nativeElement;
        if (preview && this.recorder === recorder) { preview.srcObject = media; void preview.play(); }
      });
      this.recordingTimer = setTimeout(() => this.finishRecording(), 5 * 60000);
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) {
        this.stopMedia();
        this.error.set(error instanceof Error ? error.message : this.t.instant('house3d.cameraUnavailable'));
      }
    } finally {
      if (!this.destroyed && generation === this.editGeneration && this.processingStage() === 'camera') {
        this.processing.set(false);
        this.processingStage.set(null);
      }
    }
  }

  protected finishRecording(): void {
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  private stopMedia(): void {
    if (this.recordingTimer) clearTimeout(this.recordingTimer);
    const recorder = this.recorder;
    this.recorder = undefined;
    if (recorder?.state === 'recording') recorder.stop();
    this.media?.getTracks().forEach((track) => track.stop());
    this.media = undefined;
    this.recording.set(false);
  }

  protected async propose(): Promise<void> {
    const text = this.message().trim();
    const items = this.mediaItems().filter((item) => this.selectedMedia().includes(item.id));
    if ((!text && !items.length) || this.generating() || this.processing()) return;
    this.generating.set(true);
    this.canvasEditing.set(false);
    this.selection.set(null);
    this.error.set('');
    const generation = this.editGeneration;
    const controller = new AbortController();
    this.analysisAbort = controller;
    try {
      if (!items.length) {
        this.clearSelectedMedia();
        if (!await this.analyzeMedia(text, generation, controller)) return;
      } else {
        for (const item of items) {
          if (this.completedMedia.has(item.id)) continue;
          if (this.loadedMediaId !== item.id && !await this.prepareMedia(item)) return;
          if (item.kind === 'video' && !this.narration.has(item.id)) {
            this.analysisStage.set('audio');
            const segments: HouseNarration[] = [];
            let start = 0;
            do {
              this.narrationSeconds.set(start);
              const chunk = await this.house.narration(item.id, start);
              if (this.destroyed || generation !== this.editGeneration || controller.signal.aborted) return;
              segments.push(...chunk.segments);
              if (chunk.done) break;
              if (!Number.isInteger(chunk.next) || chunk.next !== start + 30 || chunk.next >= 14400) {
                throw new Error(this.t.instant('house3d.invalidNarration'));
              }
              start = chunk.next;
            } while (true);
            this.narration.set(item.id, segments);
          }
          if (!await this.analyzeMedia(text, generation, controller)) return;
          this.completedMedia.add(item.id);
        }
      }
      if (this.destroyed || generation !== this.editGeneration) return;
      this.message.set('');
      this.completedMedia.clear();
      this.clearSelectedMedia();
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) {
        const stage = this.analysisStage();
        const failure = this.house.failure(error);
        this.error.set(stage ? this.t.instant('house3d.passFailure', { stage: this.t.instant(`house3d.pass_${stage}`), error: failure }) : failure);
      }
    } finally {
      if (this.analysisAbort === controller) this.analysisAbort = undefined;
      if (!this.destroyed && generation === this.editGeneration) {
        this.reviewingAlternates.set(false);
        this.analysisStage.set(null);
        this.generating.set(false);
      }
    }
  }

  private async analyzeMedia(text: string, generation: number, controller: AbortController): Promise<boolean> {
    const images = this.frames();
    let video: HTMLVideoElement | undefined;
    let url = '';
    try {
      if (this.videoFile) {
        url = URL.createObjectURL(this.videoFile);
        video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        const player = video;
        await this.videoEvent(player, 'loadeddata', controller.signal, () => { player.src = url; });
      }
      const total = video ? this.videoChoices.length : images.length;
      do {
        const completed = this.analyzedFrames();
        const start = completed > 0 ? completed - 1 : 0;
        const end = Math.min(total, start + 6);
        const snapshot = structuredClone(this.draft());
        let walkthrough = this.loadedMediaKind === 'pdf'
          ? `These are pages ${start + 1} through ${end} of an architectural PDF. Analyze them as related plans or reference images for the same house; preserve existing IDs and avoid duplicate rooms or devices.`
          : video || total > 6
          ? 'Analyze these consecutive walkthrough frames as part of the same house. Merge observations into the current layout, preserve existing IDs and avoid duplicate rooms or devices.'
          : '';
        const current = () => !this.destroyed && this.editing() && generation === this.editGeneration
          && !controller.signal.aborted && JSON.stringify(this.draft()) === JSON.stringify(snapshot);
        let revisit: { frame: number; reason: string; lookbackSeconds?: number }[] = [];
        let batch = images.slice(start, end);
        let times: number[] = [];
        if (video) {
          batch = [];
          const choices = this.videoChoices.slice(start, end);
          times = choices.map((choice) => choice.best.time);
          walkthrough += `\nThe frame timestamps in seconds, in order, are: ${choices.map((choice) => choice.best.time.toFixed(2)).join(', ')}.`;
          for (const choice of choices) batch.push(await this.videoFrame(video, choice.best.time, controller.signal));
          if (!current()) {
            if (!controller.signal.aborted) this.error.set(this.t.instant('house3d.draftChanged'));
            return false;
          }
        }
        const observations = (frameTimes: number[]) => (this.narration.get(this.loadedMediaId) ?? [])
          .filter((segment) => frameTimes.some((time) => segment.end >= time - 5 && segment.start <= time + 5));
        const apply = async (stage: 'geometry' | 'objects', frames: string[], frameTimes: number[], context: string, review: boolean) => {
          const before = structuredClone(this.draft());
          const isCurrent = () => !this.destroyed && this.editing() && generation === this.editGeneration &&
            !controller.signal.aborted && JSON.stringify(this.draft()) === JSON.stringify(before);
          this.analysisStage.set(stage);
          const result = await this.house.pass(stage, text, before, frames, this.consent(), isCurrent,
            context, frameTimes, observations(frameTimes), review);
          if (!isCurrent()) {
            if (!controller.signal.aborted && generation === this.editGeneration) this.error.set(this.t.instant('house3d.draftChanged'));
            return null;
          }
          this.history.update((history) => [...history.slice(-29), before]);
          this.draft.set(result.layout);
          return result;
        };
        if (!current()) return false;
        const geometry = await apply('geometry', batch, times, walkthrough, !!video);
        if (!geometry) return false;
        const objects = await apply('objects', batch, times, walkthrough, !!video);
        if (!objects) return false;
        revisit = [...(geometry.revisit ?? []), ...(objects.revisit ?? [])]
          .filter((request, i, all) => all.findIndex((other) => other.frame === request.frame &&
            other.lookbackSeconds === request.lookbackSeconds) === i).slice(0, 3);
        if (video && revisit.length) {
          const alternateImages: string[] = [];
          const alternateTimes: number[] = [];
          for (const request of revisit) {
            const position = start + request.frame - 1;
            const alternate = request.lookbackSeconds
              ? this.videoChoices[position - request.lookbackSeconds]?.best
              : this.videoChoices[position]?.alternative;
            if (!alternate) throw new Error(this.t.instant('house3d.noAlternateFrame'));
            alternateTimes.push(alternate.time);
            alternateImages.push(await this.videoFrame(video, alternate.time, controller.signal));
          }
          this.reviewingAlternates.set(true);
          const context = `${walkthrough}\nThese are additional frames you requested, in order, for these reasons: ${JSON.stringify(revisit.map((request) => request.reason))}. Update only where the new views provide evidence.`;
          if (!await apply('geometry', alternateImages, alternateTimes, context, false) ||
              !await apply('objects', alternateImages, alternateTimes, context, false)) return false;
          this.reviewingAlternates.set(false);
        }
        this.analyzedFrames.set(end);
      } while (this.analyzedFrames() < total);
      return true;
    } finally {
      if (video) { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    }
  }
}
