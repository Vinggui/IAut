import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject, firstValueFrom, timeout } from 'rxjs';

import { isDeviceRequired } from '../core/api.interceptor';
import { LoginResponse, PairResponse, SystemInfo, User } from '../core/models';
import { session } from '../core/session';
import {
  DEVICE_HEADER,
  SystemEntry,
  activeRoute,
  activeSystem,
  deviceKeyFor,
  parsePairingLink,
  reachableFrom,
  registry,
  systems,
} from '../core/systems';

/** How long the home address gets before the app tries the public one. */
const LOCAL_PROBE_MS = 2500;

/** A readable name for this phone/browser, shown in the paired-devices list. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${os} · ${br}`;
}

/** Raised by pair() when every address of the system is plain http and this app is served over HTTPS. */
export class InsecureAddressError extends Error {}

/** Raised by pair() when the system only answers paired devices and the link has no code. */
export class NeedsPairingError extends Error {}

/** Raised by pair() when the system was added but the one-time code could not be redeemed. */
export class PairingError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

const EMBEDDED_KEY = 'iaut.embedded';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);

  readonly user = signal<User | null>(null);
  readonly needsSetup = signal(false);
  /** The kernel was reached through its tunnel, but this phone is not paired for remote access. */
  readonly deviceRequired = signal(false);
  /** Served over HTTPS while the system only has a plain-http (home) address: the browser blocks it. */
  readonly httpsBlocked = signal(false);
  /** True while the public (tunnel) address is in use instead of the home one. */
  readonly remoteRoute = computed(() => {
    const sys = activeSystem();
    const route = activeRoute();
    return !!sys?.publicUrl && route === sys.publicUrl && route !== sys.url;
  });
  /** True once the initial session check finished, so the UI can show skeletons until then. */
  readonly ready = signal(false);
  readonly isAdmin = computed(() => this.user()?.role === 'admin');

  /** Kept for the shell components that subscribe to the current user. */
  private readonly userSubject = new BehaviorSubject<User | null>(null);
  readonly user$ = this.userSubject.asObservable();

  /**
   * True when the kernel itself served this app (opened by its address): the app is then bound to
   * that one system and never offers a picker. False for standalone use (dev server, future app).
   */
  readonly embedded = signal(localStorage.getItem(EMBEDDED_KEY) === '1');

  /** Paired systems and the one this app is currently signed in to. */
  readonly systems = systems;
  readonly activeSystem = activeSystem;

  private initPromise?: Promise<void>;

  init(): Promise<void> {
    this.initPromise ??= this.restore();
    return this.initPromise;
  }

  private async restore(): Promise<void> {
    this.deviceRequired.set(false);
    this.httpsBlocked.set(false);
    try {
      await this.bootstrapSystems();
      if (!activeSystem() || this.deviceRequired()) {
        return;
      }
      await this.chooseRoute();
      if (this.deviceRequired() || this.httpsBlocked()) {
        return;
      }
      if (session.get()) {
        try {
          const me = await firstValueFrom(this.http.get<{ user: User }>('/api/v1/me'));
          this.setUser(me.user);
          return;
        } catch (e) {
          // A rejected token is dropped; if the kernel is merely unreachable the token is kept for the retry.
          if (isDeviceRequired(e)) {
            return;
          }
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

  /**
   * Detects whether the serving origin is an IAUT kernel. If so the app binds to it; otherwise it runs
   * standalone and the user picks among the paired systems (auto-selected when there is only one).
   */
  private async bootstrapSystems(): Promise<void> {
    try {
      const info = await this.probe('', systems().find((s) => s.url === ''));
      this.markEmbedded(true);
      registry.upsert({ id: info.id, name: info.name, url: '', publicUrl: info.publicUrl || undefined });
      registry.activate(info.id);
      return;
    } catch (e) {
      // Opened through the public address in a browser that was never paired: it is a kernel, but locked.
      if (isDeviceRequired(e)) {
        this.markEmbedded(true);
        this.deviceRequired.set(true);
        return;
      }
      // Kernel briefly unreachable: trust what we learned on a previous visit to this origin.
      const unreachable = e instanceof HttpErrorResponse && e.status === 0;
      if (!(unreachable && this.embedded())) {
        this.markEmbedded(false);
      }
    }
    if (this.embedded()) {
      const own = systems().find((s) => s.url === '');
      if (own) {
        registry.activate(own.id);
      }
      return;
    }
    if (!activeSystem() && systems().length === 1) {
      registry.activate(systems()[0].id);
    }
  }

  private markEmbedded(v: boolean): void {
    this.embedded.set(v);
    try {
      if (v) {
        localStorage.setItem(EMBEDDED_KEY, '1');
      } else {
        localStorage.removeItem(EMBEDDED_KEY);
      }
    } catch {
      /* storage unavailable */
    }
  }

  /**
   * Picks how to reach the active system: its home address first, then its public (tunnel) address.
   * Whatever answers also refreshes the stored name and public address, so a changed domain is
   * learned the next time the phone reaches the system by any route.
   */
  private async chooseRoute(): Promise<void> {
    const sys = activeSystem();
    if (!sys) {
      return;
    }
    if (sys.url === '') {
      activeRoute.set('');
      this.learn(sys, await this.probe('', sys).catch(() => null));
      return;
    }
    const all = [...new Set([sys.url, sys.publicUrl].filter((u): u is string => !!u))];
    const candidates = all.filter((u) => reachableFrom(u));
    if (!candidates.length) {
      activeRoute.set(null);
      this.httpsBlocked.set(true);
      return;
    }
    for (const [i, base] of candidates.entries()) {
      try {
        const info = await this.probe(base, sys, i === 0 && candidates.length > 1 ? LOCAL_PROBE_MS : undefined);
        if (info.id !== sys.id) {
          continue;
        }
        activeRoute.set(base);
        this.learn(sys, info);
        return;
      } catch (e) {
        if (isDeviceRequired(e)) {
          activeRoute.set(base);
          this.deviceRequired.set(true);
          return;
        }
      }
    }
    // Nothing answered: stay on the home address so the offline banner and retry make sense.
    activeRoute.set(null);
  }

  private learn(sys: SystemEntry, info: SystemInfo | null): void {
    if (!info || info.id !== sys.id) {
      return;
    }
    const patch: Partial<SystemEntry> = {};
    if (info.name && info.name !== sys.name) {
      patch.name = info.name;
    }
    if (info.publicUrl && info.publicUrl !== sys.publicUrl) {
      patch.publicUrl = info.publicUrl;
    }
    if (Object.keys(patch).length) {
      registry.update(sys.id, patch);
    }
  }

  private async probe(baseUrl: string, entry?: SystemEntry, ms?: number): Promise<SystemInfo> {
    const key = deviceKeyFor(entry ?? null);
    const headers: Record<string, string> = key ? { [DEVICE_HEADER]: key } : {};
    let req = this.http.get<SystemInfo>(`${baseUrl || location.origin}/api/v1/system`, { headers });
    if (ms) {
      req = req.pipe(timeout(ms));
    }
    const info = await firstValueFrom(req);
    if (!info || typeof info.id !== 'string' || !info.id) {
      throw new Error('not an IAUT system');
    }
    return { id: info.id, name: info.name || info.id, publicUrl: info.publicUrl || '' };
  }

  /**
   * Adds a system from a pasted/scanned link or address and makes it the active one. A link with a
   * one-time code also pairs this device for remote access (the kernel accepts it only from the home
   * network). A link for an already known system just updates its addresses, e.g. after its public
   * domain changed.
   */
  async pair(input: string): Promise<SystemEntry> {
    const link = parsePairingLink(input);
    if (!link) {
      throw new Error('invalid code');
    }
    const known = systems().find((s) => s.id === link.systemId);
    const bases = [link.url, link.publicUrl].filter((u): u is string => !!u && reachableFrom(u));
    if (!bases.length) {
      throw new InsecureAddressError(link.url);
    }
    let base: string | null = null;
    let info: SystemInfo | null = null;
    for (const b of bases) {
      try {
        info = await this.probe(b, known, b === link.url && bases.length > 1 ? LOCAL_PROBE_MS : undefined);
        base = b;
        break;
      } catch (e) {
        // A kernel that only answers paired devices (its tunnel) is still the right place to pair.
        if (isDeviceRequired(e)) {
          base = b;
          break;
        }
      }
    }
    if (!base && !known) {
      throw new Error('unreachable');
    }

    let paired: PairResponse | null = null;
    let codeError: PairingError | null = null;
    if (link.code && base) {
      try {
        paired = await this.redeem(base, link.code);
      } catch (e) {
        codeError = e instanceof PairingError ? e : new PairingError('pairing failed');
      }
    }
    const id = info?.id ?? paired?.system?.id ?? link.systemId ?? known?.id;
    if (!id) {
      if (codeError) {
        throw codeError;
      }
      throw new NeedsPairingError('this system only accepts paired devices');
    }
    if (paired?.system?.id && link.systemId && paired.system.id !== link.systemId) {
      throw new PairingError('the code belongs to another system');
    }
    const prev = systems().find((s) => s.id === id);
    // Same-origin systems are stored with an empty url so they follow the host the app is served from.
    const entry: SystemEntry = {
      id,
      name: info?.name ?? paired?.system?.name ?? prev?.name ?? id,
      url: prev && prev.url === '' ? '' : link.url,
      publicUrl: paired?.publicUrl || info?.publicUrl || link.publicUrl || prev?.publicUrl,
    };
    registry.upsert(entry);
    if (paired) {
      registry.setDeviceKey(id, paired.device.userName, paired.key);
      registry.update(id, { userName: paired.device.userName });
    }
    if (codeError) {
      throw codeError;
    }
    await this.select(id);
    return entry;
  }

  /** Turns a one-time code into this device's key. */
  private async redeem(baseUrl: string, code: string): Promise<PairResponse> {
    try {
      return await firstValueFrom(this.http.post<PairResponse>(`${baseUrl || location.origin}/api/v1/pair`, { code, name: deviceName() }));
    } catch (e) {
      const msg = e instanceof HttpErrorResponse ? (e.error as { error?: string } | null)?.error : undefined;
      throw new PairingError(msg || 'pairing failed');
    }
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
    if (this.embedded()) {
      return;
    }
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
    const id = activeSystem()?.id;
    if (id) {
      registry.update(id, { userName: r.user.name });
    }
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
  /** The kernel refused this phone through the tunnel (never paired, or unpaired by an admin). */
  deviceLocked(): void {
    this.deviceRequired.set(true);
    if (this.user()) {
      // The session token stays: it still works from home, where no device key is needed.
      this.setUser(null);
      void this.router.navigate(['/login']);
    }
  }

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
