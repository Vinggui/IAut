import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { activeSystem, apiBase, apiHeaders } from './systems';
import { Device } from './models';
import { NetworkStateService } from './network-state.service';
import { session } from './session';

interface StreamEvent {
  kind: 'state' | 'catalog';
  device?: string;
  io?: string;
  value?: string;
}

interface SliderCommand {
  next?: string;
  systemId: string | undefined;
  base: string;
  token: string | null;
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
  private cardSaves: Promise<void> = Promise.resolve();
  private readonly sliderCommands = new Map<string, SliderCommand>();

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
    if (device.ios.find((item) => item.id === io)?.type === 'slider') {
      const systemId = activeSystem()?.id;
      const base = apiBase();
      const token = session.get();
      const current = this.sliderCommands.get(k);
      if (current && current.systemId === systemId && current.base === base && current.token === token) {
        current.next = value;
        return;
      }
      const state: SliderCommand = { systemId, base, token };
      this.sliderCommands.set(k, state);
      this.pending.update((s) => new Set(s).add(k));
      try {
        let next: string | undefined = value;
        while (next !== undefined) {
          const currentDevice = this.devices().find((item) => item.key === device.key);
          if (activeSystem()?.id !== systemId || apiBase() !== base || session.get() !== token ||
              !currentDevice?.online || !currentDevice.canControl ||
              !currentDevice.ios.some((item) => item.id === io && item.writable && item.type === 'slider')) {
            break;
          }
          state.next = undefined;
          await firstValueFrom(this.http.post(`/api/v1/devices/${device.key}/commands`, { io, value: next }));
          next = state.next;
        }
      } finally {
        if (this.sliderCommands.get(k) === state) {
          this.sliderCommands.delete(k);
          this.pending.update((s) => {
            const n = new Set(s);
            n.delete(k);
            return n;
          });
        }
      }
      return;
    }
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

  /** Renames a device for all users; an empty name goes back to the driver's. */
  async rename(device: Device, name: string): Promise<void> {
    await firstValueFrom(this.http.put(`/api/v1/devices/${device.key}/name`, { name }));
    const original = device.driverName ?? device.name;
    const next = name || original;
    this.devices.update((l) =>
      l.map((d) => (d.key === device.key ? { ...d, name: next, driverName: next === original ? undefined : original } : d)),
    );
  }

  /** Chooses what the signed-in user sees on the device's card. Changes show at once and are saved in order. */
  showIOs(key: string, show: Record<string, boolean>): Promise<void> {
    this.devices.update((l) =>
      l.map((d) => {
        if (d.key !== key) return d;
        const kept = (d.hiddenIos ?? []).filter((id) => !(id in show));
        return { ...d, hiddenIos: [...kept, ...Object.keys(show).filter((id) => !show[id])] };
      }),
    );
    const save = this.cardSaves.then(async () => {
      await firstValueFrom(this.http.patch(`/api/v1/devices/${key}/card`, { show }));
    });
    this.cardSaves = save.catch(() => undefined);
    return save;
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
        const res = await fetch(apiBase() + '/api/v1/events', {
          headers: apiHeaders({ Accept: 'text/event-stream' }),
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
