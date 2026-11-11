import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { errorKey } from '../../core/api.interceptor';
import { Device } from '../../core/models';

@Component({
  selector: 'app-input-ai-security-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule, MatSelectModule, MatProgressSpinnerModule, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ 'inputAi.title' | translate: { name: device.name } }}</h2>
    <mat-dialog-content>
      <p>{{ 'inputAi.hint' | translate }}</p>
      <p>{{ 'inputAi.batchHint' | translate }}</p>
      @for (io of inputs; track io.id) {
        <mat-form-field class="row">
          <mat-label>{{ io.name || io.id }}</mat-label>
          <mat-select [ngModel]="choices()[io.id] ?? 0" (ngModelChange)="set(io.id, $event)" [disabled]="saving()" [attr.data-testid]="'ai-level-' + io.id">
            <mat-option [value]="0">{{ 'inputAi.driver' | translate }} ({{ ('inputAi.level' + (io.aiSuggestedLevel ?? 2)) | translate }})</mat-option>
            <mat-option [value]="1">{{ 'inputAi.level1' | translate }}</mat-option>
            <mat-option [value]="2">{{ 'inputAi.level2' | translate }}</mat-option>
            <mat-option [value]="3">{{ 'inputAi.level3' | translate }}</mat-option>
          </mat-select>
        </mat-form-field>
      }
      @if (error()) { <p role="alert">{{ error() }}</p> }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close [disabled]="saving()">{{ 'common.cancel' | translate }}</button>
      <button mat-flat-button (click)="save()" [disabled]="saving()" data-testid="ai-security-save">
        @if (saving()) { <mat-spinner diameter="18" /> }
        {{ 'common.save' | translate }}
      </button>
    </mat-dialog-actions>
  `,
  styles: `.row { display: block; width: 100%; } mat-spinner { display: inline-block; margin-right: 0.5rem; }`,
})
export class InputAiSecurityDialogComponent {
  protected readonly device = inject<Device>(MAT_DIALOG_DATA);
  protected readonly inputs = this.device.ios.filter((io) => io.writable);
  private readonly ref = inject(MatDialogRef<InputAiSecurityDialogComponent>);
  private readonly http = inject(HttpClient);
  private readonly t = inject(TranslateService);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly choices = signal<Record<string, number>>(Object.fromEntries(this.inputs.map((io) => [io.id, io.aiOverrideLevel ?? 0])));

  protected set(id: string, level: number): void {
    this.choices.update((levels) => ({ ...levels, [id]: level }));
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.ref.disableClose = true;
    this.error.set('');
    const levels = Object.fromEntries(Object.entries(this.choices()).filter(([, level]) => level !== 0));
    try {
      await firstValueFrom(this.http.put(`/api/v1/devices/${this.device.key}/ai-security`, { levels }));
      this.ref.close(true);
    } catch (e) {
      this.error.set(e instanceof HttpErrorResponse && typeof e.error?.error === 'string' ? e.error.error : this.t.instant(errorKey(e)));
    } finally {
      this.saving.set(false);
      this.ref.disableClose = false;
    }
  }
}
