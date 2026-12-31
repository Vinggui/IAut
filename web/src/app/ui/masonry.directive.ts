import { Directive, ElementRef, NgZone, OnDestroy, inject, signal } from '@angular/core';

/** Row height of the packed grid; heights round up to it. Larger rows keep long pages within browsers' grid line limits. */
const ROW = 4;

/**
 * Packs the children of a CSS grid: each keeps its natural height and goes to the column with the most room.
 * The grid keeps its own columns and gap, and stays a plain grid while it has one column.
 */
@Directive({ selector: '[appMasonry]', exportAs: 'appMasonry' })
export class MasonryDirective implements OnDestroy {
  /** Current number of columns. */
  readonly columns = signal(1);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly sizes: ResizeObserver;
  private readonly children: MutationObserver;

  constructor() {
    this.host.style.alignItems = 'start';
    [this.sizes, this.children] = inject(NgZone).runOutsideAngular(() => [
      new ResizeObserver(() => this.pack()),
      new MutationObserver((changes) => this.track(changes)),
    ]);
    this.sizes.observe(this.host);
    this.children.observe(this.host, { childList: true });
  }

  ngOnDestroy(): void {
    this.sizes.disconnect();
    this.children.disconnect();
  }

  private track(changes: MutationRecord[]): void {
    for (const change of changes) {
      change.removedNodes.forEach((n) => n instanceof HTMLElement && this.sizes.unobserve(n));
      // Moved nodes are listed as both removed and added.
      change.addedNodes.forEach((n) => n instanceof HTMLElement && n.parentElement === this.host && this.sizes.observe(n));
    }
  }

  private pack(): void {
    const style = getComputedStyle(this.host);
    if (!this.host.clientWidth) return; // not shown
    const columns = style.gridTemplateColumns.split(' ').length;
    const gap = parseFloat(style.columnGap) || 0;
    const packed = columns > 1;
    const items = [...this.host.children] as HTMLElement[];
    const spans = items.map((item) => (packed ? `span ${Math.max(1, Math.ceil((item.offsetHeight + gap) / ROW))}` : ''));
    this.host.style.gridAutoRows = packed ? ROW + 'px' : '';
    this.host.style.rowGap = packed ? '0' : '';
    this.host.style.gridAutoFlow = packed ? 'dense' : '';
    // The last card's own gap would otherwise be left under the grid.
    this.host.style.marginBottom = packed ? -gap + 'px' : '';
    items.forEach((item, i) => (item.style.gridRowEnd = spans[i]));
    this.columns.set(columns);
  }
}
