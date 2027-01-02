import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSliderModule } from '@angular/material/slider';
import { TranslateModule } from '@ngx-translate/core';

import { Device, DeviceIO } from '../../core/models';
import { climateMode } from '../zones/house-effects';
import { ModeSliderComponent, hasModeSlider } from './mode-slider.component';

export interface CardCommand {
  io: string;
  value: string;
}

/** Text being typed, or typed and sent while the device still reported `sentOver`. */
interface Draft {
  text: string;
  sentOver?: string;
}

const isOn = (v?: string) => ['on', 'true', '1'].includes((v ?? '').toLowerCase());

/** One control per input and output, according to its type. */
@Component({
  selector: 'app-device-controls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSlideToggleModule,
    MatSliderModule,
    ModeSliderComponent,
    TranslateModule,
  ],
  template: `
    @for (io of ios(); track io.id + '|' + resets()) {
      <div class="io" [attr.data-testid]="'io-' + io.id">
        @if (selectable()) {
          <mat-checkbox [checked]="!hidden().has(io.id)" (change)="toggleShown(io, $event.checked)"
            [aria-label]="'devices.showOnCard' | translate: { name: io.name || io.id }" [attr.data-testid]="'show-' + io.id" />
        }
        <span class="io-name">{{ io.name || io.id }}</span>
        @if (!enabled(io)) {
          <span class="value">{{ io.value || '—' }}</span>
        } @else if (io.id === modeSlider()) {
          <app-mode-slider [value]="io.value ?? ''" [modes]="io.ranges ?? []" [busy]="busy(io)" [label]="io.name || io.id"
            (pick)="send.emit({ io: io.id, value: $event })" />
        } @else {
          @switch (io.type) {
            @case ('toggle') {
              <mat-slide-toggle
                [checked]="on(io.value)"
                [disabled]="busy(io)"
                (change)="send.emit({ io: io.id, value: $event.checked ? 'on' : 'off' })"
                [aria-label]="io.name || io.id"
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
              <span class="value slider-value" aria-hidden="true">{{ sliderValues()[io.id] ?? (io.value || 0) }}</span>
            }
            @default {
              <mat-form-field subscriptSizing="dynamic" class="text-field">
                <input
                  matInput
                  [value]="drafts()[io.id]?.text ?? io.value ?? ''"
                  [disabled]="busy(io)"
                  (input)="edit(io, $any($event.target).value)"
                  (keydown.enter)="submit(io, $any($event.target).value)"
                  (keydown.escape)="cancel(io, $event)"
                  (change)="leave(io, $any($event.target))"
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
  `,
  styles: `
    :host { display: block; }
    .io { position: relative; display: flex; align-items: center; justify-content: space-between; gap: var(--iaut-space-2); padding: 0.75rem 0; border-top: 1px solid var(--iaut-line); }
    .io-name { color: var(--mat-sys-on-surface-variant); }
    mat-checkbox { flex: none; margin: -0.5rem 0 -0.5rem -0.7rem; }
    mat-checkbox + .io-name { flex: 1; min-width: 0; margin-left: -0.5rem; overflow-wrap: anywhere; }
    .value { font-variant-numeric: tabular-nums; text-align: right; overflow-wrap: anywhere; }
    .slider { flex: 1 1 8rem; max-width: 14rem; }
    .slider-value { min-width: 2.25rem; }
    .text-field { max-width: 9rem; --mat-form-field-container-height: 40px; --mat-form-field-container-vertical-padding: 8px; }
    .io-busy { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; }
  `,
})
export class DeviceControlsComponent {
  readonly device = input.required<Device>();
  /** What to render, in order. */
  readonly ios = input.required<DeviceIO[]>();
  readonly pending = input<ReadonlySet<string>>(new Set());
  /** Adds a checkbox to each row that says whether the main card shows it. */
  readonly selectable = input(false);
  readonly send = output<CardCommand>();
  readonly show = output<Record<string, boolean>>();

  /** An air conditioner's mode gets a slider instead of a text field. */
  protected readonly modeSlider = computed(() => {
    const mode = climateMode(this.device());
    return mode?.type === 'text' && hasModeSlider(mode.ranges) ? mode.id : undefined;
  });
  protected readonly on = isOn;
  protected readonly hidden = computed(() => new Set(this.device().hiddenIos));
  protected readonly canAct = computed(() => this.device().canControl && this.device().online);
  protected readonly sliderValues = signal<Record<string, number>>({});
  protected readonly drafts = signal<Record<string, Draft>>({});
  protected readonly resets = signal(0);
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
    // What was sent stays in the field until the device reports something new.
    effect(() => {
      for (const io of this.ios()) {
        const sentOver = this.drafts()[io.id]?.sentOver;
        if (sentOver !== undefined && sentOver !== (io.value ?? '')) this.dropDraft(io);
      }
    });
  }

  /** Redraws every control from the device's state, for example after a command failed. */
  reset(): void {
    this.drafts.set({});
    this.resets.update((n) => n + 1);
  }

  protected enabled(io: DeviceIO): boolean {
    return io.writable && this.canAct() && io.type !== 'image' && io.type !== 'stream';
  }

  protected busy(io: DeviceIO): boolean {
    return this.pending().has(this.device().key + '|' + io.id);
  }

  protected toggleShown(io: DeviceIO, visible: boolean): void {
    this.show.emit({ [io.id]: visible });
  }

  protected edit(io: DeviceIO, text: string): void {
    this.drafts.update((drafts) => ({ ...drafts, [io.id]: { text } }));
  }

  protected submit(io: DeviceIO, text: string): void {
    this.drafts.update((drafts) => ({ ...drafts, [io.id]: { text, sentOver: io.value ?? '' } }));
    this.send.emit({ io: io.id, value: text });
  }

  /** Sends an edit when its field loses focus. Browsers also report a change on Enter, which has already sent it. */
  protected leave(io: DeviceIO, field: HTMLInputElement): void {
    const draft = this.drafts()[io.id];
    if (!draft || draft.sentOver !== undefined || !field.isConnected) return;
    const emptyNumber = (io.type === 'int' || io.type === 'double') && !draft.text.trim();
    if (emptyNumber || draft.text === (io.value ?? '')) {
      this.dropDraft(io);
    } else {
      this.submit(io, draft.text);
    }
  }

  /** Escape drops an unsent edit first; only the next one reaches a surrounding dialog. */
  protected cancel(io: DeviceIO, event: Event): void {
    const draft = this.drafts()[io.id];
    if (!draft || draft.sentOver !== undefined) return;
    event.stopPropagation();
    this.dropDraft(io);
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

  private dropDraft(io: DeviceIO): void {
    this.drafts.update(({ [io.id]: _, ...rest }) => rest);
  }
}
