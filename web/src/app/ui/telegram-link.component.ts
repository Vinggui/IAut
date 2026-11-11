import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { errorKey } from '../core/api.interceptor';

@Component({
  selector: 'app-telegram-link',
  imports: [MatButtonModule, MatCardModule, MatProgressSpinnerModule, TranslateModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined" data-testid="ai-telegram-link">
      <mat-card-header><mat-card-title>{{ 'ai.telegram' | translate }}</mat-card-title></mat-card-header>
      <mat-card-content>
        <p>{{ 'ai.telegramLinkHint' | translate }}</p>
        <button mat-button (click)="link()" [disabled]="busy()" data-testid="ai-telegram-link-button">{{ 'ai.telegramLink' | translate }}</button>
        <button mat-button (click)="unlink()" [disabled]="busy()">{{ 'ai.telegramUnlink' | translate }}</button>
        @if (busy()) { <mat-spinner diameter="18" /> }
        @if (command()) { <p class="command" data-testid="ai-telegram-command">{{ command() }}</p> }
        @if (error()) { <p role="alert">{{ error() }}</p> }
        @if (status()) { <p role="status">{{ status() }}</p> }
      </mat-card-content>
    </mat-card>`,
  styles: `.command { overflow-wrap: anywhere; user-select: all; }`,
})
export class TelegramLinkComponent {
  private readonly http = inject(HttpClient);
  private readonly t = inject(TranslateService);
  protected readonly command = signal('');
  protected readonly error = signal('');
  protected readonly status = signal('');
  protected readonly busy = signal(false);

  protected async link(): Promise<void> {
    await this.run(async () => {
      const r = await firstValueFrom(this.http.post<{ command: string }>('/api/v1/ai/telegram/link', {}));
      this.command.set(r.command);
    });
  }
  protected async unlink(): Promise<void> {
    await this.run(async () => {
      await firstValueFrom(this.http.delete('/api/v1/ai/telegram/link'));
      this.command.set('');
      this.status.set(this.t.instant('ai.telegramUnlinked'));
    });
  }
  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.status.set('');
    try { await action(); }
    catch (e) {
      this.error.set(e instanceof HttpErrorResponse && typeof e.error?.error === 'string' ? e.error.error : this.t.instant(errorKey(e)));
    } finally { this.busy.set(false); }
  }
}
