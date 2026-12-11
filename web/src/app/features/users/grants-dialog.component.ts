import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { Device, Grant, Level, Service, User, Zone } from '../../core/models';
import { SkeletonComponent } from '../../ui/skeleton.component';

type Choice = 'none' | Level;
type OverrideChoice = 'inherit' | Level | 'deny';

@Component({
  selector: 'app-grants-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatButtonToggleModule, MatDialogModule, MatProgressSpinnerModule, TranslateModule, SkeletonComponent],
  template: `
    <h2 mat-dialog-title>{{ 'users.permissionsFor' | translate: { name: user.displayName || user.name } }}</h2>
    <mat-dialog-content>
      @if (loading()) {
        <div class="rows" data-testid="grants-loading">
          <app-skeleton height="2.5rem" />
          <app-skeleton height="2.5rem" />
        </div>
      } @else if (error()) {
        <p class="error" role="alert">{{ error()! | translate }}</p>
        <button mat-button type="button" (click)="load()">{{ 'common.retry' | translate }}</button>
      } @else {
        <h3>{{ 'users.zonePermissions' | translate }}</h3>
        @if (zones().length === 0) {
          <p>{{ 'users.noZones' | translate }}</p>
        }
        <div class="rows">
          @for (z of zones(); track z.id) {
            <div class="row">
              <span class="zone">{{ z.name }}</span>
              <mat-button-toggle-group
                [value]="choices()[z.id] ?? 'none'"
                (change)="set(z.id, $event.value)"
                [attr.aria-label]="z.name"
                hideSingleSelectionIndicator
              >
                <mat-button-toggle value="none">{{ 'users.access.none' | translate }}</mat-button-toggle>
                <mat-button-toggle value="read">{{ 'users.access.read' | translate }}</mat-button-toggle>
                <mat-button-toggle value="control" [disabled]="user.role === 'guest'">{{ 'users.access.control' | translate }}</mat-button-toggle>
              </mat-button-toggle-group>
            </div>
          }
        </div>
        <h3>{{ 'users.deviceOverrides' | translate }}</h3>
        <p>{{ 'users.overrideHint' | translate }}</p>
        @if (deviceRows().length === 0) {
          <p>{{ 'users.noDevices' | translate }}</p>
        }
        <div class="rows">
          @for (device of deviceRows(); track device.key) {
            <div class="row">
              <div>
                <span class="zone">{{ device.name }}</span>
                <div class="device-detail">{{ device.key }}@if (!device.available) { · {{ 'users.deviceUnavailable' | translate }} }</div>
                @if (legacyGrant(device.key); as grant) {
                  <div class="device-detail">{{ 'users.existingDeviceGrant' | translate: { level: ('users.access.' + grant.level | translate) } }}</div>
                }
              </div>
              <label>
                <span class="visually-hidden">{{ 'users.overrideFor' | translate: { name: device.name, key: device.key } }}</span>
                <select #override [value]="overrides()[device.key] ?? 'inherit'" (change)="setOverride(device.key, override.value)"
                  [attr.data-testid]="'device-override-' + device.key">
                  <option value="inherit">{{ 'users.access.inherit' | translate }}</option>
                  <option value="deny">{{ 'users.access.deny' | translate }}</option>
                  <option value="read">{{ 'users.access.read' | translate }}</option>
                  <option value="control" [disabled]="user.role === 'guest'">{{ 'users.access.control' | translate }}</option>
                </select>
              </label>
            </div>
          }
        </div>
        <h3>{{ 'services.permissions' | translate }}</h3>
        @for (service of serviceRows(); track service.key) {
          <div class="row">
            <span>{{ service.name }} · {{ service.key }}</span>
            <mat-button-toggle-group [value]="serviceChoices()[service.key] ?? 'none'"
              (change)="setService(service.key, $event.value)" [attr.aria-label]="service.name" hideSingleSelectionIndicator>
              <mat-button-toggle value="none">{{ 'users.access.none' | translate }}</mat-button-toggle>
              <mat-button-toggle value="read">{{ 'users.access.read' | translate }}</mat-button-toggle>
              <mat-button-toggle value="control" [disabled]="user.role === 'guest'">{{ 'users.access.control' | translate }}</mat-button-toggle>
            </mat-button-toggle-group>
          </div>
        }
        @if (saveError()) {
          <p class="error" role="alert">{{ saveError()! | translate }}</p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>{{ 'common.cancel' | translate }}</button>
      <button mat-flat-button (click)="save()" [disabled]="loading() || saving() || !!error()" data-testid="grants-save">
        @if (saving()) {
          <mat-spinner diameter="20" />
        }
        {{ 'common.save' | translate }}
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .rows { display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; }
    .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
    .zone { font: var(--mat-sys-title-small); }
    .device-detail { color: var(--mat-sys-on-surface-variant); font-size: 0.875rem; overflow-wrap: anywhere; }
    select { background: var(--mat-sys-surface-container); color: var(--mat-sys-on-surface); border: 1px solid var(--mat-sys-outline-variant); border-radius: 8px; padding: 0.5rem; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
    .error { color: var(--iaut-error); }
    mat-spinner { display: inline-block; margin-right: 0.5rem; }
  `,
})
export class GrantsDialogComponent {
  protected readonly user = inject<User>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<GrantsDialogComponent>);
  private readonly http = inject(HttpClient);

  protected readonly zones = signal<Zone[]>([]);
  private readonly devices = signal<Device[]>([]);
  private readonly services = signal<Service[]>([]);
  protected readonly serviceChoices = signal<Record<string, Choice>>({});
  protected readonly serviceRows = computed(() => {
    const services = this.services();
    const keys = new Set(services.map((service) => service.key));
    return [...services.map((service) => ({ key: service.key, name: service.name })),
      ...Object.keys(this.serviceChoices()).filter((key) => !keys.has(key)).map((key) => ({ key, name: key }))];
  });
  protected readonly choices = signal<Record<string, Choice>>({});
  protected readonly overrides = signal<Record<string, OverrideChoice>>({});
  private readonly deviceGrants = signal<Grant[]>([]);
  protected readonly deviceRows = computed(() => {
    const devices = this.devices();
    const keys = new Set(devices.map((device) => device.key));
    const rows = devices.map((device) => ({ key: device.key, name: device.name || device.key, available: true }));
    for (const key of [...Object.keys(this.overrides()), ...this.deviceGrants().map((grant) => grant.scopeId)]) {
      if (!keys.has(key)) {
        keys.add(key);
        rows.push({ key, name: key, available: false });
      }
    }
    return rows;
  });
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly saveError = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [zones, devices, services, grants] = await Promise.all([
        firstValueFrom(this.http.get<Zone[]>('/api/v1/zones')),
        firstValueFrom(this.http.get<Device[]>('/api/v1/devices')),
        firstValueFrom(this.http.get<Service[]>('/api/v1/services')),
        firstValueFrom(this.http.get<Grant[]>(`/api/v1/users/${this.user.id}/grants`)),
      ]);
      this.zones.set(zones);
      this.devices.set(devices);
      this.services.set(services);
      const serviceChoices: Record<string, Choice> = {};
      for (const grant of grants) if (grant.scope === 'service') serviceChoices[grant.scopeId] = grant.level;
      this.serviceChoices.set(serviceChoices);
      this.deviceGrants.set(grants.filter((g) => g.scope === 'device'));
      const map: Record<string, Choice> = {};
      for (const g of grants.filter((x) => x.scope === 'zone')) {
        map[g.scopeId] = g.level;
      }
      this.choices.set(map);
      const overrides: Record<string, OverrideChoice> = {};
      for (const g of grants.filter((x) => x.scope === 'device_override')) {
        overrides[g.scopeId] = g.level;
      }
      this.overrides.set(overrides);
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected set(zoneId: string, choice: Choice): void {
    this.choices.update((c) => ({ ...c, [zoneId]: choice }));
  }

  protected setService(key: string, choice: Choice): void {
    this.serviceChoices.update((choices) => ({ ...choices, [key]: choice }));
  }

  protected legacyGrant(key: string): Grant | undefined {
    return this.deviceGrants().find((grant) => grant.scopeId === key);
  }

  protected setOverride(key: string, value: string): void {
    if (value !== 'inherit' && value !== 'deny' && value !== 'read' && value !== 'control') {
      this.saveError.set('error.generic');
      return;
    }
    this.overrides.update((choices) => ({ ...choices, [key]: value }));
  }

  protected async save(): Promise<void> {
    this.saving.set(true);
    this.saveError.set(null);
    const grants: Grant[] = [...this.deviceGrants()];
    for (const [scopeId, level] of Object.entries(this.serviceChoices())) {
      if (level !== 'none') grants.push({ scope: 'service', scopeId, level });
    }
    for (const [scopeId, level] of Object.entries(this.choices())) {
      if (level !== 'none') grants.push({ scope: 'zone', scopeId, level });
    }
    for (const [scopeId, level] of Object.entries(this.overrides())) {
      if (level !== 'inherit') grants.push({ scope: 'device_override', scopeId, level });
    }
    try {
      await firstValueFrom(this.http.put(`/api/v1/users/${this.user.id}/grants`, grants));
      this.ref.close(true);
    } catch (e) {
      this.saveError.set(errorKey(e));
    } finally {
      this.saving.set(false);
    }
  }
}
