import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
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
  imports: [MatButtonModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatIconModule, MatInputModule, TranslateModule, DeviceControlsComponent],
  template: `
    @if (device(); as d) {
      <h2 mat-dialog-title>
        @if (renaming()) {
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>{{ 'devices.name' | translate }}</mat-label>
            <input #nameField matInput maxlength="60" autocomplete="off" [value]="d.name" [placeholder]="d.driverName ?? d.name"
              (keydown.enter)="$event.preventDefault(); rename(nameField.value)" (keydown.escape)="cancelRename($event)" (blur)="rename(nameField.value)"
              data-testid="device-name-field" />
          </mat-form-field>
        } @else if (d.canControl) {
          <button #nameButton type="button" class="name" (click)="startRename()" data-testid="device-name"
            [attr.aria-label]="'devices.rename' | translate: { name: d.name }">
            <span>{{ d.name }}</span><mat-icon>edit</mat-icon>
          </button>
        } @else {
          {{ d.name }}
        }
      </h2>
      <mat-dialog-content data-testid="device-config">
        @if (renaming()) {
          <p data-testid="device-name-hint">{{ 'devices.nameHint' | translate: { name: d.driverName ?? d.name } }}</p>
        } @else if (d.driverName) {
          <p data-testid="device-driver-name">{{ 'devices.driverName' | translate: { name: d.driverName } }}</p>
        }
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
    h2 mat-form-field { width: 100%; margin-top: 1.25rem; }
    .name { display: inline-flex; align-items: center; gap: 0.5rem; max-width: 100%; margin: 0 -0.5rem; padding: 0.25rem 0.5rem; border: 0; border-radius: var(--iaut-radius-s);
      background: none; color: inherit; font: inherit; letter-spacing: inherit; text-align: left; cursor: pointer; }
    .name span { min-width: 0; overflow-wrap: anywhere; }
    .name mat-icon { flex: none; width: 20px; height: 20px; font-size: 20px; color: var(--mat-sys-on-surface-variant); }
    .name:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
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
  private readonly injector = inject(Injector);
  private readonly nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');
  private readonly nameButton = viewChild<ElementRef<HTMLButtonElement>>('nameButton');
  protected readonly renaming = signal(false);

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

  protected startRename(): void {
    this.renaming.set(true);
    afterNextRender(() => this.nameField()?.nativeElement.select(), { injector: this.injector });
  }

  /**
   * Saves on Enter and when the field loses focus; leaving the field after Enter does not save again.
   * Enter must not also press the name button, which gets the focus back.
   */
  protected async rename(text: string): Promise<void> {
    const d = this.device();
    if (!this.renaming() || !d) return;
    this.stopRename();
    const name = text.trim();
    if (name === d.name || (!name && !d.driverName)) return;
    try {
      await this.store.rename(d, name);
    } catch (e) {
      this.notify(e);
    }
  }

  protected cancelRename(event: Event): void {
    event.stopPropagation(); // the dialog stays open
    this.stopRename();
  }

  private stopRename(): void {
    const focused = document.activeElement === this.nameField()?.nativeElement;
    this.renaming.set(false);
    if (focused) afterNextRender(() => this.nameButton()?.nativeElement.focus(), { injector: this.injector });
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
