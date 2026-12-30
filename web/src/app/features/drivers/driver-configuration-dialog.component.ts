import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { DriverInfo } from '../../core/models';
import { apiBase } from '../../core/systems';
import { AuthService } from '../../service/auth.service';

type Value = string | number | boolean | null;
interface Field {
  key: string;
  label: string;
  description?: string;
  type: 'text' | 'password' | 'number' | 'checkbox' | 'select';
  required: boolean;
  value?: Value;
  options?: string[];
}
interface Configuration {
  mode: 'none' | 'form' | 'webpage';
  title?: string;
  description?: string;
  fields?: Field[];
  webpageUrl?: string;
  localPortalPort?: number;
  relayedPage?: boolean;
}
interface FormField extends Field {
  control: FormControl<Value>;
}

@Component({
  selector: 'app-driver-configuration-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule, MatProgressSpinnerModule, ReactiveFormsModule, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ config()?.title || ('drivers.configure' | translate) }}</h2>
    <mat-dialog-content>
      @if (loading()) {
        <p role="status"><mat-spinner diameter="18" /> {{ 'common.loading' | translate }}</p>
      } @else if (error()) {
        <p role="alert">{{ error() }}</p>
      }
      @if (config(); as c) {
        @if (c.description) { <p>{{ c.description }}</p> }
        @if (c.relayedPage) {
          <p>{{ 'drivers.relayedHint' | translate }}</p>
          <button mat-stroked-button type="button" (click)="openRelayedPage()" data-testid="driver-page-open">
            {{ 'drivers.openPage' | translate }}
          </button>
        } @else if (portalUrl(); as url) {
          <p>{{ 'drivers.portalWarning' | translate }}</p>
          <a mat-stroked-button [href]="url" target="_blank" rel="noopener noreferrer" data-testid="driver-portal">
            {{ 'drivers.openPortal' | translate }}
          </a>
        }
        @if (c.mode === 'none') {
          <p>{{ 'drivers.noConfiguration' | translate }}</p>
        } @else if (c.mode === 'webpage') {
          <p>{{ 'drivers.externalWarning' | translate }}</p>
          <button mat-stroked-button type="button" (click)="openPage()">{{ 'drivers.openPage' | translate }}</button>
        } @else {
          <form id="driver-config-form" (submit)="save($event)">
            @for (f of fields(); track f.key) {
              <div class="field">
                @if (f.type === 'checkbox') {
                  <label><input type="checkbox" [formControl]="f.control"> {{ f.label || f.key }}</label>
                } @else {
                  <label [for]="'driver-field-' + $index">{{ f.label || f.key }}@if (f.required && f.type !== 'password') { * }</label>
                  @if (f.type === 'select') {
                    <select [id]="'driver-field-' + $index" [formControl]="f.control">
                      <option value="">{{ 'drivers.selectOption' | translate }}</option>
                      @for (option of f.options; track $index) { <option [value]="option">{{ option }}</option> }
                    </select>
                  } @else if (f.type === 'number') {
                    <input [id]="'driver-field-' + $index" type="number" step="any" [formControl]="f.control">
                  } @else {
                    <input [id]="'driver-field-' + $index" [type]="f.type" [formControl]="f.control"
                      [attr.autocomplete]="f.type === 'password' ? 'new-password' : null">
                  }
                }
                @if (f.description) { <small>{{ f.description }}</small> }
                @if (f.type === 'password') { <small>{{ 'drivers.passwordHint' | translate }}</small> }
              </div>
            }
          </form>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close [disabled]="saving()">{{ 'common.close' | translate }}</button>
      @if (config()?.mode === 'form') {
        <button mat-flat-button type="submit" form="driver-config-form" [disabled]="saving()">
          @if (saving()) { <mat-spinner diameter="18" /> }
          {{ (saving() ? 'drivers.saving' : 'common.save') | translate }}
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    .field { display: grid; gap: .3rem; margin: 1rem 0; }
    input:not([type=checkbox]), select { box-sizing: border-box; width: 100%; padding: .6rem; }
    small { color: var(--mat-sys-on-surface-variant); }
    [role=alert] { color: var(--iaut-error); overflow-wrap: anywhere; }
    mat-spinner { display: inline-block; vertical-align: middle; }
  `,
})
export class DriverConfigurationDialogComponent {
  private readonly http = inject(HttpClient);
  private readonly driver = inject<DriverInfo>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<DriverConfigurationDialogComponent>);
  private readonly translate = inject(TranslateService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly config = signal<Configuration | null>(null);
  protected readonly fields = signal<FormField[]>([]);
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal('');

  constructor() {
    void this.load();
  }

  private path(): string {
    return `/api/v1/drivers/${encodeURIComponent(this.driver.id)}/configuration`;
  }

  protected portalUrl(): string {
    const port = this.config()?.localPortalPort;
    if (!port || port < 1 || port > 65535 || !Number.isInteger(port) || this.auth.remoteRoute()) return '';
    try {
      const base = new URL(apiBase() || location.origin, location.origin);
      if (base.protocol !== 'http:' && base.protocol !== 'https:') return '';
      return `http://${base.hostname}:${port}/`;
    } catch {
      return '';
    }
  }

  private async load(): Promise<void> {
    try {
      const config = await firstValueFrom(this.http.get<Configuration>(this.path()));
      this.config.set(config);
      this.fields.set((config.fields ?? []).map((field) => ({
        ...field,
        control: new FormControl<Value>(field.value ?? (field.type === 'checkbox' ? false : field.type === 'number' ? null : ''),
          field.required && field.type !== 'password' ? [Validators.required] : []),
      })));
    } catch (e) {
      this.error.set(this.translate.instant(errorKey(e)));
    } finally {
      this.loading.set(false);
    }
  }

  protected openPage(): void {
    const url = this.config()?.webpageUrl;
    if (url) window.open(url, '_blank', 'noopener,noreferrer,popup,width=1000,height=800');
  }

  /** Opens the page IAUT relays: in its own window, or in place in an installed app or on a phone. */
  protected openRelayedPage(): void {
    const target = this.router.createUrlTree(['/drivers', this.driver.id, 'page'], { queryParams: { name: this.driver.name || null } });
    const url = new URL('.' + this.router.serializeUrl(target), document.baseURI).href;
    const inPlace = matchMedia('(display-mode: standalone), (max-width: 599px)').matches;
    if (inPlace || !window.open(url, '_blank', 'popup,width=1200,height=850')) {
      this.ref.close();
      void this.router.navigateByUrl(target);
    }
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.saving() || this.fields().some((f) => f.control.invalid)) {
      this.error.set(this.translate.instant('drivers.requiredFields'));
      return;
    }
    const values: Record<string, Value> = Object.create(null);
    for (const field of this.fields()) {
      const value = field.control.value;
      if (value !== null && !((field.type === 'password' || field.type === 'select') && value === '')) values[field.key] = value;
    }
    this.error.set('');
    this.saving.set(true);
    this.ref.disableClose = true;
    try {
      await firstValueFrom(this.http.put(this.path(), { values }));
      this.ref.close(true);
    } catch (e) {
      const detail = e instanceof HttpErrorResponse && e.status === 422 ? e.error?.error : null;
      this.error.set(typeof detail === 'string' ? detail : this.translate.instant(errorKey(e)));
    } finally {
      this.saving.set(false);
      this.ref.disableClose = false;
    }
  }
}
