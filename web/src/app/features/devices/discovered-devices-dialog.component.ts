import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { DeviceStore } from '../../core/device-store';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';

interface DiscoveryOption {
  key: string;
  driverId: string;
  name: string;
  online: boolean;
}

interface Discovery {
  name: string;
  options: DiscoveryOption[];
}

@Component({
  selector: 'app-discovered-devices-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule, MatProgressSpinnerModule, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ 'discovery.title' | translate }}</h2>
    <mat-dialog-content>
      <p>{{ 'discovery.hint' | translate }}</p>
      <label class="filter">{{ 'discovery.filter' | translate }}
        <select [value]="driver()" (change)="driver.set($any($event.target).value)" data-testid="discovery-filter">
          <option value="">{{ 'discovery.allDrivers' | translate }}</option>
          @for (id of drivers(); track id) { <option [value]="id">{{ id }}</option> }
        </select>
      </label>
      @if (loading()) {
        <p role="status"><mat-spinner diameter="18" /> {{ 'discovery.loading' | translate }}</p>
      } @else if (error()) {
        <p role="alert">{{ error() }}</p>
      } @else if (visible().length === 0) {
        <p data-testid="discovery-empty">{{ 'discovery.empty' | translate }}</p>
      } @else {
        @for (item of visible(); track item.options[0].key) {
          <article class="candidate" data-testid="discovery-device">
            <strong>{{ item.name }}</strong>
            <div class="sources">
              @for (option of item.options; track option.key) {
                <button mat-stroked-button type="button" class="source" [disabled]="adding() || !option.online"
                  (click)="add(option)" [attr.data-testid]="'discovery-add-' + option.key">
                  {{ option.driverId }} · {{ (option.online ? 'discovery.addUsing' : 'discovery.offline') | translate }}
                </button>
              }
            </div>
          </article>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="load()" [disabled]="loading() || adding()">{{ 'discovery.refresh' | translate }}</button>
      <button mat-button mat-dialog-close [disabled]="adding()">{{ 'common.close' | translate }}</button>
    </mat-dialog-actions>
  `,
  styles: `
    .filter { display: grid; gap: .25rem; }
    select { padding: .5rem; max-width: 100%; }
    .candidate { padding: .75rem 0; border-bottom: 1px solid var(--mat-sys-outline-variant); }
    .sources { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .5rem; }
    mat-spinner { display: inline-block; vertical-align: middle; }
  `,
})
export class DiscoveredDevicesDialogComponent {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly ref = inject(MatDialogRef<DiscoveredDevicesDialogComponent>);
  private readonly t = inject(TranslateService);
  private readonly store = inject(DeviceStore);
  protected readonly discoveries = signal<Discovery[]>([]);
  protected readonly driver = signal('');
  protected readonly loading = signal(false);
  protected readonly adding = signal(false);
  protected readonly error = signal('');
  protected readonly drivers = computed(() => [...new Set(this.discoveries().flatMap((d) => d.options.map((o) => o.driverId)))].sort());
  protected readonly visible = computed(() => this.discoveries().filter((d) => !this.driver() || d.options.some((o) => o.driverId === this.driver())));

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      this.discoveries.set(await firstValueFrom(this.http.get<Discovery[]>('/api/v1/discoveries')));
    } catch (e) {
      this.error.set(this.t.instant(errorKey(e)));
    } finally {
      this.loading.set(false);
    }
  }

  protected async add(option: DiscoveryOption): Promise<void> {
    if (this.adding()) return;
    this.adding.set(true);
    try {
      const confirmed = await firstValueFrom(this.dialog.open(ConfirmDialogComponent, {
        data: {
          title: this.t.instant('discovery.confirmTitle'),
          message: this.t.instant('discovery.confirmMessage', { name: option.name, driver: option.driverId }),
          confirm: this.t.instant('discovery.confirm'),
        },
        maxWidth: '95vw',
      }).afterClosed());
      if (!confirmed) return;
      this.ref.disableClose = true;
      this.error.set('');
      const [driver, ...device] = option.key.split('/');
      await firstValueFrom(this.http.post(`/api/v1/discoveries/${encodeURIComponent(driver)}/${encodeURIComponent(device.join('/'))}`, {}));
      await this.store.load();
      await this.load();
    } catch (e) {
      this.error.set(this.t.instant(errorKey(e)));
    } finally {
      this.ref.disableClose = false;
      this.adding.set(false);
    }
  }
}
