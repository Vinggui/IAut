import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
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
  imports: [MatButtonModule, MatCardModule, MatIconModule, TranslateModule, PairedDevicesComponent, SkeletonComponent, TelegramLinkComponent],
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

  constructor() {
    void this.loadDevices();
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
