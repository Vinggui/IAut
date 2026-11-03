import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Coloured pill for a driver/device state. */
@Component({
  selector: 'app-status-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<span class="dot"></span>{{ label() }}',
  host: { '[class]': 'tone()' },
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      padding: 0.15rem 0.7rem;
      border-radius: 999px;
      font: var(--mat-sys-label-medium);
      background: var(--mat-sys-surface-container-highest);
    }
    .dot { width: 0.55rem; height: 0.55rem; border-radius: 50%; background: currentColor; }
    :host(.ok) { color: var(--iaut-success, #1b7f3b); }
    :host(.warn) { color: var(--iaut-warning, #a15c00); }
    :host(.bad) { color: var(--iaut-error, #b3261e); }
    :host(.idle) { color: var(--mat-sys-on-surface-variant); }
  `,
})
export class StatusChipComponent {
  readonly state = input.required<string>();
  readonly label = input<string>('');

  readonly tone = computed(() => {
    switch (this.state()) {
      case 'ready':
        return 'ok';
      case 'starting':
        return 'warn';
      case 'failed':
      case 'broken':
        return 'bad';
      default:
        return 'idle';
    }
  });
}
