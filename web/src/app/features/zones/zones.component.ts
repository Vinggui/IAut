import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { Zone } from '../../core/models';
import { AuthService } from '../../service/auth.service';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { SkeletonComponent } from '../../ui/skeleton.component';

@Component({
  selector: 'app-zones',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TranslateModule,
    SkeletonComponent,
  ],
  templateUrl: './zones.component.html',
  styleUrl: './zones.component.scss',
})
export class ZonesComponent {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  protected readonly auth = inject(AuthService);

  protected readonly zones = signal<Zone[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly adding = signal(false);
  protected readonly deleting = signal<string | null>(null);

  protected readonly name = inject(FormBuilder).nonNullable.control('', [Validators.required, Validators.maxLength(60)]);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      this.zones.set(await firstValueFrom(this.http.get<Zone[]>('/api/v1/zones')));
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async add(): Promise<void> {
    const name = this.name.value.trim();
    if (!name || this.adding()) {
      return;
    }
    this.adding.set(true);
    try {
      const z = await firstValueFrom(this.http.post<Zone>('/api/v1/zones', { name }));
      this.zones.update((l) => [...l, z].sort((a, b) => a.name.localeCompare(b.name)));
      this.name.reset('');
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.adding.set(false);
    }
  }

  protected async remove(z: Zone): Promise<void> {
    const ok = await firstValueFrom(
      this.dialog
        .open(ConfirmDialogComponent, {
          data: {
            title: this.t.instant('zones.deleteTitle'),
            message: this.t.instant('zones.deleteMessage', { name: z.name }),
            confirm: this.t.instant('common.delete'),
          },
        })
        .afterClosed(),
    );
    if (!ok) {
      return;
    }
    this.deleting.set(z.id);
    try {
      await firstValueFrom(this.http.delete(`/api/v1/zones/${z.id}`));
      this.zones.update((l) => l.filter((x) => x.id !== z.id));
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.deleting.set(null);
    }
  }

  private notify(key: string): void {
    this.snack.open(this.t.instant(key), this.t.instant('common.close'));
  }
}
