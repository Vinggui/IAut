import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, WritableSignal, computed, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { Rule, RuleFolder } from '../../core/models';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';

interface FolderDialogData {
  folder: RuleFolder;
  rules: WritableSignal<Rule[]>;
  folders: WritableSignal<RuleFolder[]>;
}

@Component({
  selector: 'app-rule-folder-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule, MatInputModule, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ 'rules.manageFolderNamed' | translate: { name: folder().name } }}</h2>
    <mat-dialog-content>
      <p>{{ 'rules.folderChangesImmediate' | translate }}</p>
      <form class="rename" (submit)="rename($event)">
        <mat-form-field subscriptSizing="dynamic">
          <mat-label>{{ 'rules.folderName' | translate }}</mat-label>
          <input matInput [formControl]="name" maxlength="80" data-testid="folder-edit-name" />
        </mat-form-field>
        <button mat-stroked-button type="submit" [disabled]="busy() || name.invalid || !name.value.trim() || name.value.trim() === folder().name">
          {{ 'rules.renameFolder' | translate }}
        </button>
      </form>

      <h3>{{ 'rules.rulesInFolder' | translate }}</h3>
      @if (inFolder().length === 0) {
        <p>{{ 'rules.folderEmpty' | translate }}</p>
      } @else {
        @for (rule of inFolder(); track rule.id) {
          <div class="rule-row">
            <span>{{ rule.name }}</span>
            <button mat-button type="button" [disabled]="busy()" (click)="move(rule, '')"
              [attr.aria-label]="'rules.removeRuleNamed' | translate: { name: rule.name }"
              [attr.data-testid]="'folder-remove-' + rule.id">{{ 'rules.removeFromFolder' | translate }}</button>
          </div>
        }
      }

      <h3>{{ 'rules.addToFolder' | translate }}</h3>
      @if (available().length === 0) {
        <p>{{ 'rules.noRulesToAdd' | translate }}</p>
      } @else {
        @for (rule of available(); track rule.id) {
          <div class="rule-row">
            <span>{{ rule.name }} <small>{{ 'rules.ruleSource' | translate: { name: sourceName(rule) } }}</small></span>
            <button mat-button type="button" [disabled]="busy()" (click)="move(rule, folder().id)"
              [attr.aria-label]="'rules.addRuleNamed' | translate: { name: rule.name, source: sourceName(rule) }"
              [attr.data-testid]="'folder-choice-' + rule.id">{{ 'rules.addRule' | translate }}</button>
          </div>
        }
      }
      @if (error()) { <p role="alert">{{ error() }}</p> }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button class="delete-folder" type="button" [disabled]="busy()" (click)="removeFolder()" data-testid="folder-delete">{{ 'rules.deleteFolder' | translate }}</button>
      <button mat-button type="button" [disabled]="busy()" mat-dialog-close>{{ 'common.close' | translate }}</button>
    </mat-dialog-actions>
  `,
  styles: `
    .rename, .rule-row { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .rule-row { justify-content: space-between; padding: .25rem 0; }
    .rule-row span { overflow-wrap: anywhere; }
    .delete-folder { margin-right: auto; --mat-button-text-label-text-color: var(--mat-sys-error); }
    small { color: var(--mat-sys-on-surface-variant); }
    [role=alert] { color: var(--mat-sys-error); }
  `,
})
export class RuleFolderDialogComponent {
  private readonly data = inject<FolderDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<RuleFolderDialogComponent>);
  private readonly dialog = inject(MatDialog);
  private readonly http = inject(HttpClient);
  private readonly t = inject(TranslateService);
  protected readonly folder = signal(this.data.folder);
  protected readonly name = new FormControl(this.data.folder.name, { nonNullable: true, validators: [Validators.required, Validators.maxLength(80)] });
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly inFolder = computed(() => this.data.rules().filter((rule) => rule.folderId === this.folder().id));
  protected readonly available = computed(() => this.data.rules().filter((rule) => rule.folderId !== this.folder().id));

  protected sourceName(rule: Rule): string {
    return this.data.folders().find((folder) => folder.id === rule.folderId)?.name ?? this.t.instant('rules.unfiled');
  }

  protected async rename(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.name.value.trim();
    if (!name || this.name.invalid || this.busy() || name === this.folder().name) return;
    await this.run(async () => {
      const updated = await firstValueFrom(this.http.patch<RuleFolder>(`/api/v1/rule-folders/${encodeURIComponent(this.folder().id)}`, { name }));
      this.folder.set(updated);
      this.name.setValue(updated.name);
      this.data.folders.update((folders) => folders.map((item) => item.id === updated.id ? updated : item).sort((a, b) => a.name.localeCompare(b.name)));
    });
  }

  protected async move(rule: Rule, folderId: string): Promise<void> {
    if (this.busy()) return;
    await this.run(async () => {
      await firstValueFrom(this.http.put(`/api/v1/rules/${encodeURIComponent(rule.id)}/folder`, { folderId }));
      this.data.rules.update((rules) => rules.map((item) => item.id === rule.id ? { ...item, folderId } : item));
    });
  }

  protected async removeFolder(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    try {
      const ok = await firstValueFrom(this.dialog.open(ConfirmDialogComponent, {
        data: {
          title: this.t.instant('rules.deleteFolderTitle'),
          message: this.t.instant('rules.deleteFolderMessage', { name: this.folder().name }),
          confirm: this.t.instant('common.delete'),
        },
      }).afterClosed());
      if (!ok) return;
      this.error.set('');
      const id = this.folder().id;
      await firstValueFrom(this.http.delete(`/api/v1/rule-folders/${encodeURIComponent(id)}`));
      this.data.folders.update((folders) => folders.filter((item) => item.id !== id));
      this.data.rules.update((rules) => rules.map((rule) => rule.folderId === id ? { ...rule, folderId: undefined } : rule));
      this.ref.close();
    } catch (e) {
      this.error.set(this.t.instant(errorKey(e)));
    } finally {
      this.busy.set(false);
      this.ref.disableClose = false;
    }
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set('');
    try {
      await action();
    } catch (e) {
      this.error.set(this.t.instant(errorKey(e)));
    } finally {
      this.busy.set(false);
      this.ref.disableClose = false;
    }
  }
}
