import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, WritableSignal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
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
import { RemoteConfig, RemoteMode, RemoteProvider } from '../../core/models';
import { SkeletonComponent } from '../../ui/skeleton.component';

/** Pairing link understood by the system picker (see parsePairingCode). */
export function pairingLink(url: string): string {
  return `iaut://pair?url=${encodeURIComponent(url)}`;
}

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
  ],
  templateUrl: './remote.component.html',
  styleUrl: './remote.component.scss',
})
export class RemoteComponent {
  private readonly http = inject(HttpClient);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly fb = inject(FormBuilder).nonNullable;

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

  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    void this.load();
    effect(() => void this.drawQr(this.publicUrl(), this.publicQr));
    effect(() => void this.drawQr(this.localUrl(), this.localQr));
  }

  private async drawQr(url: string, into: WritableSignal<string>): Promise<void> {
    if (!url) {
      into.set('');
      return;
    }
    try {
      into.set(await QRCode.toDataURL(pairingLink(url), { margin: 1, width: 192 }));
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
      await navigator.clipboard.writeText(pairingLink(url));
      this.snack.open(this.t.instant('remote.copied'), undefined, { duration: 2000 });
    } catch {
      this.snack.open(pairingLink(url), this.t.instant('common.close'));
    }
  }
}
