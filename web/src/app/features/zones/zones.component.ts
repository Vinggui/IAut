import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { DeviceStore } from '../../core/device-store';
import { Device, Zone } from '../../core/models';
import { AuthService } from '../../service/auth.service';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { MasonryDirective } from '../../ui/masonry.directive';
import { SkeletonComponent } from '../../ui/skeleton.component';
import { DeviceCardComponent } from '../devices/device-card.component';
import { CardCommand } from '../devices/device-controls.component';
import { House3dComponent } from './house3d.component';
import { House3dService } from './house3d.service';

@Component({
  selector: 'app-zones',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MasonryDirective,
    FormsModule,
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TranslateModule,
    SkeletonComponent,
    DeviceCardComponent,
    House3dComponent,
  ],
  templateUrl: './zones.component.html',
  styleUrl: './zones.component.scss',
})
export class ZonesComponent implements OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  protected readonly auth = inject(AuthService);
  protected readonly devices = inject(DeviceStore);
  protected readonly house = inject(House3dService);
  private destroyed = false;

  protected readonly zones = signal<Zone[]>([]);
  private readonly activeZoneId = signal<string | null>(null);
  protected readonly activeIndex = computed(() => {
    const index = this.zones().findIndex((zone) => zone.id === this.activeZoneId());
    return Math.max(index, 0);
  });
  protected readonly activeZone = computed(() => this.zones()[this.activeIndex()]);
  private touchStart: { x: number; y: number } | null = null;
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly adding = signal(false);
  protected readonly deleting = signal<string | null>(null);
  protected readonly editing = signal<string | null>(null);
  protected readonly renaming = signal(false);
  protected readonly moving = signal<string | null>(null);

  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly name = this.fb.control('', [Validators.required, Validators.maxLength(60)]);
  protected readonly editName = this.fb.control('', [Validators.required, Validators.maxLength(60)]);

  constructor() {
    void this.load();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.devices.stop();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      const [zones] = await Promise.all([
        firstValueFrom(this.http.get<Zone[]>('/api/v1/zones')),
        this.devices.load(),
      ]);
      this.zones.set(zones);
      if (!zones.some((zone) => zone.id === this.activeZoneId())) {
        this.activeZoneId.set(zones[0]?.id ?? null);
      }
      if (!this.destroyed) this.devices.watch();
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected navigate(offset: number): void {
    if (this.editing() !== null) return;
    const next = this.zones()[this.activeIndex() + offset];
    if (next) this.activeZoneId.set(next.id);
  }

  protected startSwipe(event: TouchEvent): void {
    const target = event.target;
    if (event.touches.length !== 1 || (target instanceof Element && target.closest('button, input, select, textarea, a, mat-slider, mat-slide-toggle, [role="slider"], [role="switch"]'))) {
      this.touchStart = null;
      return;
    }
    this.touchStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }

  protected endSwipe(event: TouchEvent): void {
    const start = this.touchStart;
    this.touchStart = null;
    if (!start || event.changedTouches.length !== 1 || event.touches.length !== 0) return;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy)) this.navigate(dx < 0 ? 1 : -1);
  }

  protected cancelSwipe(): void {
    this.touchStart = null;
  }

  protected startRename(z: Zone): void {
    this.editName.setValue(z.name);
    this.editing.set(z.id);
  }

  protected async rename(z: Zone): Promise<void> {
    const name = this.editName.value.trim();
    if (!name || this.editName.invalid || this.renaming()) return;
    this.renaming.set(true);
    try {
      const updated = await firstValueFrom(this.http.patch<Zone>(`/api/v1/zones/${encodeURIComponent(z.id)}`, { name }));
      this.zones.update((zones) => zones.map((item) => item.id === z.id ? updated : item).sort((a, b) => a.name.localeCompare(b.name)));
      this.editing.set(null);
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.renaming.set(false);
    }
  }

  protected zoneName(id?: string): string {
    return this.zones().find((zone) => zone.id === id)?.name ?? this.t.instant('devices.noZone');
  }

  protected onZonesCreated(created: Zone[]): void {
    this.zones.update((zones) => [...zones, ...created].sort((a, b) => a.name.localeCompare(b.name)));
    if (!this.activeZoneId() && created.length) this.activeZoneId.set(created[0].id);
  }

  protected zoneDevices(id: string): Device[] {
    return this.devices.devices().filter((device) => device.zoneId === id);
  }

  protected async assign(event: Event, zoneId: string): Promise<void> {
    const select = event.target as HTMLSelectElement;
    if (!select.value) return;
    const device = this.devices.devices().find((item) => item.key === select.value);
    select.value = '';
    if (!device) {
      this.notify('error.notFound');
      return;
    }
    await this.move(device, zoneId);
  }

  protected async move(device: Device, zoneId: string): Promise<void> {
    if (this.moving()) return;
    this.moving.set(device.key);
    try {
      await this.devices.setZone(device, zoneId);
    } catch (e) {
      this.notify(errorKey(e));
      await this.devices.load();
    } finally {
      this.moving.set(null);
    }
  }

  protected async send(device: Device, command: CardCommand): Promise<void> {
    try {
      await this.devices.command(device, command.io, command.value);
    } catch (e) {
      this.notify(errorKey(e));
      await this.devices.load();
    }
  }

  protected async add(): Promise<void> {
    const name = this.name.value.trim();
    if (!name || this.adding() || this.editing() !== null) {
      return;
    }
    this.adding.set(true);
    try {
      const z = await firstValueFrom(this.http.post<Zone>('/api/v1/zones', { name }));
      this.zones.update((l) => [...l, z].sort((a, b) => a.name.localeCompare(b.name)));
      this.activeZoneId.set(z.id);
      this.name.reset('');
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.adding.set(false);
    }
  }

  protected async remove(z: Zone): Promise<void> {
    const ok = await firstValueFrom(
      this.dialog
        .open(ConfirmDialogComponent, {
          data: {
            title: this.t.instant('zones.deleteTitle'),
            message: this.t.instant('zones.deleteMessage', { name: z.name }),
            confirm: this.t.instant('common.delete'),
          },
        })
        .afterClosed(),
    );
    if (!ok) {
      return;
    }
    this.deleting.set(z.id);
    try {
      await firstValueFrom(this.http.delete(`/api/v1/zones/${z.id}`));
      const current = this.zones();
      const index = current.findIndex((item) => item.id === z.id);
      if (this.activeZoneId() === z.id) {
        this.activeZoneId.set((current[index + 1] ?? current[index - 1])?.id ?? null);
      }
      this.zones.update((l) => l.filter((x) => x.id !== z.id));
      if (this.editing() === z.id) this.editing.set(null);
      await this.devices.load();
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.deleting.set(null);
    }
  }

  private notify(key: string): void {
    this.snack.open(this.t.instant(key), this.t.instant('common.close'));
  }
}
