import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, effect, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { AuthService } from '../../service/auth.service';
import { Zone } from '../../core/models';
import { ReasoningRequestService } from '../../core/reasoning-request.service';

export type HouseKind = 'lamp' | 'outlet' | 'sofa' | 'bed' | 'table' | 'chair' | 'cabinet' | 'plant' | 'other';
export interface HouseObject {
  id: string;
  kind: HouseKind;
  assetQuery?: string;
  deviceKey?: string;
  x: number;
  z: number;
  rotation: number;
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

  constructor() {
    effect(() => {
      const system = this.auth.activeSystem()?.id;
      const user = this.auth.user()?.id;
      this.generation++;
      this.enabled.set(false);
      this.layout.set({ rooms: [] });
      this.revision.set(0);
      this.editing.set(false);
      this.error.set('');
      this.mode.set(system && this.preference(system) === '3d' ? '3d' : 'simple');
      if (system && user) void this.load();
      else this.loading.set(false);
    });
  }

  setMode(mode: 'simple' | '3d'): void {
    this.mode.set(mode);
    const id = this.auth.activeSystem()?.id;
    if (!id) return;
    try { localStorage.setItem(`iaut.house3d.view.${id}`, mode); } catch { /* preference is optional */ }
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

  async   propose(message: string, layout: HouseLayout, images: string[], externalConsent: boolean, isCurrent?: () => boolean): Promise<HouseLayout> {
    return this.reasoningRequests.post<HouseLayout>('/api/v1/house3d/proposal', { message, layout, images, externalConsent }, isCurrent);
  }

  failure(error: unknown): string {
    return error instanceof HttpErrorResponse && typeof error.error?.error === 'string' ? error.error.error
      : error instanceof Error && !(error instanceof HttpErrorResponse) ? error.message : this.translate.instant('house3d.serviceError');
  }
}
