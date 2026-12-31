import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, effect, inject, input, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { apiBase } from '../../core/systems';

/**
 * A driver's or device's own page, relayed by the kernel. The sandbox (also enforced by the kernel) keeps the
 * page away from this app's storage; never add allow-same-origin or allow-top-navigation.
 */
@Component({
  selector: 'app-driver-page',
  host: { popover: 'manual' }, // the browser's top layer covers the menu and toolbar
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatIconModule, MatProgressSpinnerModule, TranslateModule],
  template: `
    <header>
      <strong>{{ name() || id() }}@if (address()) { <small data-testid="driver-page-address">{{ address() }}</small> }</strong>
      <button mat-icon-button type="button" (click)="open()" [disabled]="loading()" data-testid="driver-page-reload"
        [attr.aria-label]="'drivers.reloadPage' | translate"><mat-icon>refresh</mat-icon></button>
      <button mat-icon-button type="button" (click)="close()" data-testid="driver-page-close"
        [attr.aria-label]="'common.close' | translate"><mat-icon>close</mat-icon></button>
    </header>
    @if (loading()) {
      <p role="status"><mat-spinner diameter="18" /> {{ 'common.loading' | translate }}</p>
    } @else if (error()) {
      <p role="alert" data-testid="driver-page-error">{{ error() }}</p>
    }
    @if (src(); as url) {
      <iframe sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups" referrerpolicy="no-referrer"
        [title]="name() || id()" [src]="url" data-testid="driver-page-frame"></iframe>
    }
  `,
  styles: `
    :host { position: fixed; inset: 0; box-sizing: border-box; width: 100%; height: 100%; margin: 0; padding: 0; border: 0;
      display: flex; flex-direction: column;
      background: var(--mat-sys-surface); color: var(--mat-sys-on-surface); }
    header { display: flex; align-items: center; padding: 0 .25rem 0 1rem; border-bottom: 1px solid var(--mat-sys-outline-variant); }
    header strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small { margin-left: .5rem; font-weight: 400; color: var(--mat-sys-on-surface-variant); }
    iframe { flex: 1; width: 100%; border: 0; background: #fff; }
    p { padding: 0 1rem; }
    [role=alert] { color: var(--iaut-error); }
    mat-spinner { display: inline-block; vertical-align: middle; }
  `,
})
export class DriverPageComponent {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly translate = inject(TranslateService);
  /** Route parameters. */
  readonly id = input.required<string>();
  readonly device = input<string>(); // set for a device's page; id is then its driver
  readonly name = input<string>();
  protected readonly address = signal('');
  protected readonly src = signal<SafeResourceUrl | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => host.showPopover());
    effect(() => {
      this.id();
      this.device();
      untracked(() => void this.open());
    });
  }

  protected async open(): Promise<void> {
    const id = encodeURIComponent(this.id());
    const device = this.device();
    const url = device ? `/api/v1/devices/${id}/${encodeURIComponent(device)}/page` : `/api/v1/drivers/${id}/page`;
    this.src.set(null);
    this.error.set('');
    this.loading.set(true);
    try {
      const { path, address } = await firstValueFrom(this.http.post<{ path: string; address?: string }>(url, {}));
      this.address.set(address ?? '');
      if (!/^\/api\/driver-page\/[0-9a-f]{64}\/\S*$/.test(path)) throw new Error('unexpected driver page address');
      this.src.set(this.sanitizer.bypassSecurityTrustResourceUrl(apiBase() + path));
    } catch (e) {
      const unreachable = e instanceof HttpErrorResponse && e.error?.code === 'device_page_address';
      this.error.set(this.translate.instant(unreachable ? 'devices.pageAddress' : errorKey(e)));
    } finally {
      this.loading.set(false);
    }
  }

  protected close(): void {
    if (window.opener) {
      window.close();
    } else {
      void this.router.navigate([this.device() ? '/devices' : '/drivers']);
    }
  }
}
