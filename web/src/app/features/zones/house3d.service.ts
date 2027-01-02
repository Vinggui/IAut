import { HttpClient, HttpErrorResponse, HttpEventType, HttpResponse } from '@angular/common/http';
import { Injectable, effect, inject, signal } from '@angular/core';
import { filter, firstValueFrom, map, tap, timeout, TimeoutError } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { AuthService } from '../../service/auth.service';
import { Zone } from '../../core/models';
import { ReasoningRequestService } from '../../core/reasoning-request.service';
import { apiBase, connectionOrigin, isLoopbackOrigin } from '../../core/systems';
import type { HouseConnection } from './house-placement';
import { AiModelsService } from '../../core/ai-models.service';
import type { HouseAgentAction, HouseAgentImage } from './house-scan-lab';

export type HouseKind = 'lamp' | 'bulb' | 'garage-door' | 'ac' | 'outlet' | 'switch' | 'fan' | 'sofa' | 'bed' | 'table' | 'chair' | 'cabinet' | 'bookshelf' | 'plant' | 'window' | 'door' | 'other';
export interface HousePart { shape?: 'box' | 'cylinder' | 'sphere'; x: number; y: number; z: number; width: number; height: number; depth: number; color?: string; }
export interface HouseObject {
  id: string;
  label?: string;
  kind: HouseKind;
  shape?: 'box' | 'cylinder' | 'sphere';
  assetQuery?: string;
  deviceKey?: string;
  x: number;
  z: number;
  elevation?: number;
  rotation: number;
  color?: string;
  width?: number;
  height?: number;
  depth?: number;
  /** Second color and number of doors, drawers and the like, for drawings that have them. */
  accent?: string;
  count?: number;
  /** Primitives relative to the object's center and underside; drawn instead of the default shape. */
  parts?: HousePart[];
  /** A drawing from the catalog that is shown instead of the original look. */
  drawing?: string;
  /** The kind whose shape is the original look of an object without parts, after its type was changed. */
  originalKind?: HouseKind;
  /** Multiplies the size along the object's own width, height and depth. */
  scale?: [number, number, number];
}
export interface HouseRoom {
  id: string;
  zoneId: string;
  name: string;
  /** The scan this room was illustrated from. */
  scanId?: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  height?: number;
  floorColor?: string;
  wallColor?: string;
  /** Lower wall paneling. */
  panelColor?: string;
  panelHeight?: number;
  objects: HouseObject[];
}
/** An uploaded scan and where it stands in the house. */
export interface HouseScanRef { id: string; name?: string; scope?: HouseScanScope; x: number; z: number; rotation: number; aside?: boolean; }
export type HouseScanScope = 'room' | 'house';
export interface HouseLayout { rooms: HouseRoom[]; scans?: HouseScanRef[]; }
export type HouseMediaKind = 'image' | 'video' | 'pdf' | 'scan';
export interface HouseMedia { id: string; name: string; kind: HouseMediaKind; contentType: string; size: number; createdAt: string; }
export interface HouseFrameReview { layout: HouseLayout; revisit: { frame: number; reason: string; lookbackSeconds?: number }[] | null; }
export interface HouseNarration { start: number; end: number; text: string; }
export type HouseTask = 'scan' | 'survey' | 'photo' | 'refine';
export interface HouseAgentNote { step: number; thought?: string; result?: string; }
export interface HouseAgentRequest {
  task: HouseTask; message: string; roomId: string; base: HouseLayout; draft: HouseLayout; scan: string;
  scope: HouseScanScope; fileName: string; otherRooms: string[];
  step: number; maxSteps: number; inventory: string[]; notes: HouseAgentNote[]; images: HouseAgentImage[]; externalConsent: boolean;
}
export interface HouseAgentReply {
  thought: string; inventory?: string[]; actions: HouseAgentAction[]; layout?: HouseLayout; summary: string; done: boolean; problem?: string;
}
export interface HouseRelayRequest {
  scanId: string; transform: number[]; message: string; scope: HouseScanScope; fileName: string; otherRooms: string[];
  base: HouseLayout; scan: string; images: HouseAgentImage[]; uploadConsent: boolean;
}
export interface HouseRelayStatus {
  id: string; status: 'running' | 'done' | 'failed'; stage: 'preparing' | 'uploading' | 'working'; runs: number; seconds: number;
  layout?: HouseLayout; summary?: string; error?: string; leftover?: boolean;
}
export interface HouseSelection { roomId: string; id: string; }
export interface HouseMove extends HouseSelection { x: number; z: number; elevation?: number; }
export interface HouseResize extends HouseSelection { scale: [number, number, number]; }
interface HouseResponse { enabled: boolean; revision?: number; layout?: HouseLayout; }

@Injectable({ providedIn: 'root' })
export class House3dService {
  private readonly reasoningRequests = inject(ReasoningRequestService);
  private readonly models = inject(AiModelsService);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);
  private generation = 0;
  readonly loading = signal(true);
  readonly error = signal('');
  readonly enabled = signal(false);
  readonly revision = signal(0);
  readonly layout = signal<HouseLayout>({ rooms: [] });
  readonly mode = signal<'simple' | '3d'>('simple');
  readonly editing = signal(false);
  readonly sceneOpen = signal(false);

  constructor() {
    effect(() => {
      const system = this.auth.activeSystem()?.id;
      const user = this.auth.user()?.id;
      this.generation++;
      this.enabled.set(false);
      this.layout.set({ rooms: [] });
      this.revision.set(0);
      this.editing.set(false);
      this.sceneOpen.set(false);
      this.error.set('');
      this.mode.set(system && this.preference(system) === '3d' ? '3d' : 'simple');
      if (system && user) void this.load();
      else this.loading.set(false);
    });
  }

  setMode(mode: 'simple' | '3d'): void {
    this.mode.set(mode);
    if (mode === 'simple') this.sceneOpen.set(false);
    const id = this.auth.activeSystem()?.id;
    if (!id) return;
    try { localStorage.setItem(`iaut.house3d.view.${id}`, mode); } catch { /* preference is optional */ }
  }

  listMedia(): Promise<HouseMedia[]> {
    return firstValueFrom(this.http.get<HouseMedia[]>('/api/v1/house3d/media'));
  }

  async uploadMedia(file: Blob, name: string, kind: HouseMediaKind, onProgress: (sent: number) => void, isCurrent = () => true): Promise<HouseMedia> {
    const chunkSize = 8 * 1024 * 1024;
    const query = `name=${encodeURIComponent(name)}&kind=${kind}`;
    if (file.size <= chunkSize || this.locallyConnected()) {
      return this.sendMedia<HouseMedia>('POST', `/api/v1/house3d/media?${query}`, file, onProgress);
    }
    const generation = this.generation;
    const { id } = await firstValueFrom(this.http.post<{ id: string }>('/api/v1/house3d/media/uploads', {
      name, kind, contentType: file.type, size: file.size,
    }).pipe(timeout(60000)));
    const url = `/api/v1/house3d/media/uploads/${encodeURIComponent(id)}`;
    try {
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        if (generation !== this.generation || !isCurrent()) throw new Error(this.translate.instant('house3d.systemChanged'));
        const end = Math.min(file.size, offset + chunkSize);
        const result = await this.sendMedia<{ received: number; media?: HouseMedia }>('PUT', `${url}?offset=${offset}`, file.slice(offset, end),
          (sent) => onProgress(offset + Math.min(sent, end - offset)));
        if (result.received !== end) throw new Error(this.translate.instant('house3d.serviceError'));
        onProgress(end);
        if (end === file.size) {
          if (!result.media) throw new Error(this.translate.instant('house3d.serviceError'));
          return result.media;
        }
      }
      throw new Error(this.translate.instant('house3d.serviceError'));
    } catch (error) {
      if (generation === this.generation) {
        try {
          await firstValueFrom(this.http.delete(url).pipe(timeout(60000)));
        } catch (cleanupError) {
          if (!(cleanupError instanceof HttpErrorResponse && cleanupError.status === 404)) {
            throw new Error(`${this.failure(error)} ${this.translate.instant('house3d.uploadCleanupFailed')}`);
          }
        }
      }
      throw error;
    }
  }

  private locallyConnected(): boolean {
    const origin = connectionOrigin(apiBase() || location.origin);
    if (!origin || this.auth.remoteRoute()) return false;
    const system = this.auth.activeSystem();
    if (origin === connectionOrigin(system?.publicUrl)) return false;
    if (isLoopbackOrigin(origin)) return true;
    const host = new URL(origin).hostname.toLowerCase();
    const ipv4 = host.split('.').map(Number);
    const privateIPv4 = ipv4.length === 4 && ipv4.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
      && (ipv4[0] === 10 || ipv4[0] === 192 && ipv4[1] === 168 || ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31);
    return privateIPv4 || /^\[(fc|fd|fe[89ab])/.test(host) || host.endsWith('.local')
      || origin === connectionOrigin(system?.url || this.auth.connection()?.url);
  }

  private sendMedia<T>(method: 'POST' | 'PUT', url: string, file: Blob, onProgress: (sent: number) => void): Promise<T> {
    return firstValueFrom(this.http.request<T>(method, url, { body: file, observe: 'events', reportProgress: true }).pipe(
      timeout({ each: 60000 }),
      tap((event) => { if (event.type === HttpEventType.UploadProgress) onProgress(event.loaded); }),
      filter((event): event is HttpResponse<T> => event.type === HttpEventType.Response),
      map((response) => {
        if (!response.body) throw new Error(this.translate.instant('house3d.serviceError'));
        return response.body;
      }),
    ));
  }

  async media(item: HouseMedia): Promise<Blob> {
    const blob = await firstValueFrom(this.http.get(`/api/v1/house3d/media/${encodeURIComponent(item.id)}`, { responseType: 'blob' }));
    return new Blob([blob], { type: item.contentType });
  }

  async deleteMedia(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/v1/house3d/media/${encodeURIComponent(id)}`));
  }

  private preference(id: string): string | null {
    try { return localStorage.getItem(`iaut.house3d.view.${id}`); } catch { return null; }
  }

  async load(): Promise<void> {
    const generation = this.generation;
    this.loading.set(true);
    this.error.set('');
    try {
      const result = await firstValueFrom(this.http.get<HouseResponse>('/api/v1/house3d'));
      if (generation !== this.generation) return;
      this.enabled.set(result.enabled);
      this.revision.set(result.revision ?? 0);
      this.layout.set(result.layout ?? { rooms: [] });
    } catch (error) {
      if (generation === this.generation) this.error.set(this.failure(error));
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    const generation = this.generation;
    await firstValueFrom(this.http.put('/api/v1/house3d/settings', { enabled }));
    if (generation === this.generation) await this.load();
  }

  async save(layout: HouseLayout, revision: number): Promise<Zone[]> {
    const generation = this.generation;
    const result = await firstValueFrom(this.http.put<{ revision: number; layout: HouseLayout; createdZones: Zone[] }>('/api/v1/house3d', { layout, revision }));
    if (generation !== this.generation) throw new Error(this.translate.instant('house3d.systemChanged'));
    this.layout.set(result.layout);
    this.revision.set(result.revision);
    return result.createdZones;
  }

  async narration(id: string, start: number): Promise<{ segments: HouseNarration[]; next: number; done: boolean }> {
    return firstValueFrom(this.http.post<{ segments: HouseNarration[]; next: number; done: boolean }>(
      `/api/v1/house3d/media/${encodeURIComponent(id)}/narration`, { start }));
  }

  async pass(stage: 'geometry' | 'objects', message: string, layout: HouseLayout, images: string[], externalConsent: boolean,
    isCurrent: () => boolean, walkthrough: string, frameTimes: number[], narration: HouseNarration[], reviewFrames: boolean): Promise<HouseFrameReview> {
    const body = { stage, message, layout, images, externalConsent, walkthrough, frameTimes, narration, reviewFrames, model: this.stepModel() };
    if (reviewFrames) return this.reasoningRequests.post<HouseFrameReview>('/api/v1/house3d/proposal', body, isCurrent);
    const proposed = await this.reasoningRequests.post<HouseLayout>('/api/v1/house3d/proposal', body, isCurrent);
    return { layout: proposed, revisit: [] };
  }

  /** The External Agent takes whole scans; single steps then use the server's default house model. */
  private stepModel(): string {
    const model = this.models.house();
    return model?.externalAgent ? '' : model?.id ?? '';
  }

  /** One reasoning step: the model studies the evidence and answers with inspections or a layout. */
  agentStep(request: HouseAgentRequest, isCurrent: () => boolean, signal: AbortSignal): Promise<HouseAgentReply> {
    return this.reasoningRequests.post<HouseAgentReply>('/api/v1/house3d/agent',
      { ...request, model: this.stepModel() }, isCurrent, { signal });
  }

  /** Lets an external agent work on the scan file itself. Stopping also ends the paid job. */
  async relay(request: HouseRelayRequest, onProgress: (status: HouseRelayStatus) => void, isCurrent: () => boolean, signal: AbortSignal): Promise<HouseRelayStatus> {
    const url = '/api/v1/house3d/passthrough';
    let status = await firstValueFrom(this.http.post<HouseRelayStatus>(url, { ...request, model: this.models.house()?.id ?? '' }));
    const job = `${url}/${encodeURIComponent(status.id)}`;
    try {
      for (let failures = 0; status.status === 'running';) {
        onProgress(status);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, 2000);
          function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
          signal.addEventListener('abort', done);
        });
        if (!isCurrent()) throw new Error(this.translate.instant('house3d.relayStopped'));
        try {
          status = await firstValueFrom(this.http.get<HouseRelayStatus>(job).pipe(timeout(30000)));
          failures = 0;
        } catch (error) {
          // The job runs on the server, so a short connection loss does not matter.
          if (++failures > 15 || error instanceof HttpErrorResponse && [401, 403, 404].includes(error.status)) throw error;
        }
      }
      return status;
    } finally {
      if (status.status === 'running') this.http.delete(job).subscribe({ error: () => undefined });
    }
  }

  /** Suggests how newly scanned rooms join the house, optionally guided by the user's description. */
  connect(message: string, house: HouseLayout, added: HouseLayout, images: HouseAgentImage[], externalConsent: boolean,
    isCurrent: () => boolean, signal: AbortSignal): Promise<{ options: HouseConnection[]; question: string }> {
    return this.reasoningRequests.post('/api/v1/house3d/connect',
      { message, house, added, images, externalConsent, model: this.stepModel() }, isCurrent, { signal });
  }

  failure(error: unknown): string {
    if (error instanceof TimeoutError) return this.translate.instant('house3d.uploadStalled');
    if (error instanceof HttpErrorResponse && error.status === 413) return this.translate.instant('house3d.uploadTooLarge');
    if (error instanceof HttpErrorResponse && typeof error.error?.error === 'string') return error.error.error;
    if (error instanceof HttpErrorResponse && [502, 503, 504, 524].includes(error.status)) {
      return this.translate.instant('house3d.upstreamFailure', { status: error.status });
    }
    return error instanceof Error && !(error instanceof HttpErrorResponse) ? error.message : this.translate.instant('house3d.serviceError');
  }
}
