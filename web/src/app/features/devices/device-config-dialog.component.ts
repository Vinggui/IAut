import { ChangeDetectionStrategy, Component, computed, effect, inject, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';

import { errorKey } from '../../core/api.interceptor';
import { DeviceStore } from '../../core/device-store';
import { openRelayedPage } from '../drivers/open-relayed-page';
import { CardCommand, DeviceControlsComponent } from './device-controls.component';

/** Everything a device offers, and which of it the signed-in user wants on the main card. Opened with the device's key. */
@Component({
  selector: 'app-device-config-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatCheckboxModule, MatDialogModule, MatIconModule, TranslateModule, DeviceControlsComponent],
  template: `
    @if (device(); as d) {
      <h2 mat-dialog-title>{{ d.name }}</h2>
      <mat-dialog-content data-testid="device-config">
        @if (d.ios.length) {
          <p>{{ 'devices.cardHint' | translate }}</p>
          <mat-checkbox class="all" [checked]="shown() === d.ios.length" [indeterminate]="shown() > 0 && shown() < d.ios.length"
            (change)="showAll($event.checked)" data-testid="show-all">{{ 'devices.showAll' | translate }}</mat-checkbox>
          <app-device-controls [device]="d" [ios]="d.ios" [pending]="store.pending()" [selectable]="true"
            (send)="send($event)" (show)="save($event)" />
        } @else {
          <p>{{ 'devices.noControls' | translate }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions>
        @if (d.settingsPage) {
          <button mat-button type="button" (click)="openPage()" data-testid="device-open-page">
            <mat-icon>open_in_new</mat-icon>{{ 'devices.openPage' | translate }}
          </button>
        }
        <button mat-flat-button type="button" mat-dialog-close class="close" data-testid="device-config-close">{{ 'common.close' | translate }}</button>
      </mat-dialog-actions>
    }
  `,
  styles: `
    p { margin: 0 0 0.75rem; }
    .all { margin-left: -0.7rem; }
    .close { margin-left: auto; }
  `,
})
export class DeviceConfigDialogComponent {
  private readonly key = inject<string>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<DeviceConfigDialogComponent>);
  private readonly router = inject(Router);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  protected readonly store = inject(DeviceStore);
  private readonly controls = viewChild(DeviceControlsComponent);

  protected readonly device = computed(() => this.store.devices().find((d) => d.key === this.key));
  protected readonly shown = computed(() => {
    const d = this.device();
    return d?.ios.filter((io) => !d.hiddenIos?.includes(io.id)).length ?? 0;
  });

  constructor() {
    effect(() => {
      if (!this.device()) this.ref.close(); // removed, or no longer visible to this user
    });
  }

  protected async send(c: CardCommand): Promise<void> {
    const d = this.device();
    if (!d) return;
    try {
      await this.store.command(d, c.io, c.value);
    } catch (e) {
      this.notify(e);
      this.controls()?.reset();
    }
  }

  protected showAll(visible: boolean): void {
    void this.save(Object.fromEntries((this.device()?.ios ?? []).map((io) => [io.id, visible])));
  }

  protected async save(show: Record<string, boolean>): Promise<void> {
    try {
      await this.store.showIOs(this.key, show);
    } catch (e) {
      this.notify(e);
      this.controls()?.reset();
      void this.store.load();
    }
  }

  protected openPage(): void {
    const d = this.device();
    if (d && openRelayedPage(this.router, ['/devices', d.driverId, d.id, 'page'], d.name)) this.ref.close();
  }

  private notify(e: unknown): void {
    this.snack.open(this.t.instant(errorKey(e)), this.t.instant('common.close'), { duration: 4000 });
  }
}
