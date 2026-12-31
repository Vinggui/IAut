import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { AuthService } from '../service/auth.service';

export interface SystemRelease { version: string; revision?: string; notes?: string; publishedAt?: string }

export interface SystemUpdates {
  configured: boolean;
  installed: SystemRelease;
  latest: SystemRelease | null;
  available: boolean;
  state: 'idle' | 'checking' | 'building' | 'installing';
  auto: boolean;
  checkedAt: string | null;
  checkError: string;
  last: { version: string; ok: boolean; message: string; at: string } | null;
}

const LATER_KEY = 'iaut.updateLater';

/** New versions of the IAUT server itself, for administrators. The app's own files are AppUpdateService's job. */
@Injectable({ providedIn: 'root' })
export class SystemUpdateService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly later = signal(localStorage.getItem(LATER_KEY));
  private timer?: ReturnType<typeof setTimeout>;
  private run = 0;

  readonly status = signal<SystemUpdates | null>(null);
  readonly requesting = signal(false);
  readonly error = signal('');
  /** The version whose installation was seen to end while this page was open. */
  readonly finished = signal('');
  readonly updating = computed(() => ['building', 'installing'].includes(this.status()?.state ?? ''));
  readonly offered = computed(() => {
    const status = this.status();
    return status?.available && status.state === 'idle' && status.latest?.version !== this.later() ? status.latest!.version : '';
  });

  constructor() {
    effect(() => {
      const admin = this.auth.ready() && this.auth.isAdmin();
      this.auth.activeSystem();
      untracked(() => {
        clearTimeout(this.timer);
        this.run++;
        this.status.set(null);
        this.error.set('');
        if (admin) void this.poll(this.run);
      });
    });
  }

  dismiss(): void {
    this.later.set(this.offered());
    localStorage.setItem(LATER_KEY, this.later() ?? '');
  }

  check(): Promise<void> { return this.request(() => this.http.post<SystemUpdates>('/api/v1/updates/check', {})); }

  install(version: string): Promise<void> {
    this.finished.set('');
    return this.request(() => this.http.post<SystemUpdates>('/api/v1/updates/install', { version }));
  }

  setAuto(auto: boolean): Promise<void> { return this.request(() => this.http.put<SystemUpdates>('/api/v1/updates/settings', { auto })); }

  private async request(send: () => ReturnType<HttpClient['post']>): Promise<void> {
    const run = this.run;
    this.requesting.set(true);
    this.error.set('');
    try {
      const status = await firstValueFrom(send()) as SystemUpdates;
      if (run === this.run) this.accept(status);
    } catch (error) {
      if (run === this.run) this.error.set(this.reason(error));
    } finally {
      this.requesting.set(false);
      if (run === this.run) this.schedule(run);
    }
  }

  private async poll(run: number): Promise<void> {
    try {
      const status = await firstValueFrom(this.http.get<SystemUpdates>('/api/v1/updates'));
      if (run === this.run) { this.accept(status); if (this.error() === 'updates.away') this.error.set(''); }
    } catch (error) {
      // The server restarts during an update, so not answering is expected then.
      if (run === this.run && !this.updating()) this.error.set(this.reason(error));
    }
    if (run === this.run) this.schedule(run);
  }

  private schedule(run: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(run), this.updating() ? 3000 : 60 * 60 * 1000);
  }

  private accept(status: SystemUpdates): void {
    if (this.updating() && status.state === 'idle' && status.last) this.finished.set(status.last.version);
    this.status.set(status);
  }

  /** A translation key, or the updater's own words. */
  private reason(error: unknown): string {
    const refusal = error instanceof HttpErrorResponse && error.status === 409 ? (error.error as { error?: string } | null)?.error : '';
    return refusal || 'updates.away';
  }
}
