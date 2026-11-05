import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule } from '@ngx-translate/core';

import { PairedDevice } from '../core/models';

/** List of phones paired for remote access, used on My account and (for admins) Remote access. */
@Component({
  selector: 'app-paired-devices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, MatButtonModule, MatIconModule, MatProgressSpinnerModule, MatTooltipModule, TranslateModule],
  template: `
    @if (devices().length === 0) {
      <p class="none" data-testid="paired-empty">{{ 'pairing.none' | translate }}</p>
    } @else {
      <ul class="list" data-testid="paired-list">
        @for (d of devices(); track d.id) {
          <li data-testid="paired-device">
            <mat-icon class="lead">smartphone</mat-icon>
            <div class="info">
              <strong>
                {{ d.name }}
                @if (d.current) {
                  <span class="chip" data-testid="paired-current">{{ 'pairing.thisDevice' | translate }}</span>
                }
              </strong>
              <span class="meta">
                @if (showOwner()) {
                  {{ d.userName }} ·
                }
                {{ 'pairing.lastUsed' | translate: { when: (d.lastUsedAt || d.createdAt) | date: 'short' } }}
                · {{ 'pairing.expires' | translate: { when: d.expiresAt | date: 'mediumDate' } }}
              </span>
            </div>
            <button
              mat-icon-button
              type="button"
              [disabled]="removing() === d.id"
              (click)="remove.emit(d)"
              [matTooltip]="'pairing.remove' | translate"
              [attr.aria-label]="'pairing.remove' | translate"
              data-testid="paired-remove"
            >
              @if (removing() === d.id) {
                <mat-spinner diameter="18" />
              } @else {
                <mat-icon>delete</mat-icon>
              }
            </button>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    :host { display: block; }
    .none { margin: 0; color: var(--mat-sys-on-surface-variant); font: var(--mat-sys-body-medium); }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.25rem; }
    li { display: flex; align-items: center; gap: 0.75rem; padding: 0.5rem 0; border-bottom: 1px solid var(--mat-sys-outline-variant); }
    li:last-child { border-bottom: none; }
    .lead { color: var(--mat-sys-on-surface-variant); flex: none; }
    .info { flex: 1; min-width: 0; display: grid; gap: 0.125rem; }
    .meta { color: var(--mat-sys-on-surface-variant); font: var(--mat-sys-body-small); overflow-wrap: anywhere; }
    .chip { margin-left: 0.375rem; padding: 0.0625rem 0.5rem; border-radius: 999px; background: var(--mat-sys-primary-container); color: var(--mat-sys-on-primary-container); font: var(--mat-sys-label-small); }
  `,
})
export class PairedDevicesComponent {
  readonly devices = input.required<PairedDevice[]>();
  readonly showOwner = input(false);
  readonly removing = input<string | null>(null);
  readonly remove = output<PairedDevice>();
}
