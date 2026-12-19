import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Clipboard } from '@angular/cdk/clipboard';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import QRCode from 'qrcode';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { PairedDevice, PairingCode, RemoteConfig, RemoteMode, RemoteProvider, User } from '../../core/models';
import { activeSystem, connectionLink, localConnectionOrigin } from '../../core/systems';
import { AuthService } from '../../service/auth.service';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { PairedDevicesComponent } from '../../ui/paired-devices.component';
import { SkeletonComponent } from '../../ui/skeleton.component';

@Component({
  selector: 'app-remote',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    TranslateModule,
    SkeletonComponent,
    PairedDevicesComponent,
  ],
  templateUrl: './remote.component.html',
  styleUrl: './remote.component.scss',
})
export class RemoteComponent {
  private readonly http = inject(HttpClient);
  private readonly clipboard = inject(Clipboard);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly fb = inject(FormBuilder).nonNullable;
  private readonly dialog = inject(MatDialog);
  private readonly auth = inject(AuthService);
  protected readonly isAdmin = computed(() => this.auth.user()?.role === 'admin');

  protected readonly providers: RemoteProvider[] = ['none', 'cloudflare'];
  protected readonly modes: RemoteMode[] = ['named', 'quick'];

  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly saving = signal(false);
  protected readonly config = signal<RemoteConfig | null>(null);
  protected readonly provider = signal<RemoteProvider>('none');
  protected readonly mode = signal<RemoteMode>('named');

  protected readonly form = this.fb.group({ hostname: '', token: '', clearToken: false });

  protected readonly state = computed(() => this.config()?.status.state ?? 'off');
  protected readonly publicUrl = computed(() => this.isAdmin() ? (this.state() === 'online' ? this.config()?.status.url ?? '' : '') : this.invitation()?.publicUrl || '');
  protected readonly savedLocal = signal(localStorage.getItem('iaut.localAddress') || '');
  private readonly editedLocal = signal('');
  protected readonly localUrl = computed(() => this.editedLocal() || localConnectionOrigin(this.invitation()?.system.localUrl) ||
    localConnectionOrigin(this.savedLocal()) || (this.auth.connection()?.url !== this.auth.connection()?.publicUrl
      ? localConnectionOrigin(this.auth.connection()?.url) : '') ||
    (this.config()?.viaTunnel || this.auth.remoteRoute() || location.origin === this.invitation()?.publicUrl
      ? '' : localConnectionOrigin(activeSystem()?.url || location.origin)) || '');
  protected readonly invitation = signal<PairingCode | null>(null);
  protected readonly qr = signal('');
  protected readonly manualCopy = signal(false);
  protected readonly generating = signal(false);
  protected readonly invitationError = signal<string | null>(null);
  protected readonly users = signal<User[]>([]);
  protected readonly inviteUser = signal('');
  private readonly now = signal(Date.now());
  protected readonly expired = computed(() => !this.invitation() || Date.parse(this.invitation()!.expiresAt) <= this.now());
  protected readonly countdown = computed(() => {
    const seconds = Math.max(0, Math.ceil((Date.parse(this.invitation()?.expiresAt || '') - this.now()) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });
  protected readonly link = computed(() => {
    const r = this.invitation();
    const url = this.localUrl() || this.publicUrl();
    return r && url ? connectionLink({ url, publicUrl: this.publicUrl() || undefined, systemId: r.system.id, code: r.code }) : '';
  });
  protected readonly devices = signal<PairedDevice[] | null>(null);
  protected readonly devicesFailed = signal(false);
  protected readonly removing = signal<string | null>(null);

  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    const tick = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => { clearTimeout(this.timer); clearInterval(tick); });
    void this.load();
    if (this.isAdmin()) void this.loadDevices();
    effect(() => void this.drawQr(this.link()));
    if (this.isAdmin()) void this.loadUsers();
  }

  protected setLocal(raw: string): void {
    const url = localConnectionOrigin(raw);
    if (!url) {
      this.invitationError.set(this.t.instant('connection.invalidAddress'));
      return;
    }
    this.savedLocal.set(url);
    this.editedLocal.set(url);
    localStorage.setItem('iaut.localAddress', url);
    this.invitationError.set(null);
  }

  private async loadUsers(): Promise<void> {
    try {
      this.users.set((await firstValueFrom(this.http.get<User[]>('/api/v1/users'))).filter((u) => !u.disabled));
    } catch (e) {
      this.invitationError.set(this.t.instant(errorKey(e)));
    }
  }

  protected async generate(): Promise<void> {
    if (this.generating()) return;
    this.generating.set(true);
    this.invitation.set(null);
    this.manualCopy.set(false);
    this.invitationError.set(null);
    try {
      const path = this.isAdmin() ? '/api/v1/connections/invitation' : '/api/v1/me/pairing';
      this.invitation.set(await firstValueFrom(this.http.post<PairingCode>(path, this.isAdmin() ? { userId: this.inviteUser() } : {})));
      this.now.set(Date.now());
    } catch (e) {
      this.invitationError.set(this.t.instant(errorKey(e)));
    } finally {
      this.generating.set(false);
    }
  }

  protected async loadDevices(): Promise<void> {
    this.devicesFailed.set(false);
    try {
      this.devices.set(await firstValueFrom(this.http.get<PairedDevice[]>('/api/v1/paired-devices')));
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
            message: this.t.instant('pairing.removeMessage', { name: d.name, user: d.userName }),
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
      await firstValueFrom(this.http.delete(`/api/v1/paired-devices/${encodeURIComponent(d.id)}`));
      this.devices.update((list) => (list ?? []).filter((x) => x.id !== d.id));
      this.snack.open(this.t.instant('pairing.removed'), undefined, { duration: 2000 });
    } catch (e) {
      this.snack.open(this.t.instant(errorKey(e)), this.t.instant('common.close'), { duration: 5000 });
    } finally {
      this.removing.set(null);
    }
  }

  private async drawQr(url: string): Promise<void> {
    this.qr.set('');
    if (!url) {
      return;
    }
    try {
      const qr = await QRCode.toDataURL(url, { margin: 1, width: 224 });
      if (this.link() === url) this.qr.set(qr);
    } catch {
      this.invitationError.set(this.t.instant('connection.qrFailed'));
    }
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      if (this.isAdmin()) this.apply(await firstValueFrom(this.http.get<RemoteConfig>('/api/v1/remote')), true);
      if (!this.invitation()) await this.generate();
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  private apply(c: RemoteConfig, resetForm: boolean): void {
    this.config.set(c);
    if (resetForm) {
      this.provider.set(c.provider);
      this.mode.set(c.mode || 'named');
      this.form.reset({ hostname: c.hostname, token: '', clearToken: false });
    }
    this.schedulePoll();
  }

  /** While a tunnel is connecting (or reconnecting) refresh the status so the chip follows it. */
  private schedulePoll(): void {
    clearTimeout(this.timer);
    const s = this.state();
    if (s !== 'starting' && s !== 'error') {
      return;
    }
    this.timer = setTimeout(async () => {
      try {
        this.apply(await firstValueFrom(this.http.get<RemoteConfig>('/api/v1/remote')), false);
      } catch {
        this.schedulePoll();
      }
    }, 3000);
  }

  protected async save(): Promise<void> {
    if (this.saving()) {
      return;
    }
    this.saving.set(true);
    const f = this.form.getRawValue();
    const body = { provider: this.provider(), mode: this.mode(), hostname: f.hostname, token: f.token, clearToken: f.clearToken };
    try {
      this.apply(await firstValueFrom(this.http.put<RemoteConfig>('/api/v1/remote', body)), true);
      this.snack.open(this.t.instant('remote.saved'), undefined, { duration: 2000 });
    } catch (e) {
      const msg = e instanceof HttpErrorResponse && e.status === 400 ? (e.error as { error?: string })?.error : undefined;
      this.snack.open(msg ?? this.t.instant(errorKey(e)), this.t.instant('common.close'), { duration: 5000 });
    } finally {
      this.saving.set(false);
    }
  }

  protected async copy(): Promise<void> {
    const link = this.link();
    if (this.expired() || !link) return;
    let copied = false;
    try {
      copied = this.clipboard.copy(link);
    } catch {
      // Some browsers reject the legacy clipboard API.
    }
    if (!copied && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(link);
        copied = true;
      } catch {
        // Show the link for manual copying when clipboard permission is denied.
      }
    }
    if (this.link() !== link || this.expired()) return;
    this.manualCopy.set(!copied);
    if (copied) {
      this.snack.open(this.t.instant('remote.copied'), undefined, { duration: 2000 });
    }
  }
}
