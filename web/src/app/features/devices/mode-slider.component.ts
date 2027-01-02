import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { TranslateModule } from '@ngx-translate/core';

const named = ['auto', 'heat', 'cool', 'off', 'dry', 'fan_only'];
let count = 0;

/** The stops of the slider that a device supports. Devices that do not list their modes get all three. */
function stopsOf(modes: readonly string[] = []): string[] {
  if (!modes.length) return ['auto', 'heat', 'cool'];
  // Some devices only have a combined mode that heats and cools as needed.
  return [modes.includes('auto') ? 'auto' : 'heat_cool', 'heat', 'cool'].filter((mode) => modes.includes(mode));
}

export const hasModeSlider = (modes?: readonly string[]) => stopsOf(modes).length > 1;

/** Slides between auto, heat and cool. Other modes, such as off, are buttons below it. */
@Component({
  selector: 'app-mode-slider',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateModule],
  template: `
    <div class="modes" role="radiogroup" [attr.aria-label]="label()">
      <div #track class="track" [class.dragging]="dragged() !== undefined" [style.--stops]="stops().length"
        (pointerdown)="press($event)" (pointermove)="drag($event)" (pointerup)="drop()" (pointercancel)="dragged.set(undefined)"
        (click)="click($event)">
        @if (position() >= 0) {
          <span class="thumb" [class]="stops()[position()]" [style.--at]="position()"></span>
        }
        @for (mode of stops(); track mode) {
          <label [class.selected]="stops()[position()] === mode">
            <input type="radio" [name]="group" [value]="mode" [checked]="shown() === mode" [disabled]="busy()" (change)="choose(mode)"
              [attr.data-testid]="'mode-' + mode" />
            {{ 'devices.modes.' + (mode === 'heat_cool' ? 'auto' : mode) | translate }}
          </label>
        }
      </div>
      @if (others().length) {
        <div class="others">
          @for (mode of others(); track mode) {
            <label [class.selected]="shown() === mode">
              <input type="radio" [name]="group" [value]="mode" [checked]="shown() === mode" [disabled]="busy()" (change)="choose(mode)"
                [attr.data-testid]="'mode-' + mode" />
              {{ named.includes(mode) ? ('devices.modes.' + mode | translate) : mode }}
            </label>
          }
        </div>
      }
    </div>
  `,
  styles: `
    :host { flex: 0 1 14rem; min-width: 0; }
    .modes { display: grid; gap: var(--iaut-space-2); }
    .track { position: relative; display: grid; grid-template-columns: repeat(var(--stops), minmax(0, 1fr)); padding: 3px; border-radius: 999px;
      background: var(--mat-sys-surface-container-highest); touch-action: pan-y; cursor: pointer; user-select: none; }
    .thumb { --tone: var(--mat-sys-primary); position: absolute; inset: 3px auto 3px 3px; width: calc((100% - 6px) / var(--stops)); border-radius: 999px;
      background: color-mix(in srgb, var(--tone) 28%, var(--mat-sys-surface)); box-shadow: inset 0 0 0 2px var(--tone);
      transform: translateX(calc(var(--at) * 100%)); transition: transform 160ms ease; }
    .thumb.heat { --tone: #ff8a1f; }
    .thumb.cool { --tone: #2f9bff; }
    label { position: relative; display: flex; align-items: center; justify-content: center; min-height: 2.25rem; padding: 0 0.35rem;
      border-radius: 999px; color: var(--mat-sys-on-surface-variant); cursor: pointer; }
    label.selected { color: var(--mat-sys-on-surface); font-weight: 600; }
    label:has(:focus-visible) { outline: 2px solid var(--mat-sys-primary); outline-offset: 1px; }
    input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: inherit; }
    .others { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.35rem; }
    .others label { min-height: 2rem; padding: 0 0.8rem; border: 1px solid var(--iaut-line); }
    .others label.selected { border-color: var(--mat-sys-primary); background: var(--mat-sys-surface-container-highest); }
    @media (prefers-reduced-motion: reduce) { .thumb { transition: none; } }
  `,
})
export class ModeSliderComponent {
  readonly value = input.required<string>();
  /** What the device accepts. */
  readonly modes = input<readonly string[]>([]);
  readonly busy = input(false);
  readonly label = input('');
  readonly pick = output<string>();

  protected readonly named = named;
  protected readonly group = `mode-${count++}`;
  protected readonly stops = computed(() => stopsOf(this.modes()));
  protected readonly others = computed(() => this.modes().filter((mode) => !this.stops().includes(mode)));
  /** What was chosen, until the device reports its mode. */
  private readonly picked = linkedSignal<string, string | undefined>({ source: this.value, computation: () => undefined });
  protected readonly shown = computed(() => this.picked() ?? this.value().trim().toLowerCase());
  protected readonly dragged = signal<number | undefined>(undefined);
  protected readonly position = computed(() => this.dragged() ?? this.stops().indexOf(this.shown()));
  private readonly track = viewChild.required<ElementRef<HTMLElement>>('track');
  private start?: number;
  private ignoreClick = false;

  constructor() {
    // A device that accepts a mode but stays in its old one must not look changed.
    effect((onCleanup) => {
      if (this.busy() || this.picked() === undefined) return;
      const timer = setTimeout(() => this.picked.set(undefined), 5000);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected choose(mode: string): void {
    if (this.busy() || mode === this.shown()) return;
    this.picked.set(mode);
    this.pick.emit(mode);
  }

  protected press(event: PointerEvent): void {
    this.ignoreClick = false;
    this.start = this.busy() || event.button ? undefined : event.clientX;
  }

  protected drag(event: PointerEvent): void {
    if (this.start === undefined || !event.buttons) return;
    if (this.dragged() === undefined) {
      if (Math.abs(event.clientX - this.start) < 6) return;
      this.track().nativeElement.setPointerCapture(event.pointerId);
    }
    const { left, width } = this.track().nativeElement.getBoundingClientRect();
    const count = this.stops().length;
    this.dragged.set(Math.min(count - 1, Math.max(0, Math.floor((event.clientX - left) / width * count))));
  }

  protected drop(): void {
    const index = this.dragged();
    this.start = undefined;
    if (index === undefined) return;
    this.dragged.set(undefined);
    this.ignoreClick = true;
    this.choose(this.stops()[index]);
  }

  /** The browser also reports a click on the stop where a drag ended. */
  protected click(event: Event): void {
    if (this.ignoreClick) event.preventDefault();
    this.ignoreClick = false;
  }
}
