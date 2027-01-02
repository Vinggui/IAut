import { OverlayContainer } from '@angular/cdk/overlay';
import { HttpClient } from '@angular/common/http';
import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { isDemo } from '../../core/demo';
import { DeviceStore } from '../../core/device-store';
import { AiConfig, Device, Zone } from '../../core/models';
import { AuthService } from '../../service/auth.service';
import { DeviceCardComponent } from '../devices/device-card.component';
import { CardCommand } from '../devices/device-controls.component';
import { changeKind, clampScale, drawingsOf, houseElevation, houseSize, unscaledSize } from './house-drawing';
import { HouseAgentNote, HouseKind, HouseLayout, HouseMedia, HouseMediaKind, HouseMove, HouseResize, HouseRelayStatus, HouseNarration, HouseObject, HouseRoom, HouseScanRef, HouseScanScope, HouseSelection, HouseTask, House3dService } from './house3d.service';
import { houseDeviceState } from './house-effects';
import type { HouseDeviceState } from './house-effects';
import { HouseSceneComponent } from './house-scene.component';
import { bundleHouseScans, disposeHouseScan, loadHouseScan } from './house-scan';
import type { PlacedScan } from './house-scan';
import { asidePlacement, connectScan, houseWalls, moveScan, overlappingRooms, roomNameFromFile, scanRooms, turnWall, wallPosition, withScanRooms } from './house-placement';
import type { HouseConnection, HousePlacement, HouseWall } from './house-placement';
import { HouseScanLab } from './house-scan-lab';
import type { HouseAgentImage } from './house-scan-lab';
import { AiModelsService } from '../../core/ai-models.service';

interface ConnectionPanel {
  scanId: string;
  loading: boolean;
  options: HouseConnection[];
  chosen: number;
  question: string;
  error: string;
  note: string;
  /** Manual choice; walls are named as they currently appear in the 2D plan. */
  roomId: string;
  wall: HouseWall;
  newRoomId: string;
  newWall: HouseWall;
}

interface VideoFrameChoice {
  best: { time: number; score: number };
  alternative?: { time: number; score: number };
}

@Component({
  selector: 'app-house3d',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, FormsModule, MatButtonModule, MatCardModule, MatCheckboxModule, MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule,
    TranslateModule, DeviceCardComponent, HouseSceneComponent],
  templateUrl: './house3d.component.html',
  styleUrl: './house3d.component.scss',
  host: { '(document:fullscreenchange)': 'fullscreenChanged()', '(document:keydown.escape)': '$event.defaultPrevented || closeOverlay()', '(document:keydown)': 'shortcut($event)' },
})
export class House3dComponent implements OnDestroy {
  readonly zones = input.required<Zone[]>();
  readonly zonesCreated = output<Zone[]>();
  /** The website's demo shows the illustration only. */
  protected readonly isDemo = isDemo;
  protected readonly house = inject(House3dService);
  protected readonly auth = inject(AuthService);
  protected readonly devices = inject(DeviceStore);
  protected readonly models = inject(AiModelsService);
  private readonly http = inject(HttpClient);
  private readonly t = inject(TranslateService);
  private readonly preview = viewChild<ElementRef<HTMLVideoElement>>('preview');
  protected readonly kinds: HouseKind[] = ['lamp', 'bulb', 'garage-door', 'ac', 'outlet', 'switch', 'fan', 'sofa', 'bed', 'table', 'chair', 'cabinet', 'bookshelf', 'plant', 'window', 'door', 'other'];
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
  protected readonly handles = signal<'move' | 'resize'>('move');
  protected readonly position = computed(() => {
    const item = this.selectedObject();
    const round = (value: number) => Math.round(value * 100) / 100;
    return { x: round(item?.x ?? 0), elevation: round(item ? houseElevation(item) : 0), z: round(item?.z ?? 0) };
  });
  /** Width, height and depth in centimeters. */
  protected readonly sizes = computed(() => {
    const item = this.selectedObject();
    return item ? houseSize(item).map((value) => Math.round(value * 1000) / 10) : [0, 0, 0];
  });
  protected readonly scalePercent = computed(() => Math.round(Math.cbrt((this.selectedObject()?.scale ?? [1, 1, 1]).reduce((a, b) => a * b)) * 1000) / 10);
  protected readonly drawings = computed(() => drawingsOf(this.selectedObject()?.kind ?? 'other'));
  /** Devices this person can use; their objects are highlighted. Device updates must not rebuild the scene. */
  protected readonly linkedDevices = computed<ReadonlySet<string>>(() => {
    const available = new Set(this.devices.devices().map((device) => device.key));
    return new Set(this.draft().rooms.flatMap((room) => room.objects.flatMap(({ deviceKey }) => deviceKey && available.has(deviceKey) ? [deviceKey] : [])));
  }, { equal: (a, b) => a.size === b.size && [...a].every((key) => b.has(key)) });
  /** Only changes the house shows count as changes; sensors report all the time. */
  protected readonly deviceStates = computed<ReadonlyMap<string, HouseDeviceState>>(() => new Map(
    this.devices.devices().filter((device) => this.linkedDevices().has(device.key)).map((device) => [device.key, houseDeviceState(device)])),
  { equal: (a, b) => a.size === b.size && [...a].every(([key, state]) => {
    const other = b.get(key);
    return !!other && (Object.keys(state) as (keyof HouseDeviceState)[]).every((name) => state[name] === other[name]);
  }) });
  private readonly viewer = viewChild<ElementRef<HTMLElement>>('viewer');
  protected readonly fullscreen = signal(false);
  protected readonly history = signal<HouseLayout[]>([]);
  protected readonly undone = signal<HouseLayout[]>([]);
  protected readonly copied = signal<(HouseSelection & { item: HouseObject }) | null>(null);
  private readonly scanBlobs = signal<Record<string, Blob>>({});
  protected readonly scans = computed(() => this.draft().scans ?? []);
  protected readonly placedScans = computed<PlacedScan[]>(() => this.scans().flatMap(({ id, x, z, rotation }) => {
    const file = this.scanBlobs()[id];
    return file ? [{ file, x, z, rotation }] : [];
  }), { equal: (a, b) => a.length === b.length && a.every((scan, i) => scan.file === b[i].file && scan.x === b[i].x && scan.z === b[i].z && scan.rotation === b[i].rotation) });
  protected readonly uploadScope = signal<HouseScanScope>('room');
  protected readonly walls = houseWalls;
  /** The scan to analyze; empty means every scan without an illustration. */
  protected readonly analysisTarget = signal('');
  protected readonly connection = signal<ConnectionPanel | null>(null);
  private connectionQueue: string[] = [];
  protected readonly showScan = signal(false);
  protected readonly planView = signal(false);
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
  protected readonly processingStage = signal<'camera' | 'images' | 'video' | 'pdf' | 'scan' | 'upload' | 'download' | 'delete' | null>(null);
  protected readonly uploadPercent = signal(0);
  protected readonly mediaItems = signal<HouseMedia[]>([]);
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
  /** Reasoning steps; each may inspect the scan several times. */
  protected readonly depths = [{ name: 'quick', steps: 4 }, { name: 'standard', steps: 8 }, { name: 'thorough', steps: 14 }] as const;
  protected readonly maxSteps = signal(8);
  protected readonly startOver = signal(false);
  protected readonly agentProgress = signal<{ task: HouseTask; step: number; total: number; survey?: number; tools: string[]; thoughts: string[] } | null>(null);
  protected readonly agentSummary = signal('');
  protected readonly photos = signal<string[]>([]);
  protected readonly photoRoom = signal('');
  protected readonly photoNote = signal('');
  protected readonly photoError = signal('');
  protected readonly external = computed(() => this.aiConfig()?.mode === 'external' || !!this.models.houseStep()?.external || this.relaying());
  /** Passthrough: an external agent works on the scan file itself. Never remembered, because it uploads the file. */
  protected readonly relayChosen = signal(false);
  protected readonly relayConsent = signal(false);
  protected readonly relayProgress = signal<HouseRelayStatus | null>(null);
  protected readonly relaying = computed(() => (!!this.models.house()?.externalAgent || this.relayChosen() && !!this.models.house()?.agent) && !!this.scans().length);
  /** Agreeing to upload the scan includes everything the regular analysis sends. */
  private readonly approved = computed(() => this.relaying() ? this.relayConsent() : this.consent());
  protected readonly aiReady = computed(() => !!this.aiConfig() && this.aiConfig()?.mode !== 'disabled' && (!this.external() || this.approved()));
  private revision = 0;
  private destroyed = false;
  private media?: MediaStream;
  private mediaAbort?: AbortController;
  private analysisAbort?: AbortController;
  private videoFile?: Blob;
  private loadedMediaId = '';
  private loadedMediaKind?: HouseMediaKind;
  private readonly scanRequests = new Set<string>();
  private readonly completedMedia = new Set<string>();
  private readonly narration = new Map<string, HouseNarration[]>();
  private videoChoices: VideoFrameChoice[] = [];
  private recorder?: MediaRecorder;
  private recordingTimer?: ReturnType<typeof setTimeout>;
  private editGeneration = 0;
  private recordingAccepted = false;
  private identity = '';

  constructor() {
    effect(() => { if (!this.viewer()) this.fullscreen.set(false); });
    const overlays = inject(OverlayContainer);
    effect((onCleanup) => {
      const viewer = this.viewer()?.nativeElement;
      if (!viewer || !this.fullscreen()) return;
      // In full screen only the viewer's own content shows, so dialogs have to open inside it.
      viewer.append(overlays.getContainerElement());
      onCleanup(() => document.body.append(overlays.getContainerElement()));
    });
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
      if (this.identity !== identity) {
        this.scanRequests.clear();
        this.scanBlobs.set({});
      }
      this.identity = identity;
      this.aiConfig.set(null);
      if (admin) {
        void firstValueFrom(this.http.get<AiConfig>('/api/v1/ai/config')).then(
          (config) => { if (!this.destroyed && this.identity === identity) this.aiConfig.set(config); },
          (error: unknown) => { if (!this.destroyed && this.identity === identity) this.error.set(this.house.failure(error)); },
        );
      }
    });
    effect(() => {
      const ids = this.scans().map((scan) => scan.id);
      const identity = `${this.auth.activeSystem()?.id ?? ''}:${this.auth.user()?.id ?? ''}`;
      if (!this.auth.isAdmin()) return;
      if (!ids.length) this.showScan.set(false);
      for (const id of ids) {
        if (this.scanRequests.has(id)) continue;
        this.scanRequests.add(id);
        void this.fetchScan(id).then(
          (blob) => {
            if (this.destroyed || this.identity !== identity) return;
            this.scanBlobs.update((blobs) => ({ ...blobs, [id]: blob }));
            if (!this.draft().rooms.length) this.showScan.set(true);
          },
          (error: unknown) => {
            if (this.destroyed || this.identity !== identity) return;
            this.scanRequests.delete(id);
            (this.editing() ? this.mediaError : this.error).set(this.house.failure(error));
          },
        );
      }
    });
  }

  private fetchScan(id: string): Promise<Blob> {
    const cached = this.scanBlobs()[id];
    return cached ? Promise.resolve(cached)
      : this.house.media({ id, name: '', kind: 'scan', contentType: 'application/octet-stream', size: 0, createdAt: '' });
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

  protected async toggleFullscreen(): Promise<void> {
    const viewer = this.viewer()?.nativeElement;
    if (!viewer) return;
    if (document.fullscreenElement === viewer) return document.exitFullscreen();
    if (this.fullscreen()) return this.closeOverlay();
    try {
      await viewer.requestFullscreen();
    } catch {
      // iPhones only allow videos in full screen; cover the page instead.
      viewer.setAttribute('popover', 'manual');
      viewer.showPopover?.();
      this.fullscreen.set(true);
    }
  }

  protected fullscreenChanged(): void {
    const viewer = this.viewer()?.nativeElement;
    this.fullscreen.set(!!viewer && document.fullscreenElement === viewer);
  }

  protected closeOverlay(): void {
    const viewer = this.viewer()?.nativeElement;
    if (!viewer?.hasAttribute('popover')) return;
    viewer.removeAttribute('popover');
    this.fullscreen.set(false);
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
    this.undone.set([]);
    this.selection.set(null);
    this.canvasEditing.set(false);
    this.agentSummary.set('');
    this.house.editing.set(true);
    void this.models.load();
    void this.loadMedia(this.editGeneration);
  }

  protected async loadMedia(generation = this.editGeneration): Promise<void> {
    this.mediaLoading.set(true);
    this.mediaLoadFailed.set(false);
    this.mediaError.set('');
    try {
      const items = await this.house.listMedia();
      if (this.destroyed || generation !== this.editGeneration) return;
      const scans = items.filter((item) => item.kind === 'scan');
      this.mediaItems.set(scans);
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
    this.closeConnection(true);
    this.analysisTarget.set('');
    this.mediaLoading.set(false);
    this.mediaLoadFailed.set(false);
    this.completedMedia.clear();
    this.narration.clear();
    this.history.set([]);
    this.undone.set([]);
    this.selection.set(null);
    this.canvasEditing.set(false);
    this.analysisStage.set(null);
    this.agentProgress.set(null);
    this.photos.set([]);
    this.photoNote.set('');
    this.photoError.set('');
    this.startOver.set(false);
    this.message.set('');
    this.consent.set(false);
    this.chooseRelay(false);
    this.relayProgress.set(null);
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
    this.changeDraft({ ...this.draft(), rooms });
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
    this.remember(structuredClone(this.draft()));
    this.draft.set(next);
    this.completedMedia.clear();
    this.analyzedFrames.set(0);
  }

  protected undo(): void {
    if (this.generating() || !this.history().length) return;
    const current = this.draft();
    this.undone.update((undone) => [...undone, current]);
    this.restore(this.history().at(-1)!);
    this.history.update((history) => history.slice(0, -1));
  }

  protected redo(): void {
    if (this.generating() || !this.undone().length) return;
    const current = this.draft();
    this.history.update((history) => [...history, current]);
    this.restore(this.undone().at(-1)!);
    this.undone.update((undone) => undone.slice(0, -1));
  }

  private restore(layout: HouseLayout): void {
    this.draft.set(layout);
    if (!this.selectedObject()) this.selection.set(null);
    this.completedMedia.clear();
    this.analyzedFrames.set(0);
  }

  /** Call before a change, which also ends what could be done again. */
  private remember(before: HouseLayout): void {
    this.history.update((history) => [...history.slice(-29), before]);
    this.undone.set([]);
  }

  protected copyObject(): void {
    const selection = this.selection(), item = this.selectedObject();
    if (selection && item) this.copied.set({ ...selection, item: structuredClone(item) });
  }

  /** Adds the copied object next to the last one, in the room of the selected object. */
  protected pasteObject(): void {
    const copied = this.copied();
    if (!copied || this.generating()) return;
    const next = structuredClone(this.draft());
    const room = next.rooms.find(({ id }) => id === this.selection()?.roomId) ?? next.rooms.find(({ id }) => id === copied.roomId) ?? next.rooms[0];
    if (!room) return;
    if (next.rooms.reduce((count, { objects }) => count + objects.length, 0) >= 400) {
      this.error.set(this.t.instant('house3d.layoutLimit'));
      return;
    }
    const beside = (value: number, size: number) => value + 0.3 <= size / 2 ? value + 0.3 : Math.max(-size / 2, Math.min(size / 2, value - 0.3));
    const item: HouseObject = { ...structuredClone(copied.item), id: this.nextId('item'), x: beside(copied.item.x, room.width), z: beside(copied.item.z, room.depth) };
    // A device belongs to one thing in the house; the copy is another one.
    delete item.deviceKey;
    room.objects.push(item);
    this.changeDraft(next);
    this.selection.set({ roomId: room.id, id: item.id });
    this.copied.set({ roomId: room.id, id: item.id, item: structuredClone(item) });
  }

  protected shortcut(event: KeyboardEvent): void {
    if (!this.editing() || !(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
    const key = event.key.toLowerCase();
    const target = event.target as HTMLElement;
    if (target.closest?.('mat-dialog-container')) return;
    const typing = target.isContentEditable || target.matches?.('textarea, input:not([type=radio], [type=checkbox], [type=color], [type=range], [type=file])');
    // The fields with coordinates and sizes only hold what the picture shows, so undoing there means the same.
    const coordinates = typing && target.matches('.selected-tools input');
    if (key === 'z' || key === 'y' && !event.shiftKey) {
      if (typing && !coordinates) return;
      const step = () => key === 'y' || event.shiftKey ? this.redo() : this.undo();
      if (coordinates) {
        // What was typed counts as a change. The field must show it before it can show the undone value.
        target.blur();
        setTimeout(step);
      } else step();
    } else if (this.canvasEditing() && !typing && !event.shiftKey && key === 'c' && this.selectedObject()) {
      if (!window.getSelection()?.isCollapsed) return;
      this.copyObject();
    } else if (this.canvasEditing() && !typing && !event.shiftKey && key === 'v' && this.copied()) {
      this.pasteObject();
    } else return;
    event.preventDefault();
  }

  protected moveObject(move: HouseMove): void {
    if (this.generating()) return;
    const next = structuredClone(this.draft());
    const room = next.rooms.find((room) => room.id === move.roomId);
    const object = room?.objects.find((item) => item.id === move.id);
    if (!room || !object || !Number.isFinite(move.x) || !Number.isFinite(move.z)) return;
    object.x = Math.max(-room.width / 2, Math.min(room.width / 2, move.x));
    object.z = Math.max(-room.depth / 2, Math.min(room.depth / 2, move.z));
    if (move.elevation !== undefined) object.elevation = Math.max(0, Math.min(10, Math.round(move.elevation * 1000) / 1000));
    this.changeDraft(next);
  }

  protected nudge(x: number, z: number): void {
    const selection = this.selection(), object = this.selectedObject();
    if (selection && object) this.moveObject({ ...selection, x: object.x + x, z: object.z + z });
  }

  /** Typed coordinates, in meters from the room's center and its floor. */
  protected placeObject(axis: 'x' | 'z' | 'elevation', field: HTMLInputElement): void {
    const selection = this.selection(), object = this.selectedObject();
    const value = field.valueAsNumber;
    if (selection && object && Number.isFinite(value)) this.moveObject({ ...selection, x: object.x, z: object.z, [axis]: value });
    this.showTyped(field, () => this.position()[axis]);
  }

  protected resizeObject({ roomId, id, scale }: HouseResize): void {
    if (this.generating()) return;
    const next = structuredClone(this.draft());
    const object = next.rooms.find((room) => room.id === roomId)?.objects.find((item) => item.id === id);
    if (!object || !scale.every(Number.isFinite)) return;
    object.scale = clampScale(scale);
    if (object.scale.every((value) => value === 1)) delete object.scale;
    this.changeDraft(next);
  }

  /** Scales all directions together, or stretches one to a size in centimeters. */
  protected typeSize(axis: number | 'all', field: HTMLInputElement): void {
    const selection = this.selection(), object = this.selectedObject();
    const value = field.valueAsNumber;
    if (selection && object && value > 0) {
      const before = object.scale ?? [1, 1, 1];
      const size = unscaledSize(object);
      const scale = before.map((current, i) => axis === 'all' ? current * value / this.scalePercent() : axis === i ? value / 100 / size[i] : current);
      this.resizeObject({ ...selection, scale: scale as HouseResize['scale'] });
    }
    this.showTyped(field, () => axis === 'all' ? this.scalePercent() : this.sizes()[axis]);
  }

  /** A value that was refused or limited must not stay in its field. */
  private showTyped(field: HTMLInputElement, value: () => number): void {
    field.value = String(value());
  }

  protected useDrawing(id: string): void {
    this.editSelected((object) => {
      if (id) object.drawing = id;
      else delete object.drawing;
    });
  }

  private editSelected(change: (object: HouseObject) => void): void {
    const selection = this.selection();
    if (this.generating() || !selection) return;
    const next = structuredClone(this.draft());
    const object = next.rooms.find((room) => room.id === selection.roomId)?.objects.find((item) => item.id === selection.id);
    if (!object) return;
    change(object);
    this.changeDraft(next);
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
      changeKind(object, kind);
    } else if (field === 'color') {
      // Recolor the pieces that carried the object's main color; keep accents such as pillows.
      const main = object.color?.toLowerCase();
      const parts = object.parts ?? [];
      const matching = parts.filter((part) => !part.color || part.color.toLowerCase() === main);
      for (const part of matching.length ? matching : parts) part.color = value;
      object.color = value;
    } else if (field === 'rotation') object.rotation = Number(value);
    else object[field] = value;
    this.changeDraft(next);
  }

  protected addRoom(): void {
    const zone = this.zones()[0];
    this.changeDraft({ ...this.draft(), rooms: [...this.draft().rooms, {
      id: this.nextId('room'), zoneId: zone?.id ?? '', name: zone?.name ?? this.t.instant('house3d.newRoom'), x: 0, z: 0, width: 4, depth: 4, objects: [],
    }] });
  }

  protected addObject(roomId: string): void {
    const next = structuredClone(this.draft());
    next.rooms.find((room) => room.id === roomId)?.objects.push({ id: this.nextId('item'), kind: 'other', drawing: 'other', x: 0, z: 0, rotation: 0 });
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
    const generation = this.editGeneration;
    this.processing.set(true);
    this.processingStage.set('scan');
    try {
      const scans = await bundleHouseScans(files);
      for (const { file } of scans) disposeHouseScan(await loadHouseScan(file));
      if (this.destroyed || generation !== this.editGeneration) return;
      await this.uploadMedia(scans.map(({ file, name }) => ({ file, name, kind: 'scan' as const })));
      const missing = scans.flatMap((scan) => scan.missing);
      if (missing.length && !this.destroyed && generation === this.editGeneration) {
        this.mediaError.set(this.t.instant('house3d.missingTextures', { names: missing.slice(0, 5).join(', ') }));
      }
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) this.mediaError.set(this.house.failure(error));
    } finally {
      if (!this.destroyed && generation === this.editGeneration) {
        this.processing.set(false);
        this.processingStage.set(null);
      }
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
        if (kind === 'scan') this.addScan(item, file);
        else first ??= { item, file };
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

  private addScan(item: HouseMedia, file?: Blob): void {
    if (this.scans().some((scan) => scan.id === item.id)) return;
    if (file) {
      this.scanRequests.add(item.id);
      this.scanBlobs.update((blobs) => ({ ...blobs, [item.id]: file }));
    }
    const rooms = this.draft().rooms;
    // Provisional spot beside the house until the scan's rooms are known.
    const taken = [...rooms.map((room) => room.x + room.width / 2), ...this.scans().map((scan) => scan.x)];
    const x = taken.length ? Math.max(...taken) + 8 : 0;
    const scan: HouseScanRef = { id: item.id, name: item.name, scope: this.uploadScope(), x: Math.min(150, x), z: 0, rotation: 0, ...(rooms.length ? { aside: true } : {}) };
    this.changeDraft({ ...this.draft(), scans: [...this.scans(), scan] });
    this.canvasEditing.set(false);
    this.selection.set(null);
    this.selectedKey.set('');
    this.showScan.set(true);
  }

  protected inHouse(id: string): boolean {
    return this.scans().some((scan) => scan.id === id);
  }

  protected illustrated(id: string): boolean {
    return this.draft().rooms.some((room) => room.scanId === id);
  }

  protected canConnect(id: string): boolean {
    return this.illustrated(id) && this.draft().rooms.some((room) => room.scanId !== id);
  }

  protected analysisTargets(): HouseScanRef[] {
    const scans = this.scans();
    const chosen = scans.find((scan) => scan.id === this.analysisTarget());
    if (chosen) return [chosen];
    const fresh = scans.filter((scan) => !this.illustrated(scan.id));
    return fresh.length || scans.length !== 1 ? fresh : scans;
  }

  protected pickModel(id: string): void {
    // Consent was given for a specific destination.
    if (id !== this.models.house()?.id) {
      this.consent.set(false);
      this.chooseRelay(false);
    }
    this.models.pick('house', id);
  }

  protected chooseRelay(chosen: boolean): void {
    this.relayChosen.set(chosen);
    this.relayConsent.set(false);
  }

  protected minutes(seconds: number): number { return Math.floor(seconds / 60); }

  protected agentName(): string {
    const model = this.models.house();
    if (model?.externalAgent) return this.t.instant(`agent.${model.externalAgent}.name`);
    return model?.agent === 'anthropic' ? 'Anthropic (Claude)' : 'OpenAI';
  }

  protected selectMedia(id: string, selected: boolean): void {
    const item = this.mediaItems().find((entry) => entry.id === id);
    if (selected && item) this.addScan(item);
    else if (!selected) {
      if (this.connection()?.scanId === id) this.closeConnection();
      // Its rooms stay where they are, without the link to the scan.
      this.changeDraft({
        ...this.draft(), scans: this.scans().filter((scan) => scan.id !== id),
        rooms: this.draft().rooms.map((room) => {
          if (room.scanId !== id) return room;
          const { scanId: _, ...rest } = room;
          return rest;
        }),
      });
    }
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
      if (this.inHouse(item.id)) this.selectMedia(item.id, false);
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
    const targets = this.analysisTargets();
    if ((!text && !targets.length) || this.generating() || this.processing()) return;
    const generation = this.editGeneration;
    if (!targets.length) {
      if (!this.scans().length) await this.runTask('refine', text, () => this.message.set(''));
      return;
    }
    const finished: string[] = [];
    const relay = this.relaying();
    await this.exclusive(async (controller) => {
      for (const { id } of targets) {
        const scan = this.scans().find((entry) => entry.id === id);
        if (!scan || !await (relay ? this.runRelay(scan, text, generation, controller) : this.runAgent('scan', text, generation, controller, [], '', scan))) return;
        finished.push(id);
      }
      this.message.set('');
      this.startOver.set(false);
      this.analysisTarget.set('');
    });
    if (this.destroyed || generation !== this.editGeneration) return;
    this.connectionQueue = finished.filter((id) => this.canConnect(id) && this.scans().find((scan) => scan.id === id)?.aside);
    this.nextConnection();
  }

  protected refine(): Promise<void> {
    const text = this.message().trim();
    return text ? this.runTask('refine', text, () => this.message.set('')) : Promise.resolve();
  }

  protected async choosePhotos(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    const generation = this.editGeneration;
    this.photoError.set('');
    try {
      if (files.length + this.photos().length > 3) throw new Error(this.t.instant('house3d.photoLimit'));
      const photos = await Promise.all(files.map((file) => this.imageFrame(file)));
      if (!this.destroyed && generation === this.editGeneration) this.photos.update((current) => [...current, ...photos].slice(0, 3));
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration) {
        const limit = this.t.instant('house3d.photoLimit');
        this.photoError.set(error instanceof Error && error.message === limit ? limit : this.t.instant('house3d.mediaError'));
      }
    }
  }

  protected removePhoto(index: number): void {
    this.photos.update((photos) => photos.filter((_, i) => i !== index));
  }

  protected selectedPhotoRoom(): string {
    const rooms = this.draft().rooms;
    return rooms.find((room) => room.id === this.photoRoom())?.id ?? (rooms.length === 1 ? rooms[0].id : '');
  }

  protected addFromPhotos(): Promise<void> {
    const roomId = this.selectedPhotoRoom();
    if (!roomId || !this.photos().length) return Promise.resolve();
    return this.runTask('photo', this.photoNote().trim(), () => { this.photos.set([]); this.photoNote.set(''); }, this.photos(), roomId);
  }

  protected scanName(id: string): string {
    return this.draft().rooms.filter((room) => room.scanId === id).map((room) => room.name).join(', ') ||
      this.scans().find((scan) => scan.id === id)?.name || id;
  }

  protected otherRooms(scanId: string): HouseRoom[] {
    return this.draft().rooms.filter((room) => room.scanId !== scanId);
  }

  protected ownRooms(scanId: string): HouseRoom[] {
    return this.draft().rooms.filter((room) => room.scanId === scanId);
  }

  protected overlaps(scanId: string): string {
    return overlappingRooms(this.draft(), scanId).join(', ');
  }

  private nextConnection(): void {
    const id = this.connectionQueue.shift();
    if (id && this.canConnect(id)) this.openConnection(id, true);
  }

  protected openConnection(scanId: string, suggest = false): void {
    const existing = this.otherRooms(scanId)[0], added = this.ownRooms(scanId)[0];
    if (!existing || !added) return;
    this.connection.set({ scanId, loading: false, options: [], chosen: -1, question: '', error: '', note: '',
      roomId: existing.id, wall: 'east', newRoomId: added.id, newWall: 'west' });
    this.canvasEditing.set(false);
    this.showScan.set(false);
    this.planView.set(true);
    if (suggest && this.aiReady()) void this.suggestConnection();
  }

  protected updateConnection(change: Partial<ConnectionPanel>): void {
    this.connection.update((panel) => panel && { ...panel, ...change });
  }

  protected closeConnection(all = false): void {
    this.connection.set(null);
    if (all) this.connectionQueue = [];
    else this.nextConnection();
  }

  /** Asks AI where the new part belongs, showing it both sides; the user always has the last word. */
  protected async suggestConnection(): Promise<void> {
    const panel = this.connection();
    const scan = this.scans().find((entry) => entry.id === panel?.scanId);
    if (!panel || !scan) return;
    const generation = this.editGeneration;
    this.updateConnection({ loading: true, error: '', question: '' });
    await this.exclusive(async (controller) => {
      const current = () => !this.destroyed && generation === this.editGeneration && !controller.signal.aborted && this.connection()?.scanId === scan.id;
      const house: HouseLayout = { rooms: this.otherRooms(scan.id).map(({ scanId: _, ...room }) => room) };
      const added: HouseLayout = { rooms: scanRooms(this.draft(), scan).map(({ scanId: _, ...room }) => room) };
      const images: HouseAgentImage[] = [];
      const study = async (sources: PlacedScan[], label: string, pick: (lab: HouseScanLab) => HouseAgentImage[]) => {
        const lab = await HouseScanLab.create(sources);
        try { images.push(...pick(lab).map((image) => ({ ...image, label: `${label}: ${image.label}` }))); } finally { lab.dispose(); }
      };
      try {
        const placed: PlacedScan[] = [];
        for (const { id, x, z, rotation } of this.scans()) {
          if (id !== scan.id && this.illustrated(id)) placed.push({ file: await this.fetchScan(id), x, z, rotation });
        }
        await study(placed, 'EXISTING HOUSE', (lab) => lab.compare(house).images);
        await study([{ file: await this.fetchScan(scan.id), x: 0, z: 0, rotation: 0 }], 'NEW PART in its own coordinates', (lab) => lab.overview().lasting);
        if (!current()) return;
        const reply = await this.house.connect(this.connection()!.note.trim(), house, added, images, this.approved(), current, controller.signal);
        if (!current()) return;
        this.updateConnection({ options: reply.options, question: reply.question, chosen: -1 });
        if (reply.options.length && (reply.options[0].confidence ?? 0) >= 0.5) this.chooseConnection(0);
      } catch (error) {
        if (current()) this.updateConnection({ error: this.house.failure(error) });
      }
    });
    if (!this.destroyed && generation === this.editGeneration) this.updateConnection({ loading: false });
  }

  protected chooseConnection(index: number): void {
    const option = this.connection()?.options[index];
    if (option && this.applyConnection(option)) this.updateConnection({ chosen: index });
  }

  protected connectManually(): void {
    const panel = this.connection();
    const scan = this.scans().find((entry) => entry.id === panel?.scanId);
    const existing = this.draft().rooms.find((room) => room.id === panel?.roomId);
    if (!panel || !scan || !existing) return;
    const added = scanRooms(this.draft(), scan).find((room) => room.id === panel.newRoomId);
    if (!added) return;
    // The plan shows the room as currently turned; connections use the scan's own walls.
    const newWall = turnWall(panel.newWall, -scan.rotation);
    if (this.applyConnection({ roomId: existing.id, wall: panel.wall, at: wallPosition(existing, panel.wall),
      newRoomId: added.id, newWall, newAt: wallPosition(added, newWall) })) {
      const turned = this.scans().find((entry) => entry.id === scan.id)!;
      this.updateConnection({ chosen: -1, newWall: turnWall(newWall, turned.rotation) });
    }
  }

  private applyConnection(connection: HouseConnection): boolean {
    const scan = this.scans().find((entry) => entry.id === this.connection()?.scanId);
    const existing = this.draft().rooms.find((room) => room.id === connection.roomId);
    const added = scan && scanRooms(this.draft(), scan).find((room) => room.id === connection.newRoomId);
    if (!scan || !existing || !added) return false;
    this.changeDraft(moveScan(this.draft(), scan, connectScan(existing, added, connection)));
    return true;
  }

  protected keepAside(): void {
    const scan = this.scans().find((entry) => entry.id === this.connection()?.scanId);
    if (scan) this.changeDraft(moveScan(this.draft(), scan, asidePlacement(this.draft(), scan, scanRooms(this.draft(), scan)), true));
    this.closeConnection();
  }

  protected shiftScan(x: number, z: number, turn = 0): void {
    const scan = this.scans().find((entry) => entry.id === this.connection()?.scanId);
    if (!scan) return;
    const center = (layout: HouseLayout) => {
      const rooms = layout.rooms.filter((room) => room.scanId === scan.id);
      const middle = (low: number[], high: number[]) => (Math.min(...low) + Math.max(...high)) / 2;
      return [middle(rooms.map((room) => room.x - room.width / 2), rooms.map((room) => room.x + room.width / 2)),
        middle(rooms.map((room) => room.z - room.depth / 2), rooms.map((room) => room.z + room.depth / 2))];
    };
    const placement: HousePlacement = { x: scan.x + x, z: scan.z + z, rotation: (scan.rotation + turn) % 360 };
    let next = moveScan(this.draft(), scan, placement);
    if (turn) {
      const [fromX, fromZ] = center(this.draft()), [toX, toZ] = center(next);
      next = moveScan(this.draft(), scan, { ...placement, x: placement.x + fromX - toX, z: placement.z + fromZ - toZ });
    }
    this.changeDraft(next);
  }

  protected stopAnalysis(): void {
    this.analysisAbort?.abort();
  }

  private runTask(task: HouseTask, text: string, finished: () => void, photos: string[] = [], roomId = ''): Promise<void> {
    const generation = this.editGeneration;
    return this.exclusive(async (controller) => {
      if (await this.runAgent(task, text, generation, controller, photos, roomId)) finished();
    });
  }

  /** Runs one AI job at a time; stopping it is not an error. */
  private async exclusive(work: (controller: AbortController) => Promise<void>): Promise<void> {
    if (this.generating() || this.processing()) return;
    const generation = this.editGeneration;
    const controller = new AbortController();
    this.analysisAbort = controller;
    this.generating.set(true);
    this.canvasEditing.set(false);
    this.selection.set(null);
    this.error.set('');
    try {
      await work(controller);
    } catch (error) {
      if (!this.destroyed && generation === this.editGeneration && !controller.signal.aborted) this.error.set(this.house.failure(error));
    } finally {
      if (this.analysisAbort === controller) this.analysisAbort = undefined;
      if (!this.destroyed && generation === this.editGeneration) this.generating.set(false);
    }
  }

  /** What a task starts from, and how its result returns to the house. */
  private analysisFrame(task: HouseTask, before: HouseLayout, target?: HouseScanRef): { others: HouseRoom[]; base: HouseLayout; toHouse: (layout: HouseLayout) => HouseLayout } {
    // A scan is analyzed in its own coordinates and cannot affect rooms from elsewhere.
    const own: HouseLayout = target ? { rooms: scanRooms(before, target).map(({ scanId: _, ...room }) => room) } : before;
    const others = target ? before.rooms.filter((room) => room.scanId !== target.id) : [];
    const hint = target?.scope !== 'house' && !own.rooms.length ? roomNameFromFile(target?.name ?? '') : '';
    // A scan without rooms has no agreed place yet, even if it was uploaded into an empty house.
    const loose = !!target && (!!target.aside || !own.rooms.length);
    const toHouse = (layout: HouseLayout): HouseLayout => {
      if (!target) return layout;
      const rooms = hint && layout.rooms.length === 1 ? [{ ...layout.rooms[0], name: hint }] : layout.rooms;
      const { aside: _, ...ref } = target;
      const placed: HouseScanRef = !others.length && loose ? { ...ref, x: 0, z: 0, rotation: 0 }
        : loose ? { ...ref, ...asidePlacement(before, target, rooms), aside: true } : target;
      return withScanRooms(before, placed, rooms);
    };
    // Starting over discards the old illustration but never an object the user linked to a device.
    const base: HouseLayout = task === 'scan' && this.startOver() ? {
      ...own, rooms: own.rooms.map((room) => ({ ...room, objects: room.objects.filter((item) => item.deviceKey) })).filter((room) => room.objects.length),
    } : own;
    return { others, base, toHouse };
  }

  /** Hands the scan file to an external agent and shows its finished illustration as the draft. */
  private async runRelay(target: HouseScanRef, text: string, generation: number, controller: AbortController): Promise<boolean> {
    const before = structuredClone(this.draft());
    const { others, base, toHouse } = this.analysisFrame('scan', before, target);
    const active = () => !this.destroyed && this.editing() && generation === this.editGeneration && !controller.signal.aborted;
    this.agentSummary.set('');
    this.relayProgress.set({ id: '', status: 'running', stage: 'preparing', runs: 0, seconds: 0 });
    try {
      const lab = await HouseScanLab.create([{ file: await this.fetchScan(target.id), x: 0, z: 0, rotation: 0 }]);
      let evidence: { scan: string; transform: number[]; images: HouseAgentImage[] };
      try {
        const { survey, first } = lab.overview();
        evidence = { scan: lab.facts, transform: lab.transform, images: [...survey, ...first].slice(0, 10) };
      } finally { lab.dispose(); }
      if (!active()) return false;
      const result = await this.house.relay({
        ...evidence, scanId: target.id, message: text, scope: target.scope ?? 'room', fileName: target.name ?? '',
        otherRooms: others.map((room) => room.name).slice(0, 50), base, uploadConsent: this.relayConsent(),
      }, (status) => { if (active()) this.relayProgress.set(status); }, active, controller.signal);
      if (!active()) return false;
      const leftover = result.leftover ? this.t.instant('house3d.relayLeftover', { provider: this.agentName() }) : '';
      if (!result.layout) throw new Error(`${result.error || this.t.instant('house3d.agentNoLayout')} ${leftover}`.trim());
      this.changeDraft(toHouse(result.layout));
      this.showScan.set(false);
      this.agentSummary.set(`${result.summary ?? ''} ${leftover}`.trim());
      return true;
    } finally {
      if (!this.destroyed && generation === this.editGeneration) this.relayProgress.set(null);
    }
  }

  /**
   * Lets the model work through the evidence: it asks for inspections of the complete scan, drafts
   * the illustration, then sees its draft beside the scan until it is satisfied or out of steps.
   */
  private async runAgent(task: HouseTask, text: string, generation: number, controller: AbortController,
    photos: string[] = [], roomId = '', target?: HouseScanRef): Promise<boolean> {
    const before = structuredClone(this.draft());
    const { others, base, toHouse } = this.analysisFrame(task, before, target);
    const active = () => !this.destroyed && this.editing() && generation === this.editGeneration && !controller.signal.aborted;
    const total = this.maxSteps();
    this.agentSummary.set('');
    this.agentProgress.set({ task, step: 1, total, tools: [], thoughts: [] });
    let lab: HouseScanLab | undefined;
    try {
      const sources: PlacedScan[] = [];
      for (const scan of target ? [target] : this.scans()) {
        const place = target ? { x: 0, z: 0, rotation: 0 } : { x: scan.x, z: scan.z, rotation: scan.rotation };
        sources.push({ file: await this.fetchScan(scan.id), ...place });
        if (!active()) return false;
      }
      lab = await HouseScanLab.create(sources);
      if (!active()) return false;
      let pinned: HouseAgentImage[] = photos.map((data, i) => ({ label: `New photo ${i + 1} taken by the user`, data }));
      let images: HouseAgentImage[] = [], views: HouseAgentImage[] = [];
      if (task === 'scan') {
        const { survey, lasting, first } = lab.overview();
        views = survey;
        pinned = lasting;
        images = first;
      } else if (before.rooms.length) {
        images = lab.compare(before).images;
      }
      const notes: HouseAgentNote[] = [];
      let inventory: string[] = [];
      if (task === 'scan') {
        // Each view is described on its own first; the draft then starts from facts, not impressions.
        for (const [index, image] of views.entries()) {
          this.agentProgress.update((progress) => progress && ({ ...progress, survey: index + 1 }));
          let seen: string[] = [];
          // Small models occasionally answer with an empty list; one more look usually helps.
          for (let attempt = 0; attempt < 2 && !seen.length; attempt++) {
            const reply = await this.house.agentStep({
              task: 'survey', message: '', roomId: '', scope: 'room', fileName: '', otherRooms: [], base: { rooms: [] }, draft: { rooms: [] },
              scan: index ? '' : lab.facts, step: attempt + 1, maxSteps: 2, inventory: [], notes: [], images: [image], externalConsent: this.approved(),
            }, active, controller.signal);
            if (!active()) return false;
            seen = reply.inventory ?? [];
          }
          const view = ['floor plan', 'north wall', 'west wall', 'east wall', 'south wall'][index];
          inventory.push(...seen.slice(0, index ? 12 : 24).map((entry) => `${view}: ${entry}`));
        }
        this.agentProgress.update((progress) => progress && ({ ...progress, survey: undefined, thoughts: inventory.slice(0, 12) }));
      }
      let draft = base, drafted = false, reviewed = task !== 'scan', reviews = 0, failures = 0, unchanged = 0;
      for (let step = 1; step <= total; step++) {
        const reply = await this.house.agentStep({
          task, message: text, roomId, scope: target?.scope ?? 'room', fileName: target?.name ?? '', otherRooms: others.map((room) => room.name).slice(0, 50), base, draft, scan: lab.facts, step, maxSteps: total, inventory,
          // Older tool results make way for new ones; the model's own notes stay.
          // Reviews look at the images afresh, because models tend to repeat their earlier claims.
          notes: (drafted && task === 'scan' ? notes.slice(-1) : notes).map((note, i, all) => i >= all.length - 2 ? note : { step: note.step, thought: note.thought }),
          // Once there is a draft, the comparison matters most and the wall views would distract from it.
          images: drafted && task === 'scan' ? [...images, pinned[0]] : [...pinned, ...images], externalConsent: this.approved(),
        }, active, controller.signal);
        if (!active()) return false;
        failures = reply.problem && !reply.layout && !reply.actions.length ? failures + 1 : 0;
        if (failures === 3) throw new Error(this.t.instant('house3d.agentUnusable'));
        if (!inventory.length) inventory = reply.inventory ?? [];
        const results = reply.problem ? [`Problem: ${reply.problem}`] : [];
        images = [];
        if (reply.layout) {
          unchanged = JSON.stringify(reply.layout) === JSON.stringify(draft) ? unchanged + 1 : 0;
          draft = reply.layout;
          if (!drafted) this.remember(before);
          drafted = true;
          this.draft.set(toHouse(draft));
          this.showScan.set(false);
        }
        if (reply.summary) this.agentSummary.set(reply.summary);
        this.agentProgress.update((progress) => progress && ({ ...progress, step: Math.min(total, step + 1),
          tools: reply.actions.map((action) => action.tool), thoughts: [...progress.thoughts, ...(reply.thought ? [reply.thought] : [])].slice(-4) }));
        if (reply.done && (drafted || task !== 'scan')) {
          // Unchanged after a comparison means the model is satisfied.
          if (reviewed || !reply.layout && reviews > 0) break;
          results.push('Before finishing, check the comparison of your layout with the scan and correct any differences.');
        }
        // Two reviews without any change: more of them would only take time.
        if (step === total || unchanged >= 2 && reviews >= 4) break;
        // Let the progress text paint before measuring a large mesh.
        await new Promise((resolve) => setTimeout(resolve));
        if (reply.layout) {
          // Corrections concentrate on one wall at a time.
          const focus = task === 'scan' ? (['-Z', '-X', '+X', '+Z'] as const)[reviews++ % 4] : undefined;
          images.push(...lab.compare(draft, undefined, undefined, focus).images);
          reviewed = task !== 'scan' || reviews > Math.min(4, total - 3);
        }
        for (const action of reply.actions) {
          if (action.tool === 'compare' && reply.layout && !action.from) continue;
          const observation = lab.run(action, draft);
          if (observation.text) results.push(observation.text.slice(0, 2500));
          images.push(...observation.images);
        }
        if (images.length > 4) results.push(`${images.length - 4} image(s) were omitted; ask for fewer at a time.`);
        images = images.slice(0, 4);
        notes.push({ step, thought: reply.thought, result: results.join('\n') });
      }
      if (task === 'scan' && !drafted) throw new Error(this.t.instant('house3d.agentNoLayout'));
      if (task === 'photo') {
        const known = new Set(before.rooms.flatMap((room) => room.objects.map((item) => item.id)));
        const added = this.draft().rooms.flatMap((room) => room.objects.filter((item) => !known.has(item.id)).map((item) => ({ roomId: room.id, item })));
        if (added.length) this.selection.set({ roomId: added[0].roomId, id: added[0].item.id });
        const names = added.map(({ item }) => item.label || this.t.instant(`house3d.kind_${item.kind}`)).join(', ');
        this.agentSummary.update((summary) => `${added.length ? this.t.instant('house3d.photoAdded', { names }) : this.t.instant('house3d.photoNothing')} ${summary}`.trim());
      }
      return true;
    } finally {
      lab?.dispose();
      if (!this.destroyed && generation === this.editGeneration) this.agentProgress.set(null);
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
          const result = await this.house.pass(stage, text, before, frames, this.approved(), isCurrent,
            context, frameTimes, observations(frameTimes), review);
          if (!isCurrent()) {
            if (!controller.signal.aborted && generation === this.editGeneration) this.error.set(this.t.instant('house3d.draftChanged'));
            return null;
          }
          this.remember(before);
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
