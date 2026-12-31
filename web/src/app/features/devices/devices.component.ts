import { ChangeDetectionStrategy, Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { DeviceStore } from '../../core/device-store';
import { Device, Zone } from '../../core/models';
import { AuthService } from '../../service/auth.service';
import { openRelayedPage } from '../drivers/open-relayed-page';
import { SkeletonComponent } from '../../ui/skeleton.component';
import { CardCommand, DeviceCardComponent } from './device-card.component';
import { InputAiSecurityDialogComponent } from './input-ai-security-dialog.component';
import { DiscoveredDevicesDialogComponent } from './discovered-devices-dialog.component';

@Component({
  selector: 'app-devices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatCardModule, MatIconModule, TranslateModule, SkeletonComponent, DeviceCardComponent],
  templateUrl: './devices.component.html',
  styleUrl: './devices.component.scss',
})
export class DevicesComponent implements OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);
  protected readonly store = inject(DeviceStore);

  protected readonly zones = signal<Zone[]>([]);
  protected readonly onlineCount = computed(() => this.store.devices().filter((device) => device.online).length);

  protected readonly groups = computed(() => {
    const zones = this.zones();
    const devs = this.store.devices();
    const out: { id: string; name: string | null; devices: Device[] }[] = [];
    for (const z of zones) {
      const d = devs.filter((x) => x.zoneId === z.id);
      if (d.length) {
        out.push({ id: z.id, name: z.name, devices: d });
      }
    }
    const rest = devs.filter((x) => !x.zoneId || !zones.some((z) => z.id === x.zoneId));
    if (rest.length) {
      out.push({ id: '', name: out.length ? null : '', devices: rest });
    }
    return out;
  });

  constructor() {
    void this.init();
  }

  ngOnDestroy(): void {
    this.store.stop();
  }

  protected async init(): Promise<void> {
    void firstValueFrom(this.http.get<Zone[]>('/api/v1/zones')).then((z) => this.zones.set(z), () => undefined);
    await this.store.load();
    this.store.watch();
  }

  protected async send(d: Device, c: CardCommand): Promise<void> {
    try {
      await this.store.command(d, c.io, c.value);
    } catch (e) {
      this.notify(errorKey(e));
      // Re-sync so a toggle that did not take effect snaps back.
      void this.store.load();
    }
  }

  protected async place(d: Device, zoneId: string): Promise<void> {
    try {
      await this.store.setZone(d, zoneId);
    } catch (e) {
      this.notify(errorKey(e));
      void this.store.load();
    }
  }

  protected async configureAI(d: Device): Promise<void> {
    const ref = this.dialog.open(InputAiSecurityDialogComponent, { data: d, width: '560px', maxWidth: '95vw' });
    if (await firstValueFrom(ref.afterClosed())) {
      await this.store.load();
    }
  }

  protected openSettings(d: Device): void {
    openRelayedPage(this.router, ['/devices', d.driverId, d.id, 'page'], d.name);
  }

  protected discover(): void {
    this.dialog.open(DiscoveredDevicesDialogComponent, { width: '600px', maxWidth: '95vw', maxHeight: '90dvh' });
  }

  private notify(key: string): void {
    this.snack.open(this.t.instant(key), this.t.instant('common.close'), { duration: 4000 });
  }
}
