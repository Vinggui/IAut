import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { PairedDevice } from '../../core/models';
import { activeSystem } from '../../core/systems';
import { AuthService } from '../../service/auth.service';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { PairedDevicesComponent } from '../../ui/paired-devices.component';
import { SkeletonComponent } from '../../ui/skeleton.component';
import { TelegramLinkComponent } from '../../ui/telegram-link.component';

/** Account profile and enrolled devices; new invitations live in Connections. */
@Component({
  selector: 'app-account',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatCardModule, MatIconModule, MatSlideToggleModule, TranslateModule, PairedDevicesComponent, SkeletonComponent, TelegramLinkComponent],
  templateUrl: './account.component.html',
  styleUrl: './account.component.scss',
})
export class AccountComponent {
  private readonly http = inject(HttpClient);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly dialog = inject(MatDialog);
  protected readonly auth = inject(AuthService);

  protected readonly system = activeSystem;
  protected readonly devices = signal<PairedDevice[] | null>(null);
  protected readonly devicesFailed = signal(false);
  protected readonly removing = signal<string | null>(null);
  protected readonly memoryEnabled = signal<boolean | null>(null);
  protected readonly memoryBusy = signal(false);
  protected readonly memoryFailed = signal(false);

  constructor() {
    void this.loadDevices();
    if (this.auth.user()?.role !== 'guest') void this.loadMemory();
  }

  protected async loadMemory(): Promise<void> {
    this.memoryFailed.set(false);
    try {
      const state = await firstValueFrom(this.http.get<{ enabled: boolean }>('/api/v1/me/ai-memory'));
      this.memoryEnabled.set(state.enabled);
    } catch {
      this.memoryFailed.set(true);
    }
  }

  protected async setMemory(enabled: boolean): Promise<void> {
    this.memoryBusy.set(true);
    try {
      const state = await firstValueFrom(this.http.put<{ enabled: boolean }>('/api/v1/me/ai-memory', { enabled }));
      this.memoryEnabled.set(state.enabled);
    } catch (e) {
      this.snack.open(this.t.instant(errorKey(e)), this.t.instant('common.close'), { duration: 5000 });
      this.memoryEnabled.set(null);
      await this.loadMemory();
    } finally {
      this.memoryBusy.set(false);
    }
  }

  protected async clearMemory(): Promise<void> {
    const confirmed = await firstValueFrom(this.dialog.open(ConfirmDialogComponent, { data: {
      title: this.t.instant('account.memoryClear'),
      message: this.t.instant('account.memoryClearConfirm'),
      confirm: this.t.instant('account.memoryClear'),
    } }).afterClosed());
    if (!confirmed) return;
    this.memoryBusy.set(true);
    try {
      await firstValueFrom(this.http.delete('/api/v1/me/ai-memory'));
      this.snack.open(this.t.instant('account.memoryCleared'), undefined, { duration: 2000 });
    } catch (e) {
      this.snack.open(this.t.instant(errorKey(e)), this.t.instant('common.close'), { duration: 5000 });
    } finally {
      this.memoryBusy.set(false);
    }
  }

  protected async loadDevices(): Promise<void> {
    this.devicesFailed.set(false);
    try {
      this.devices.set(await firstValueFrom(this.http.get<PairedDevice[]>('/api/v1/me/devices')));
    } catch {
      this.devicesFailed.set(true);
    }
  }

  protected async unpair(d: PairedDevice): Promise<void> {
    const ok = await firstValueFrom(
      this.dialog
        .open(ConfirmDialogComponent, {
          data: {
            title: this.t.instant('pairing.removeTitle'),
            message: this.t.instant(d.current ? 'pairing.removeSelf' : 'pairing.removeMessage', { name: d.name, user: d.userName }),
            confirm: this.t.instant('pairing.remove'),
          },
        })
        .afterClosed(),
    );
    if (!ok) {
      return;
    }
    this.removing.set(d.id);
    try {
      await firstValueFrom(this.http.delete(`/api/v1/me/devices/${encodeURIComponent(d.id)}`));
      this.devices.update((list) => (list ?? []).filter((x) => x.id !== d.id));
      this.snack.open(this.t.instant('pairing.removed'), undefined, { duration: 2000 });
    } catch (e) {
      this.snack.open(this.t.instant(errorKey(e)), this.t.instant('common.close'), { duration: 5000 });
    } finally {
      this.removing.set(null);
    }
  }
}
