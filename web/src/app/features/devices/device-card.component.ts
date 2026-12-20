import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSliderModule } from '@angular/material/slider';
import { TranslateModule } from '@ngx-translate/core';

import { Device, DeviceIO } from '../../core/models';

export interface CardCommand {
  io: string;
  value: string;
}

const isOn = (v?: string) => ['on', 'true', '1'].includes((v ?? '').toLowerCase());

/** Generic card: renders one control per IO according to its type. */
@Component({
  selector: 'app-device-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSlideToggleModule,
    MatSliderModule,
    TranslateModule,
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
      </mat-card-header>
      <mat-card-content>
        @for (io of device().ios; track io.id) {
          <div class="io" [attr.data-testid]="'io-' + io.id">
            <span class="io-name">{{ io.name || io.id }}</span>
            @if (!enabled(io)) {
              <span class="value">{{ io.value || '—' }}</span>
            } @else {
              @switch (io.type) {
                @case ('toggle') {
                  <mat-slide-toggle
                    [checked]="on(io.value)"
                    [disabled]="busy(io)"
                    (change)="send.emit({ io: io.id, value: $event.checked ? 'on' : 'off' })"
                    [attr.aria-label]="io.name || io.id"
                  />
                }
                @case ('button') {
                  <button mat-stroked-button type="button" [disabled]="busy(io)" (click)="send.emit({ io: io.id, value: 'press' })">
                    {{ io.name || io.id }}
                  </button>
                }
                @case ('slider') {
                  <mat-slider class="slider" [min]="range(io)[0]" [max]="range(io)[1]" [step]="range(io)[2]">
                    <input matSliderThumb [value]="sliderValues()[io.id] ?? +(io.value || 0)"
                      (input)="slide(io, +$any($event.target).value)" (valueChange)="slide(io, $event)"
                      (dragStart)="startSliding(io)" (dragEnd)="stopSliding(io, $event.value)"
                      (pointercancel)="stopSliding(io, +$any($event.target).value)"
                      [attr.aria-label]="io.name || io.id" />
                  </mat-slider>
                }
                @default {
                  <mat-form-field subscriptSizing="dynamic" class="text-field">
                    <input
                      matInput
                      [value]="io.value ?? ''"
                      [disabled]="busy(io)"
                      (keydown.enter)="send.emit({ io: io.id, value: $any($event.target).value })"
                      [attr.aria-label]="io.name || io.id"
                    />
                  </mat-form-field>
                }
              }
            }
            @if (busy(io)) {
              <mat-progress-bar mode="indeterminate" class="io-busy" />
            }
          </div>
        }
        @if (device().ios.length === 0) {
          <p class="empty-ios">{{ 'devices.noControls' | translate }}</p>
        }
      </mat-card-content>
      @if (admin() && device().aiEnabled && hasInputs()) {
        <mat-card-actions>
          <button mat-button type="button" (click)="aiSecurity.emit()" data-testid="device-ai-security">
            <mat-icon>smart_toy</mat-icon>{{ 'inputAi.button' | translate }}
          </button>
        </mat-card-actions>
      }
      @if (admin() && zones().length) {
        <mat-card-actions>
          <label class="zone-label">
            {{ 'devices.zone' | translate }}
            <select class="zone-select" [value]="device().zoneId ?? ''" (change)="zone.emit($any($event.target).value)" data-testid="zone-select">
              <option value="">{{ 'devices.noZone' | translate }}</option>
              @for (z of zones(); track z.id) {
                <option [value]="z.id">{{ z.name }}</option>
              }
            </select>
          </label>
        </mat-card-actions>
      }
    </mat-card>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    mat-card { height: 100%; box-sizing: border-box; }
    mat-card-header { align-items: center; padding: 1.25rem 1.25rem 0; }
    mat-icon[mat-card-avatar] { display: grid; place-items: center; width: 48px; height: 48px; margin-bottom: 0; border-radius: 15px; background: var(--iaut-surface-soft); color: var(--iaut-accent); }
    mat-card-title { font-size: 1rem; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
    mat-card-subtitle { margin-top: 0.25rem; font-size: 0.75rem; }
    mat-card-content { padding: 1rem 1.25rem; }
    .status-dot { display: inline-block; width: 7px; height: 7px; margin-right: 0.35rem; border-radius: 50%; background: var(--mat-sys-outline); vertical-align: middle; }
    .status-dot.online { background: var(--iaut-accent); }
    .status-text { color: var(--iaut-accent); }
    .io { position: relative; display: flex; align-items: center; justify-content: space-between; gap: var(--iaut-space-2); padding: 0.75rem 0; border-top: 1px solid var(--iaut-line); }
    .io-name { color: var(--mat-sys-on-surface-variant); }
    .value { font-variant-numeric: tabular-nums; text-align: right; overflow-wrap: anywhere; }
    .slider { flex: 1 1 8rem; max-width: 14rem; }
    .text-field { max-width: 9rem; }
    .io-busy { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; }
    .empty-ios { margin: 0; padding-top: 0.75rem; border-top: 1px solid var(--iaut-line); color: var(--mat-sys-on-surface-variant); }
    .zone-label { display: flex; gap: 0.5rem; align-items: center; font-size: 0.875rem; padding: 0 0.5rem; }
    .zone-select { background: var(--mat-sys-surface-container); color: var(--mat-sys-on-surface); border: 1px solid var(--mat-sys-outline-variant); border-radius: 8px; padding: 0.25rem; }
  `,
})
export class DeviceCardComponent {
  readonly device = input.required<Device>();
  readonly pending = input<ReadonlySet<string>>(new Set());
  readonly zones = input<{ id: string; name: string }[]>([]);
  readonly admin = input(false);
  readonly send = output<CardCommand>();
  readonly zone = output<string>();
  readonly aiSecurity = output<void>();
  protected readonly hasInputs = computed(() => this.device().ios.some((io) => io.writable));

  protected readonly on = isOn;
  protected readonly canAct = computed(() => this.device().canControl && this.device().online);
  protected readonly sliderValues = signal<Record<string, number>>({});
  private readonly dragging = signal<ReadonlySet<string>>(new Set());

  constructor() {
    effect(() => {
      const pending = this.pending();
      const dragging = this.dragging();
      const key = this.device().key;
      this.sliderValues.update((values) => {
        const next = { ...values };
        for (const id of Object.keys(next)) {
          if (!dragging.has(id) && !pending.has(key + '|' + id)) delete next[id];
        }
        return next;
      });
    });
  }

  protected enabled(io: DeviceIO): boolean {
    return io.writable && this.canAct() && io.type !== 'image' && io.type !== 'stream';
  }

  protected busy(io: DeviceIO): boolean {
    return this.pending().has(this.device().key + '|' + io.id);
  }

  protected range(io: DeviceIO): [number, number, number] {
    const [a, b, c] = (io.ranges ?? []).map(Number);
    return [Number.isFinite(a) ? a : 0, Number.isFinite(b) ? b : 100, Number.isFinite(c) && c > 0 ? c : 1];
  }

  protected slide(io: DeviceIO, v: number): void {
    if (this.sliderValues()[io.id] === v) return;
    this.sliderValues.update((values) => ({ ...values, [io.id]: v }));
    if (String(v) !== (io.value ?? '') || this.busy(io)) {
      this.send.emit({ io: io.id, value: String(v) });
    }
  }

  protected startSliding(io: DeviceIO): void {
    this.dragging.update((values) => new Set(values).add(io.id));
  }

  protected stopSliding(io: DeviceIO, value: number): void {
    this.slide(io, value);
    this.dragging.update((values) => {
      const next = new Set(values);
      next.delete(io.id);
      return next;
    });
  }
}
