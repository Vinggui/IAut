import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslateModule } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { Service } from '../../core/models';

@Component({
  selector: 'app-service-chat-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ service.name }}</h2>
    <mat-dialog-content>
      <p>{{ 'deviceChat.privacy' | translate }}</p>
      <div class="log" role="log" aria-live="polite">
        @for (line of lines(); track $index) {
          <p><strong>{{ (line.mine ? 'deviceChat.you' : 'deviceChat.assistant') | translate }}:</strong> {{ line.text }}</p>
        }
        @if (sending()) { <p role="status">{{ 'deviceChat.working' | translate }}</p> }
        @if (failed()) { <p role="alert">{{ 'deviceChat.failed' | translate }}</p> }
      </div>
      <form (submit)="$event.preventDefault(); send()">
        <mat-form-field class="message">
          <mat-label>{{ 'deviceChat.message' | translate }}</mat-label>
          <textarea matInput name="message" [(ngModel)]="draft" maxlength="4000" [disabled]="sending()"></textarea>
        </mat-form-field>
        <button mat-flat-button type="submit" [disabled]="sending() || !draft.trim()">{{ 'deviceChat.send' | translate }}</button>
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end"><button mat-button mat-dialog-close>{{ 'common.close' | translate }}</button></mat-dialog-actions>
  `,
  styles: `.log { max-height: 45vh; overflow-y: auto; overflow-wrap: anywhere; white-space: pre-wrap; }
    .message { width: 100%; }`,
})
export class ServiceChatDialogComponent {
  protected readonly service = inject<Service>(MAT_DIALOG_DATA);
  private readonly http = inject(HttpClient);
  protected readonly lines = signal<{ mine: boolean; text: string }[]>([]);
  protected readonly sending = signal(false);
  protected readonly failed = signal(false);
  protected draft = '';

  protected async send(): Promise<void> {
    const message = this.draft.trim();
    if (!message || this.sending()) return;
    this.draft = '';
    this.lines.update((lines) => [...lines, { mine: true, text: message }]);
    this.sending.set(true);
    this.failed.set(false);
    try {
      const response = await firstValueFrom(this.http.post<{ reply: string }>(
        `/api/v1/services/${this.service.key.split('/').map(encodeURIComponent).join('/')}/chat`, { message },
      ));
      this.lines.update((lines) => [...lines, { mine: false, text: response.reply }]);
    } catch {
      this.failed.set(true);
    } finally {
      this.sending.set(false);
    }
  }
}
