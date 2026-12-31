import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslateModule } from '@ngx-translate/core';

import { Device } from '../../core/models';
import { DeviceConfigDialogComponent } from './device-config-dialog.component';
import { CardCommand, DeviceControlsComponent } from './device-controls.component';

/** Generic card: the inputs and outputs the user chose to see, and a button to reach all of them. */
@Component({
  selector: 'app-device-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    TranslateModule,
    DeviceControlsComponent,
  ],
  template: `
    <mat-card appearance="outlined" [class.offline]="!device().online" [attr.data-testid]="'device-' + device().key">
      <mat-card-header>
        <mat-icon mat-card-avatar>{{ device().icon || 'devices_other' }}</mat-icon>
        <mat-card-title>{{ device().name }}</mat-card-title>
        <mat-card-subtitle>
          @if (device().online) {
            <span class="status-dot online" aria-hidden="true"></span>
            <span class="status-text">{{ 'devices.online' | translate }}</span>
            <span aria-hidden="true"> · </span>
            {{ device().driverId }}
          } @else {
            <span class="status-dot" aria-hidden="true"></span>
            {{ 'devices.offline' | translate }}
          }
        </mat-card-subtitle>
        <button mat-icon-button type="button" class="configure" (click)="configure()" data-testid="device-configure"
          [attr.aria-label]="'devices.configureNamed' | translate: { name: device().name }">
          <mat-icon>settings</mat-icon>
        </button>
      </mat-card-header>
      <mat-card-content>
        <app-device-controls [device]="device()" [ios]="shown()" [pending]="pending()" (send)="send.emit($event)" />
        @if (device().ios.length === 0) {
          <p class="empty-ios">{{ 'devices.noControls' | translate }}</p>
        }
      </mat-card-content>
      @if (admin() && (zones().length || (device().aiEnabled && hasInputs()))) {
        <mat-card-actions class="footer">
          @if (zones().length) {
            <label class="zone-label">
              {{ 'devices.zone' | translate }}
              <select (change)="zone.emit($any($event.target).value)" data-testid="zone-select">
                <option value="" [selected]="!device().zoneId">{{ 'devices.noZone' | translate }}</option>
                @for (z of zones(); track z.id) {
                  <option [value]="z.id" [selected]="z.id === device().zoneId">{{ z.name }}</option>
                }
              </select>
            </label>
          }
          @if (device().aiEnabled && hasInputs()) {
            <button mat-button type="button" (click)="aiSecurity.emit()" data-testid="device-ai-security">
              <mat-icon>smart_toy</mat-icon>{{ 'inputAi.button' | translate }}
            </button>
          }
        </mat-card-actions>
      }
    </mat-card>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    mat-card { box-sizing: border-box; }
    mat-card-header { align-items: center; padding: 1.25rem var(--device-card-header-end, 0.75rem) 0 1.25rem; }
    .configure { flex: none; margin: -0.25rem 0 -0.25rem auto; color: var(--mat-sys-on-surface-variant); }
    mat-card-title { font-size: 1rem; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
    mat-card-subtitle { margin-top: 0.25rem; font-size: 0.75rem; }
    mat-card-content { padding: 1rem 1.25rem; }
    .status-dot { display: inline-block; width: 7px; height: 7px; margin-right: 0.35rem; border-radius: 50%; background: var(--mat-sys-outline); vertical-align: middle; }
    .status-dot.online { background: var(--iaut-accent); }
    .status-text { color: var(--iaut-accent); }
    .empty-ios { margin: 0; padding-top: 0.75rem; border-top: 1px solid var(--iaut-line); color: var(--mat-sys-on-surface-variant); }
    .footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: auto; padding: 0 1.25rem 1.25rem; }
    .zone-label { display: flex; flex: 1 1 10rem; gap: 0.75rem; align-items: center; min-width: 0; color: var(--mat-sys-on-surface-variant); font-size: 0.875rem; }
    .zone-label select { flex: 0 1 auto; min-width: 0; }
  `,
})
export class DeviceCardComponent {
  private readonly dialog = inject(MatDialog);
  readonly device = input.required<Device>();
  readonly pending = input<ReadonlySet<string>>(new Set());
  readonly zones = input<{ id: string; name: string }[]>([]);
  readonly admin = input(false);
  readonly send = output<CardCommand>();
  readonly zone = output<string>();
  readonly aiSecurity = output<void>();
  protected readonly hasInputs = computed(() => this.device().ios.some((io) => io.writable));

  protected readonly shown = computed(() => {
    const { ios, hiddenIos } = this.device();
    return hiddenIos?.length ? ios.filter((io) => !hiddenIos.includes(io.id)) : ios;
  });

  protected configure(): void {
    this.dialog.open(DeviceConfigDialogComponent, { data: this.device().key, width: '560px', maxWidth: '95vw', maxHeight: '90dvh' });
  }
}
