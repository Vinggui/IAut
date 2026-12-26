import { HttpClient, HttpErrorResponse, HttpEventType, HttpResponse } from '@angular/common/http';
import { Injectable, effect, inject, signal } from '@angular/core';
import { filter, firstValueFrom, map, tap, timeout, TimeoutError } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { AuthService } from '../../service/auth.service';
import { Zone } from '../../core/models';
import { ReasoningRequestService } from '../../core/reasoning-request.service';
import { apiBase, connectionOrigin, isLoopbackOrigin } from '../../core/systems';

export type HouseKind = 'lamp' | 'bulb' | 'garage-door' | 'ac' | 'outlet' | 'switch' | 'fan' | 'sofa' | 'bed' | 'table' | 'chair' | 'cabinet' | 'plant' | 'other';
export interface HouseObject {
  id: string;
  kind: HouseKind;
  assetQuery?: string;
  deviceKey?: string;
  x: number;
  z: number;
  rotation: number;
  color?: string;
  width?: number;
  height?: number;
  depth?: number;
}
export interface HouseRoom {
  id: string;
  zoneId: string;
  name: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  objects: HouseObject[];
}
export interface HouseLayout { rooms: HouseRoom[]; }
export type HouseMediaKind = 'image' | 'video' | 'pdf';
export interface HouseMedia { id: string; name: string; kind: HouseMediaKind; contentType: string; size: number; createdAt: string; }
export interface HouseFrameReview { layout: HouseLayout; revisit: { frame: number; reason: string; lookbackSeconds?: number }[] | null; }
export interface HouseNarration { start: number; end: number; text: string; }
export interface HouseSelection { roomId: string; id: string; }
export interface HouseMove extends HouseSelection { x: number; z: number; }
interface HouseResponse { enabled: boolean; revision?: number; layout?: HouseLayout; }

@Injectable({ providedIn: 'root' })
export class House3dService {
  private readonly reasoningRequests = inject(ReasoningRequestService);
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
    const body = { stage, message, layout, images, externalConsent, walkthrough, frameTimes, narration, reviewFrames };
    if (reviewFrames) return this.reasoningRequests.post<HouseFrameReview>('/api/v1/house3d/proposal', body, isCurrent);
    const proposed = await this.reasoningRequests.post<HouseLayout>('/api/v1/house3d/proposal', body, isCurrent);
    return { layout: proposed, revisit: [] };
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
