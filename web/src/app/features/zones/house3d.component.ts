import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, effect, inject, input, output, signal, viewChild } from '@angular/core';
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
import { HouseKind, HouseLayout, HouseObject, HouseRoom, House3dService } from './house3d.service';
import { HouseSceneComponent } from './house-scene.component';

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
  protected readonly kinds: HouseKind[] = ['lamp', 'outlet', 'sofa', 'bed', 'table', 'chair', 'cabinet', 'plant', 'other'];
  protected readonly draft = signal<HouseLayout>({ rooms: [] });
  protected readonly editing = signal(false);
  protected readonly selectedKey = signal('');
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  protected readonly generating = signal(false);
  protected readonly processing = signal(false);
  protected readonly recording = signal(false);
  protected readonly frames = signal<string[]>([]);
  protected readonly mediaName = signal('');
  protected readonly mediaError = signal('');
  protected readonly processingStage = signal<'camera' | 'images' | 'video' | null>(null);
  protected readonly videoProgress = signal(0);
  protected readonly cameraAvailable = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
  protected readonly message = signal('');
  protected readonly consent = signal(false);
  protected readonly aiConfig = signal<AiConfig | null>(null);
  private revision = 0;
  private destroyed = false;
  private media?: MediaStream;
  private mediaAbort?: AbortController;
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
    this.house.editing.set(true);
  }

  protected cancel(): void {
    this.editGeneration++;
    this.recordingAccepted = false;
    this.cancelMediaProcessing();
    this.stopMedia();
    this.clearSelectedMedia();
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
    this.draft.set({ rooms });
  }

  private guessKind(device: Device): HouseKind {
    const text = `${device.name} ${device.domain ?? ''} ${device.icon ?? ''}`.toLowerCase();
    if (/light|lamp|luz|lâmpada/.test(text)) return 'lamp';
    if (/outlet|socket|plug|tomada/.test(text)) return 'outlet';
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

  protected updateRoom(id: string, field: 'name' | 'zoneId' | 'x' | 'z' | 'width' | 'depth', value: string): void {
    const next = structuredClone(this.draft());
    const room = next.rooms.find((entry) => entry.id === id);
    if (!room) return;
    if (field === 'name' || field === 'zoneId') room[field] = value;
    else room[field] = Number(value);
    this.draft.set(next);
  }

  protected updateObject(roomId: string, id: string, field: 'kind' | 'assetQuery' | 'deviceKey' | 'x' | 'z' | 'rotation', value: string): void {
    const next = structuredClone(this.draft());
    const object = next.rooms.find((room) => room.id === roomId)?.objects.find((item) => item.id === id);
    if (!object) return;
    if (field === 'kind') {
      if (!this.kinds.includes(value as HouseKind)) return;
      object.kind = value as HouseKind;
      object.assetQuery = '';
    } else if (field === 'deviceKey' || field === 'assetQuery') object[field] = value;
    else object[field] = Number(value);
    this.draft.set(next);
  }

  protected addRoom(): void {
    const zone = this.zones()[0];
    this.draft.update((layout) => ({ rooms: [...layout.rooms, {
      id: this.nextId('room'), zoneId: zone?.id ?? '', name: zone?.name ?? this.t.instant('house3d.newRoom'), x: 0, z: 0, width: 4, depth: 4, objects: [],
    }] }));
  }

  protected removeRoom(id: string): void {
    this.draft.update((layout) => ({ rooms: layout.rooms.filter((room) => room.id !== id) }));
  }

  protected addObject(roomId: string): void {
    const next = structuredClone(this.draft());
    next.rooms.find((room) => room.id === roomId)?.objects.push({ id: this.nextId('item'), kind: 'other', x: 0, z: 0, rotation: 0 });
    this.draft.set(next);
  }

  protected removeObject(roomId: string, id: string): void {
    const next = structuredClone(this.draft());
    const room = next.rooms.find((entry) => entry.id === roomId);
    if (room) room.objects = room.objects.filter((object) => object.id !== id);
    this.draft.set(next);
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
    this.clearSelectedMedia();
    try {
      if (files.length > 6 || files.some((file) => file.size > 60 * 1024 * 1024)) throw new Error(this.t.instant('house3d.mediaLimit'));
      const video = files.find((file) => this.mediaType(file, 'video'));
      if (video && files.length !== 1) throw new Error(this.t.instant('house3d.mediaChoice'));
      if (!video && !files.every((file) => this.mediaType(file, 'image'))) throw new Error(this.t.instant('house3d.mediaFormat'));
      await this.processMedia(video ? [video] : files, video ? 'video' : 'images', video?.name ?? files.map((file) => file.name).join(', '));
    } catch (error) {
      if (!this.destroyed) this.mediaError.set(error instanceof Error ? error.message : this.t.instant('house3d.mediaError'));
    }
  }

  private mediaType(file: File, type: 'video' | 'image'): boolean {
    if (file.type.startsWith(`${type}/`)) return true;
    if (file.type && file.type !== 'application/octet-stream') return false;
    return type === 'video' ? /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(file.name)
      : /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name);
  }

  protected clearSelectedMedia(): void {
    this.frames.set([]);
    this.mediaName.set('');
    this.consent.set(false);
  }

  protected cancelMediaProcessing(): void {
    this.mediaAbort?.abort();
    this.mediaAbort = undefined;
    this.processing.set(false);
    this.processingStage.set(null);
    this.videoProgress.set(0);
  }

  private async processMedia(files: Blob[], type: 'video' | 'images', name: string): Promise<void> {
    const controller = new AbortController();
    const generation = this.editGeneration;
    this.mediaAbort = controller;
    this.processing.set(true);
    this.processingStage.set(type);
    this.videoProgress.set(0);
    this.mediaError.set('');
    this.clearSelectedMedia();
    try {
      const frames = type === 'video'
        ? await this.videoFrames(files[0], controller.signal)
        : await Promise.all(files.map((file) => this.imageFrame(file)));
      if (!this.destroyed && generation === this.editGeneration && !controller.signal.aborted) {
        this.frames.set(frames);
        this.mediaName.set(name);
      }
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration && !controller.signal.aborted) {
        this.mediaError.set(type === 'video' ? this.t.instant('house3d.videoError') : this.t.instant('house3d.mediaError'));
      }
    } finally {
      if (this.mediaAbort === controller) this.cancelMediaProcessing();
    }
  }

  private async imageFrame(file: Blob): Promise<string> {
    const bitmap = await createImageBitmap(file);
    try { return this.frame(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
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

  private async videoFrames(file: Blob, signal: AbortSignal): Promise<string[]> {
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
      const frames: string[] = [];
      for (let i = 1; i <= 6; i++) {
        const target = duration * i / 7;
        if (Math.abs(video.currentTime - target) > 0.001) {
          await this.videoEvent(video, 'seeked', signal, () => { video.currentTime = target; });
        }
        frames.push(this.frame(video, video.videoWidth, video.videoHeight));
        if (!signal.aborted) this.videoProgress.set(i);
      }
      return frames;
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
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
        if (total > 60 * 1024 * 1024) {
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
        void this.processMedia([new Blob(parts, { type: recorder.mimeType || 'video/webm' })], 'video', this.t.instant('house3d.recordedVideo'));
      };
      recorder.start(1000);
      this.recording.set(true);
      setTimeout(() => {
        const preview = this.preview()?.nativeElement;
        if (preview && this.recorder === recorder) { preview.srcObject = media; void preview.play(); }
      });
      this.recordingTimer = setTimeout(() => this.finishRecording(), 60000);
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
    if ((!text && !this.frames().length) || this.generating() || this.processing()) return;
    this.generating.set(true);
    this.error.set('');
    const snapshot = structuredClone(this.draft());
    const generation = this.editGeneration;
    try {
      const proposal = await this.house.propose(text, snapshot, this.frames(), this.consent(),
        () => !this.destroyed && this.editing() && generation === this.editGeneration
          && JSON.stringify(this.draft()) === JSON.stringify(snapshot));
      if (this.destroyed || !this.editing() || generation !== this.editGeneration) return;
      if (JSON.stringify(this.draft()) !== JSON.stringify(snapshot)) {
        this.error.set(this.t.instant('house3d.draftChanged'));
        return;
      }
      this.draft.set(proposal);
      this.message.set('');
      this.clearSelectedMedia();
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) this.error.set(this.house.failure(error));
    } finally { if (!this.destroyed && generation === this.editGeneration) this.generating.set(false); }
  }
}
