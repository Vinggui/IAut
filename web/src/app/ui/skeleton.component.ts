import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Shimmering placeholder shown while data loads. */
@Component({
  selector: 'app-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: {
    'aria-hidden': 'true',
    '[style.width]': 'width()',
    '[style.height]': 'height()',
  },
  styles: `
    :host {
      display: block;
      border-radius: var(--iaut-radius-s, 8px);
      background: linear-gradient(
        90deg,
        var(--mat-sys-surface-container-high) 25%,
        var(--mat-sys-surface-container-highest) 50%,
        var(--mat-sys-surface-container-high) 75%
      );
      background-size: 200% 100%;
      animation: iaut-shimmer 1.4s ease-in-out infinite;
    }
    @keyframes iaut-shimmer {
      from { background-position: 200% 0; }
      to { background-position: -200% 0; }
    }
  `,
})
export class SkeletonComponent {
  readonly width = input('100%');
  readonly height = input('1rem');
}
