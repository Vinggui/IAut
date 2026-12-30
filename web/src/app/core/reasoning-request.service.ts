import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, Injectable, inject } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { TranslateModule } from '@ngx-translate/core';
import { firstValueFrom, fromEvent, takeUntil } from 'rxjs';
import { apiBase } from './systems';
import { session } from './session';

@Component({
  selector: 'app-reasoning-consent',
  imports: [MatDialogModule, MatButtonModule, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ 'reasoning.confirmTitle' | translate }}</h2>
    <mat-dialog-content><p>{{ data.key | translate: data.params }}</p></mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [mat-dialog-close]="false">{{ 'common.cancel' | translate }}</button>
      <button mat-flat-button [mat-dialog-close]="true" data-testid="reasoning-approve">{{ 'reasoning.approve' | translate }}</button>
    </mat-dialog-actions>`,
})
export class ReasoningConsentComponent {
  readonly data = inject<{ key: string; params?: Record<string, string> }>(MAT_DIALOG_DATA);
}

@Injectable({ providedIn: 'root' })
export class ReasoningRequestService {
  private readonly http = inject(HttpClient);
  private readonly dialogs = inject(MatDialog);

  async post<T>(url: string, body: object, isCurrent: () => boolean = () => true,
    options: { signal?: AbortSignal; externalApproved?: () => void; externalWarning?: { key: string; params?: Record<string, string> } } = {}): Promise<T> {
    const base = apiBase(), token = session.get();
    let request = structuredClone(body);
    const approved = new Set<string>();
    for (;;) {
      try {
        const response = this.http.post<T>(url, request);
        // Cancelling the request also stops inference on the server.
        return await firstValueFrom(options.signal ? response.pipe(takeUntil(fromEvent(options.signal, 'abort'))) : response);
      } catch (error) {
        const message = error instanceof HttpErrorResponse && typeof error.error?.error === 'string' ? error.error.error : '';
        const field = message.startsWith('Heavy reasoning is unavailable.') ? 'allowLightFallback'
          : message.startsWith('The selected model uses an external provider.') ? 'externalConsent' : '';
        if (!field || approved.has(field)) throw error;
        const confirmed = await firstValueFrom(this.dialogs.open(ReasoningConsentComponent, {
          data: field === 'allowLightFallback' ? { key: 'reasoning.fallbackWarning' } : options.externalWarning ?? { key: 'reasoning.externalWarning' },
          maxWidth: '32rem',
        }).afterClosed());
        if (!confirmed || !isCurrent() || base !== apiBase() || token !== session.get()) throw error;
        approved.add(field);
        if (field === 'externalConsent') options.externalApproved?.();
        request = { ...request, [field]: true };
      }
    }
  }
}
