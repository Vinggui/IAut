import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { session } from './session';
import { activeSystem } from './systems';
import { Device } from './models';
import { NetworkStateService } from './network-state.service';

interface StreamEvent {
  kind: 'state' | 'catalog';
  device?: string;
  io?: string;
  value?: string;
}

/** Device catalogue plus live state. Commands are optimistic-free: the UI shows "pending" until the driver answers. */
@Injectable({ providedIn: 'root' })
export class DeviceStore {
  private readonly http = inject(HttpClient);
  private readonly net = inject(NetworkStateService);

  readonly devices = signal<Device[]>([]);
  readonly loading = signal(true);
  readonly failed = signal(false);
  readonly live = signal(false);
  /** Keys "device|io" currently waiting for a driver answer. */
  readonly pending = signal<ReadonlySet<string>>(new Set());
  readonly zoneIds = computed(() => new Set(this.devices().map((d) => d.zoneId ?? '')));

  private abort?: AbortController;
  private watching = false;

  async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      this.devices.set(await firstValueFrom(this.http.get<Device[]>('/api/v1/devices')));
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  /** Starts the live stream and keeps it alive (with back-off) until stop(). */
  watch(): void {
    if (this.watching) {
      return;
    }
    this.watching = true;
    void this.loop();
  }

  stop(): void {
    this.watching = false;
    this.abort?.abort();
    this.live.set(false);
  }

  async command(device: Device, io: string, value: string): Promise<void> {
    const k = device.key + '|' + io;
    this.pending.update((s) => new Set(s).add(k));
    try {
      await firstValueFrom(this.http.post(`/api/v1/devices/${device.key}/commands`, { io, value }));
    } finally {
      this.pending.update((s) => {
        const n = new Set(s);
        n.delete(k);
        return n;
      });
    }
  }

  async setZone(device: Device, zoneId: string): Promise<void> {
    await firstValueFrom(this.http.put(`/api/v1/devices/${device.key}/zone`, { zoneId }));
    this.devices.update((l) => l.map((d) => (d.key === device.key ? { ...d, zoneId: zoneId || undefined } : d)));
  }

  private apply(e: StreamEvent): void {
    if (e.kind === 'catalog') {
      void this.load();
      return;
    }
    this.devices.update((l) =>
      l.map((d) =>
        d.key !== e.device ? d : { ...d, ios: d.ios.map((i) => (i.id === e.io ? { ...i, value: e.value ?? '' } : i)) },
      ),
    );
  }

  private async loop(): Promise<void> {
    let delay = 1000;
    while (this.watching) {
      this.abort = new AbortController();
      try {
        const res = await fetch((activeSystem()?.url ?? '') + '/api/v1/events', {
          headers: { Authorization: 'Bearer ' + (session.get() ?? ''), Accept: 'text/event-stream' },
          signal: this.abort.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error('stream ' + res.status);
        }
        this.live.set(true);
        this.net.serverReachable.set(true);
        delay = 1000;
        await this.read(res.body);
      } catch {
        /* reconnect below */
      }
      this.live.set(false);
      if (!this.watching) {
        return;
      }
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 15000);
      // Anything may have changed while we were away.
      if (this.watching) {
        void this.load();
      }
    }
  }

  private async read(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        return;
      }
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block.split('\n').find((l) => l.startsWith('data: '));
        if (data) {
          try {
            this.apply(JSON.parse(data.slice(6)) as StreamEvent);
          } catch {
            /* ignore malformed event */
          }
        }
      }
    }
  }
}
