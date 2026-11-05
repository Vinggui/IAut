import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import QRCode from 'qrcode';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { PairedDevice, PairingCode } from '../../core/models';
import { activeSystem, pairingLink } from '../../core/systems';
import { AuthService } from '../../service/auth.service';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { PairedDevicesComponent } from '../../ui/paired-devices.component';
import { SkeletonComponent } from '../../ui/skeleton.component';

interface ShownCode {
  link: string;
  qr: string;
  expiresAt: number;
}

/** The signed-in user's own page: profile, pairing a phone for remote access, and their paired phones. */
@Component({
  selector: 'app-account',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatCardModule, MatIconModule, MatProgressSpinnerModule, TranslateModule, PairedDevicesComponent, SkeletonComponent],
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
  protected readonly generating = signal(false);
  protected readonly code = signal<ShownCode | null>(null);
  protected readonly codeError = signal<string | null>(null);
  protected readonly devices = signal<PairedDevice[] | null>(null);
  protected readonly devicesFailed = signal(false);
  protected readonly removing = signal<string | null>(null);

  private readonly now = signal(Date.now());
  protected readonly secondsLeft = computed(() => {
    const c = this.code();
    return c ? Math.max(0, Math.round((c.expiresAt - this.now()) / 1000)) : 0;
  });
  protected readonly countdown = computed(() => {
    const s = this.secondsLeft();
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  });

  private tick?: ReturnType<typeof setInterval>;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearInterval(this.tick));
    void this.loadDevices();
  }

  protected async generate(): Promise<void> {
    if (this.generating()) {
      return;
    }
    this.generating.set(true);
    this.codeError.set(null);
    try {
      const r = await firstValueFrom(this.http.post<PairingCode>('/api/v1/me/pairing', {}));
      const link = pairingLink({
        url: activeSystem()?.url || location.origin,
        publicUrl: r.publicUrl || activeSystem()?.publicUrl || undefined,
        systemId: r.system?.id || activeSystem()?.id,
        code: r.code,
      });
      const qr = await QRCode.toDataURL(link, { margin: 1, width: 224 });
      this.code.set({ link, qr, expiresAt: Date.parse(r.expiresAt) || Date.now() + 10 * 60_000 });
      this.startTicking();
    } catch (e) {
      const msg = e instanceof HttpErrorResponse && (e.status === 400 || e.status === 403) ? (e.error as { error?: string } | null)?.error : undefined;
      this.codeError.set(msg ?? this.t.instant(errorKey(e)));
    } finally {
      this.generating.set(false);
    }
  }

  private startTicking(): void {
    clearInterval(this.tick);
    this.now.set(Date.now());
    this.tick = setInterval(() => {
      this.now.set(Date.now());
      if (this.secondsLeft() === 0) {
        clearInterval(this.tick);
        // The phone has probably been paired by now; show it in the list.
        void this.loadDevices();
      }
    }, 1000);
  }

  protected done(): void {
    clearInterval(this.tick);
    this.code.set(null);
    void this.loadDevices();
  }

  protected async copy(): Promise<void> {
    const link = this.code()?.link;
    if (!link) {
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      this.snack.open(this.t.instant('pairing.copied'), undefined, { duration: 2000 });
    } catch {
      this.snack.open(link, this.t.instant('common.close'));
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
