import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject, firstValueFrom } from 'rxjs';

import { LoginResponse, User } from '../core/models';
import { session } from '../core/session';
import { SystemEntry, activeSystem, parsePairingCode, registry, systems } from '../core/systems';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);

  readonly user = signal<User | null>(null);
  readonly needsSetup = signal(false);
  /** True once the initial session check finished, so the UI can show skeletons until then. */
  readonly ready = signal(false);
  readonly isAdmin = computed(() => this.user()?.role === 'admin');

  /** Kept for the shell components that subscribe to the current user. */
  private readonly userSubject = new BehaviorSubject<User | null>(null);
  readonly user$ = this.userSubject.asObservable();

  /** Paired systems and the one this app is currently signed in to. */
  readonly systems = systems;
  readonly activeSystem = activeSystem;

  private initPromise?: Promise<void>;

  init(): Promise<void> {
    this.initPromise ??= this.restore();
    return this.initPromise;
  }

  private async restore(): Promise<void> {
    try {
      await this.bootstrapSystems();
      if (!activeSystem()) {
        return;
      }
      void this.refreshIdentity();
      if (session.get()) {
        try {
          const me = await firstValueFrom(this.http.get<{ user: User }>('/api/v1/me'));
          this.setUser(me.user);
          return;
        } catch (e) {
          // A rejected token is dropped; if the kernel is merely unreachable the token is kept for the retry.
          if (e instanceof HttpErrorResponse && e.status === 401) {
            session.clear();
          }
        }
      }
      const s = await firstValueFrom(this.http.get<{ needsSetup: boolean }>('/api/v1/setup'));
      this.needsSetup.set(s.needsSetup);
    } catch {
      /* kernel unreachable: the login page shows the offline banner and can retry */
    } finally {
      this.ready.set(true);
    }
  }

  /** Registers the serving origin when nothing is paired yet, and auto-selects when there is only one system. */
  private async bootstrapSystems(): Promise<void> {
    if (systems().length === 0) {
      try {
        registry.upsert({ ...(await this.probe('')), url: '' });
      } catch {
        /* the web app is not served by a kernel (e.g. installed app): the user pairs a system by hand */
      }
    }
    if (!activeSystem() && systems().length === 1) {
      registry.activate(systems()[0].id);
    }
  }

  /** Keeps the stored name fresh so renames on the kernel show up. */
  private async refreshIdentity(): Promise<void> {
    const cur = activeSystem();
    if (!cur) {
      return;
    }
    try {
      const info = await this.probe(cur.url);
      if (info.id === cur.id && info.name !== cur.name) {
        registry.upsert({ ...cur, name: info.name });
      }
    } catch {
      /* offline: keep the stored name */
    }
  }

  private async probe(baseUrl: string): Promise<{ id: string; name: string }> {
    const info = await firstValueFrom(this.http.get<{ id: string; name: string }>(`${baseUrl}/api/v1/system`));
    if (!info || typeof info.id !== 'string' || !info.id) {
      throw new Error('not an IAUT system');
    }
    return { id: info.id, name: info.name || info.id };
  }

  /** Pairs a system from a pasted/scanned code or URL and makes it the active one. */
  async pair(code: string): Promise<SystemEntry> {
    const url = parsePairingCode(code);
    if (!url) {
      throw new Error('invalid code');
    }
    const info = await this.probe(url);
    // Same-origin systems are stored with an empty url so they follow the host the app is served from.
    const known = systems().find((s) => s.id === info.id);
    const entry: SystemEntry = { id: info.id, name: info.name, url: known && known.url === '' ? '' : url };
    registry.upsert(entry);
    await this.select(entry.id);
    return entry;
  }

  /** Makes another paired system active and re-checks its session. */
  async select(id: string): Promise<void> {
    this.setUser(null);
    this.needsSetup.set(false);
    registry.activate(id);
    await this.retry();
  }

  /** Back to the system picker ("switch environment"). Tokens stay stored for each system. */
  async switchEnvironment(): Promise<void> {
    this.setUser(null);
    this.needsSetup.set(false);
    registry.activate(null);
    this.initPromise = undefined;
    this.ready.set(true);
    await this.router.navigate(['/systems']);
  }

  /** Forgets a paired system, including its stored token. */
  forget(id: string): void {
    registry.remove(id);
  }

  /** Re-runs the initial check, e.g. after the kernel comes back. */
  retry(): Promise<void> {
    this.initPromise = undefined;
    this.ready.set(false);
    return this.init();
  }

  async signIn(name: string, password: string): Promise<User> {
    const r = await firstValueFrom(this.http.post<LoginResponse>('/api/v1/auth/login', { name, password }));
    session.set(r.token);
    this.needsSetup.set(false);
    this.setUser(r.user);
    return r.user;
  }

  async setup(name: string, displayName: string, password: string): Promise<User> {
    await firstValueFrom(this.http.post('/api/v1/setup', { name, displayName, password }));
    return this.signIn(name, password);
  }

  async signOut(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/v1/auth/logout', {}));
    } catch {
      /* the token is dropped locally either way */
    }
    this.clear();
    await this.router.navigate(['/login']);
  }

  /** Called by the HTTP interceptor when the server rejects our token. */
  expire(): void {
    if (!this.user()) {
      return;
    }
    this.clear();
    void this.router.navigate(['/login']);
  }

  private clear(): void {
    session.clear();
    this.setUser(null);
  }

  private setUser(u: User | null): void {
    this.user.set(u);
    this.userSubject.next(u);
  }
}
