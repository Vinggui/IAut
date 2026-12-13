import { HttpClient } from '@angular/common/http';
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { Rule, RuleFolder } from '../../core/models';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { SkeletonComponent } from '../../ui/skeleton.component';
import { RuleFolderDialogComponent } from './rule-folder-dialog.component';

@Component({
  selector: 'app-rules',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, FormsModule, ReactiveFormsModule, RouterLink, MatButtonModule, MatCardModule, MatFormFieldModule, MatIconModule, MatInputModule, MatSlideToggleModule, TranslateModule, SkeletonComponent],
  templateUrl: './rules.component.html',
  styleUrl: './rules.component.scss',
})
export class RulesComponent {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly rules = signal<Rule[]>([]);
  protected readonly folders = signal<RuleFolder[]>([]);
  protected readonly folderName = this.fb.control('', [Validators.required, Validators.maxLength(80)]);
  protected readonly folderBusy = signal(false);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly busy = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      const [rules, folders] = await Promise.all([
        firstValueFrom(this.http.get<Rule[]>('/api/v1/rules')),
        firstValueFrom(this.http.get<RuleFolder[]>('/api/v1/rule-folders')),
      ]);
      this.rules.set(rules);
      this.folders.set(folders);
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected rulesIn(folderId: string): Rule[] {
    return this.rules().filter((rule) => this.visibleFolderId(rule) === folderId);
  }

  protected visibleFolderId(rule: Rule): string {
    return this.folders().some((folder) => folder.id === rule.folderId) ? rule.folderId || '' : '';
  }

  protected async addFolder(): Promise<void> {
    const name = this.folderName.value.trim();
    if (!name || this.folderName.invalid || this.folderBusy()) return;
    this.folderBusy.set(true);
    try {
      const folder = await firstValueFrom(this.http.post<RuleFolder>('/api/v1/rule-folders', { name }));
      this.folders.update((folders) => [...folders, folder].sort((a, b) => a.name.localeCompare(b.name)));
      this.folderName.reset('');
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.folderBusy.set(false);
    }
  }

  protected manageFolder(folder: RuleFolder): void {
    this.dialog.open(RuleFolderDialogComponent, {
      data: { folder, rules: this.rules, folders: this.folders },
      width: '36rem',
      maxWidth: '95vw',
    });
  }

  protected async toggle(r: Rule, enabled: boolean): Promise<void> {
    this.busy.set(r.id);
    try {
      const saved = await firstValueFrom(
        this.http.put<Rule>(`/api/v1/rules/${r.id}`, { name: r.name, enabled, graph: r.graph }),
      );
      this.rules.update((l) => l.map((x) => (x.id === r.id ? saved : x)));
    } catch (e) {
      this.notify(errorKey(e));
      await this.load();
    } finally {
      this.busy.set(null);
    }
  }

  protected async remove(r: Rule): Promise<void> {
    const ok = await firstValueFrom(
      this.dialog
        .open(ConfirmDialogComponent, {
          data: {
            title: this.t.instant('rules.deleteTitle'),
            message: this.t.instant('rules.deleteMessage', { name: r.name }),
            confirm: this.t.instant('common.delete'),
          },
        })
        .afterClosed(),
    );
    if (!ok) {
      return;
    }
    this.busy.set(r.id);
    try {
      await firstValueFrom(this.http.delete(`/api/v1/rules/${r.id}`));
      this.rules.update((l) => l.filter((x) => x.id !== r.id));
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.busy.set(null);
    }
  }

  private notify(key: string): void {
    this.snack.open(this.t.instant(key), this.t.instant('common.close'), { duration: 4000 });
  }
}
