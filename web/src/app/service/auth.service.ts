import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject, firstValueFrom } from 'rxjs';

import { LoginResponse, User } from '../core/models';
import { session } from '../core/session';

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

  private initPromise?: Promise<void>;

  init(): Promise<void> {
    this.initPromise ??= this.restore();
    return this.initPromise;
  }

  private async restore(): Promise<void> {
    try {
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
