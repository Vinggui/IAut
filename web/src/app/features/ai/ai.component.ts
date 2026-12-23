import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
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
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { AiAutonomy, AiConfig, AiMode } from '../../core/models';
import { SkeletonComponent } from '../../ui/skeleton.component';
import { TelegramLinkComponent } from '../../ui/telegram-link.component';
import { AiChatService } from '../../core/ai-chat.service';
import { GpuHistoryComponent } from './gpu-history.component';

@Component({
  selector: 'app-ai',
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
    TelegramLinkComponent,
    GpuHistoryComponent,
  ],
  templateUrl: './ai.component.html',
  styleUrl: './ai.component.scss',
})
export class AiComponent {
  private readonly http = inject(HttpClient);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly chatService = inject(AiChatService);

  protected readonly modes: AiMode[] = ['disabled', 'local', 'local_proxy', 'external'];
  protected readonly levels: AiAutonomy[] = ['query', 'actuate', 'full'];

  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly saving = signal(false);
  protected readonly config = signal<AiConfig | null>(null);
  protected readonly mode = signal<AiMode>('disabled');
  protected readonly autonomy = signal<AiAutonomy>('query');
  protected readonly testing = signal(false);
  protected readonly testingVoice = signal(false);
  protected readonly voiceResult = signal<'ok' | 'error' | null>(null);
  protected readonly voiceError = signal('');

  protected readonly form = this.fb.group({
    localEndpoint: '',
    localModel: '',
    providerName: '',
    providerEndpoint: '',
    providerModel: '',
    apiKey: '',
    clearKey: false,
    telegramEnabled: false,
    telegramToken: '',
    clearTelegramToken: false,
    telegramHistoryExchanges: [200, [Validators.required, Validators.min(1), Validators.max(200), Validators.pattern(/^\d+$/)]],
    telegramHistoryHours: [24, [Validators.required, Validators.min(1), Validators.max(168), Validators.pattern(/^\d+$/)]],
    transcriptionUrl: '',
    transcriptionModel: 'whisper-1',
  });

  constructor() {
    void this.load();
  }

  protected usesLocal(): boolean {
    return this.mode() === 'local' || this.mode() === 'local_proxy';
  }

  protected usesProvider(): boolean {
    return this.mode() === 'local_proxy' || this.mode() === 'external';
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      this.apply(await firstValueFrom(this.http.get<AiConfig>('/api/v1/ai/config')));
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  private apply(c: AiConfig): void {
    this.voiceResult.set(null);
    this.voiceError.set('');
    this.config.set(c);
    this.mode.set(c.mode);
    this.autonomy.set(c.autonomy);
    this.form.reset({
      localEndpoint: c.local.endpoint,
      localModel: c.local.model,
      providerName: c.provider.name,
      providerEndpoint: c.provider.endpoint,
      providerModel: c.provider.model,
      apiKey: '',
      clearKey: false,
      telegramEnabled: c.messaging?.telegramEnabled ?? false,
      telegramToken: '',
      clearTelegramToken: false,
      telegramHistoryExchanges: c.messaging?.telegramHistoryExchanges ?? 200,
      telegramHistoryHours: c.messaging?.telegramHistoryHours ?? 24,
      transcriptionUrl: c.messaging?.transcriptionUrl ?? '',
      transcriptionModel: c.messaging?.transcriptionModel || 'whisper-1',
    });
  }

  protected async save(): Promise<void> {
    if (this.saving() || this.form.invalid) {
      return;
    }
    this.saving.set(true);
    const f = this.form.getRawValue();
    const body = {
      mode: this.mode(),
      autonomy: this.autonomy(),
      local: { endpoint: f.localEndpoint, model: f.localModel },
      provider: { name: f.providerName, endpoint: f.providerEndpoint, model: f.providerModel, apiKey: f.apiKey },
      clearKey: f.clearKey,
      clearTelegramToken: f.clearTelegramToken,
      messaging: { telegramEnabled: this.mode() !== 'disabled' && f.telegramEnabled, telegramToken: f.telegramToken,
        telegramHistoryExchanges: f.telegramHistoryExchanges, telegramHistoryHours: f.telegramHistoryHours,
        transcriptionUrl: f.transcriptionUrl, transcriptionModel: f.transcriptionModel },
    };
    try {
      this.apply(await firstValueFrom(this.http.put<AiConfig>('/api/v1/ai/config', body)));
      this.chatService.refresh();
      this.snack.open(this.t.instant('ai.saved'), undefined, { duration: 2000 });
    } catch (e) {
      // The kernel says exactly which field is wrong (bad URL, missing provider name, ...).
      const msg = e instanceof HttpErrorResponse && e.status === 400 ? (e.error as { error?: string })?.error : undefined;
      this.snack.open(msg ?? this.t.instant(errorKey(e)), this.t.instant('common.close'), { duration: 5000 });
    } finally {
      this.saving.set(false);
    }
  }

  private failure(e: unknown): string {
    return e instanceof HttpErrorResponse && typeof e.error?.error === 'string' ? e.error.error : this.t.instant(errorKey(e));
  }

  protected async testVoice(): Promise<void> {
    if (this.testingVoice() || this.saving()) return;
    this.testingVoice.set(true);
    this.voiceResult.set(null);
    this.voiceError.set('');
    try {
      await firstValueFrom(this.http.post('/api/v1/ai/voice/test', {}));
      this.voiceResult.set('ok');
    } catch (e) {
      this.voiceResult.set('error');
      this.voiceError.set(this.failure(e));
    } finally {
      this.testingVoice.set(false);
    }
  }

  protected async testConnection(): Promise<void> {
    this.testing.set(true);
    try {
      await firstValueFrom(this.http.post('/api/v1/ai/test', {}));
      this.config.update((c) => c ? { ...c, connected: true } : c);
      this.chatService.refresh(false);
      this.snack.open(this.t.instant('ai.connected'), undefined, { duration: 3000 });
    } catch (e) {
      this.config.update((c) => c ? { ...c, connected: false } : c);
      this.snack.open(this.failure(e), this.t.instant('common.close'));
    } finally { this.testing.set(false); }
  }

}
