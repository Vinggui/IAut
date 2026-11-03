import { Injectable, computed, signal } from '@angular/core';

/**
 * Tracks in-flight requests (for the global progress bar) and whether the
 * kernel is reachable, so the UI can always say what is happening instead of
 * looking frozen.
 */
@Injectable({ providedIn: 'root' })
export class NetworkStateService {
  private readonly pending = signal(0);
  readonly browserOnline = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  readonly serverReachable = signal(true);

  readonly busy = computed(() => this.pending() > 0);
  readonly offline = computed(() => !this.browserOnline() || !this.serverReachable());

  constructor() {
    window.addEventListener('online', () => this.browserOnline.set(true));
    window.addEventListener('offline', () => this.browserOnline.set(false));
  }

  begin(): void {
    this.pending.update((n) => n + 1);
  }

  end(): void {
    this.pending.update((n) => Math.max(0, n - 1));
  }
}
