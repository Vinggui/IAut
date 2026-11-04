import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { Rule } from '../../core/models';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { SkeletonComponent } from '../../ui/skeleton.component';

@Component({
  selector: 'app-rules',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatCardModule, MatIconModule, MatSlideToggleModule, TranslateModule, SkeletonComponent],
  templateUrl: './rules.component.html',
  styleUrl: './rules.component.scss',
})
export class RulesComponent {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);

  protected readonly rules = signal<Rule[]>([]);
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
      this.rules.set(await firstValueFrom(this.http.get<Rule[]>('/api/v1/rules')));
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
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
