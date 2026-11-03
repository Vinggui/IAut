import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { Grant, Level, User, Zone } from '../../core/models';
import { SkeletonComponent } from '../../ui/skeleton.component';

type Choice = 'none' | Level;

/** Lets an admin choose none/read/control per zone for one user. Device-level grants are kept untouched. */
@Component({
  selector: 'app-grants-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatButtonToggleModule, MatDialogModule, MatProgressSpinnerModule, TranslateModule, SkeletonComponent],
  template: `
    <h2 mat-dialog-title>{{ 'users.permissionsFor' | translate: { name: user.displayName || user.name } }}</h2>
    <mat-dialog-content>
      @if (loading()) {
        <div class="rows" data-testid="grants-loading">
          <app-skeleton height="2.5rem" />
          <app-skeleton height="2.5rem" />
        </div>
      } @else if (error()) {
        <p class="error" role="alert">{{ error()! | translate }}</p>
      } @else if (zones().length === 0) {
        <p>{{ 'users.noZones' | translate }}</p>
      } @else {
        <div class="rows">
          @for (z of zones(); track z.id) {
            <div class="row">
              <span class="zone">{{ z.name }}</span>
              <mat-button-toggle-group
                [value]="choices()[z.id] ?? 'none'"
                (change)="set(z.id, $event.value)"
                [attr.aria-label]="z.name"
                hideSingleSelectionIndicator
              >
                <mat-button-toggle value="none">{{ 'users.access.none' | translate }}</mat-button-toggle>
                <mat-button-toggle value="read">{{ 'users.access.read' | translate }}</mat-button-toggle>
                <mat-button-toggle value="control" [disabled]="user.role === 'guest'">{{ 'users.access.control' | translate }}</mat-button-toggle>
              </mat-button-toggle-group>
            </div>
          }
        </div>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>{{ 'common.cancel' | translate }}</button>
      <button mat-flat-button (click)="save()" [disabled]="loading() || saving() || !!error()" data-testid="grants-save">
        @if (saving()) {
          <mat-spinner diameter="20" />
        }
        {{ 'common.save' | translate }}
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .rows { display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; }
    .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
    .zone { font: var(--mat-sys-title-small); }
    .error { color: var(--iaut-error); }
    mat-spinner { display: inline-block; margin-right: 0.5rem; }
  `,
})
export class GrantsDialogComponent {
  protected readonly user = inject<User>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<GrantsDialogComponent>);
  private readonly http = inject(HttpClient);

  protected readonly zones = signal<Zone[]>([]);
  protected readonly choices = signal<Record<string, Choice>>({});
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  private deviceGrants: Grant[] = [];

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [zones, grants] = await Promise.all([
        firstValueFrom(this.http.get<Zone[]>('/api/v1/zones')),
        firstValueFrom(this.http.get<Grant[]>(`/api/v1/users/${this.user.id}/grants`)),
      ]);
      this.zones.set(zones);
      this.deviceGrants = grants.filter((g) => g.scope === 'device');
      const map: Record<string, Choice> = {};
      for (const g of grants.filter((x) => x.scope === 'zone')) {
        map[g.scopeId] = g.level;
      }
      this.choices.set(map);
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected set(zoneId: string, choice: Choice): void {
    this.choices.update((c) => ({ ...c, [zoneId]: choice }));
  }

  protected async save(): Promise<void> {
    this.saving.set(true);
    this.error.set(null);
    const zoneGrants: Grant[] = Object.entries(this.choices())
      .filter(([, level]) => level !== 'none')
      .map(([scopeId, level]) => ({ scope: 'zone', scopeId, level: level as Level }));
    try {
      await firstValueFrom(this.http.put(`/api/v1/users/${this.user.id}/grants`, [...zoneGrants, ...this.deviceGrants]));
      this.ref.close(true);
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.saving.set(false);
    }
  }
}
