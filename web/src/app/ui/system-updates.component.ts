import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { SystemUpdateService } from '../core/system-update.service';
import { ConfirmDialogComponent } from './confirm-dialog.component';

/** The updates part of the settings: what is installed, what is on offer, and how to get it. */
@Component({
  selector: 'app-system-updates',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, MatButtonModule, MatProgressBarModule, MatSlideToggleModule, TranslateModule],
  template: `
    @if (updates.status(); as s) {
      @if (s.configured) {
        <section data-testid="system-updates" [attr.aria-label]="'updates.title' | translate">
          <h3>{{ 'updates.title' | translate }}</h3>
          <div class="row">
            <div>
              <div data-testid="updates-installed">{{ (s.installed.version ? 'updates.installed' : 'updates.installedUnknown') | translate: { version: s.installed.version } }}</div>
              @if (s.checkedAt) { <small>{{ 'updates.checked' | translate: { time: (s.checkedAt | date: 'short') } }}</small> }
            </div>
            <button mat-stroked-button type="button" (click)="updates.check()" [disabled]="busy()" data-testid="updates-check">{{ 'updates.check' | translate }}</button>
          </div>
          <div class="row">
            <span id="updates-auto-label">{{ 'updates.auto' | translate }}<small>{{ 'updates.autoHint' | translate }}</small></span>
            <mat-slide-toggle [checked]="s.auto" [disabled]="busy()" (change)="setAuto($event)"
              [attr.aria-label]="'updates.auto' | translate" data-testid="updates-auto" />
          </div>
          <div aria-live="polite">
            @if (updates.updating()) {
              <p data-testid="updates-progress">{{ 'updates.' + s.state | translate: { version: s.latest?.version } }}</p>
              <mat-progress-bar mode="indeterminate" [attr.aria-label]="'updates.title' | translate" />
            } @else if (updates.finished() && s.last?.ok) {
              <p data-testid="updates-done">{{ 'updates.done' | translate: { version: s.last?.version } }}</p>
              <button mat-flat-button type="button" (click)="reload()">{{ 'update.reload' | translate }}</button>
            } @else {
              @if (s.last && !s.last.ok && s.last.version === s.latest?.version) {
                <p class="problem" data-testid="updates-failed">{{ 'updates.failed' | translate: { version: s.last.version } }}<small lang="en">{{ s.last.message }}</small></p>
              }
              @if (s.checkError) { <p class="problem" data-testid="updates-check-failed">{{ 'updates.checkFailed' | translate }}</p> }
              @if (s.available && s.latest; as latest) {
                <p><strong data-testid="updates-available">{{ 'updates.available' | translate: { version: latest.version } }}</strong></p>
                @if (latest.notes) { <p class="notes" data-testid="updates-notes">{{ latest.notes }}</p> }
                <button mat-flat-button type="button" (click)="install(latest.version)" [disabled]="busy()" data-testid="updates-install">{{ 'updates.install' | translate }}</button>
              } @else if (!s.checkError && s.checkedAt && s.installed.revision) {
                <p data-testid="updates-current">{{ 'updates.current' | translate }}</p>
              }
            }
          </div>
        </section>
      }
    }
    @if (updates.error() && updates.status()?.configured !== false) { <p class="problem" role="alert" data-testid="updates-error">{{ updates.error() | translate }}</p> }
  `,
  styles: `
    h3 { margin: 0.5rem 0 0.75rem; font: var(--mat-sys-title-small); }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
    .row > button, .row > mat-slide-toggle { flex-shrink: 0; }
    small { display: block; color: var(--mat-sys-on-surface-variant); overflow-wrap: anywhere; }
    .problem { color: var(--mat-sys-error); }
    .notes { max-height: 12rem; overflow: auto; white-space: pre-line; overflow-wrap: anywhere; }
  `,
})
export class SystemUpdatesComponent {
  protected readonly updates = inject(SystemUpdateService);
  private readonly dialog = inject(MatDialog);
  private readonly t = inject(TranslateService);

  protected busy(): boolean { return this.updates.requesting() || this.updates.updating(); }
  protected reload(): void { document.location.reload(); }

  protected async setAuto(change: { checked: boolean; source: { checked: boolean } }): Promise<void> {
    await this.updates.setAuto(change.checked);
    change.source.checked = this.updates.status()?.auto ?? false; // back again if it was not saved
  }

  protected async install(version: string): Promise<void> {
    const yes = await firstValueFrom(this.dialog.open(ConfirmDialogComponent, { maxWidth: '95vw', data: {
      title: this.t.instant('updates.confirmTitle', { version }), message: this.t.instant('updates.confirm'),
      confirm: this.t.instant('updates.install'), danger: false } }).afterClosed());
    if (yes) await this.updates.install(version);
  }
}
