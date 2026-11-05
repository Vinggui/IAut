import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, WritableSignal } from '@angular/core';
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
import { PairedDevice, RemoteConfig, RemoteMode, RemoteProvider } from '../../core/models';
import { activeSystem, pairingLink } from '../../core/systems';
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
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly fb = inject(FormBuilder).nonNullable;
  private readonly dialog = inject(MatDialog);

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
  protected readonly publicUrl = computed(() => (this.state() === 'online' ? this.config()?.status.url ?? '' : ''));
  /** The address this browser used; only useful for pairing when it is not the tunnel itself. */
  protected readonly localUrl = computed(() => (this.config()?.viaTunnel ? '' : location.origin));
  protected readonly publicQr = signal('');
  protected readonly localQr = signal('');
  protected readonly devices = signal<PairedDevice[] | null>(null);
  protected readonly devicesFailed = signal(false);
  protected readonly removing = signal<string | null>(null);

  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    void this.load();
    void this.loadDevices();
    effect(() => void this.drawQr(this.publicUrl(), this.publicQr));
    effect(() => void this.drawQr(this.localUrl(), this.localQr));
  }

  /** Address-only link: lets an already paired phone learn the addresses; it grants no access. */
  protected shareLink(url: string): string {
    return pairingLink({ url: this.localUrl() || url, publicUrl: this.publicUrl() || undefined, systemId: activeSystem()?.id });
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

  private async drawQr(url: string, into: WritableSignal<string>): Promise<void> {
    if (!url) {
      into.set('');
      return;
    }
    try {
      into.set(await QRCode.toDataURL(this.shareLink(url), { margin: 1, width: 192 }));
    } catch {
      into.set('');
    }
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      this.apply(await firstValueFrom(this.http.get<RemoteConfig>('/api/v1/remote')), true);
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

  protected async copy(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.shareLink(url));
      this.snack.open(this.t.instant('remote.copied'), undefined, { duration: 2000 });
    } catch {
      this.snack.open(this.shareLink(url), this.t.instant('common.close'));
    }
  }
}
