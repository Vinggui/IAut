import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { isDemo } from '../../core/demo';
import { Role, User } from '../../core/models';
import { AuthService } from '../../service/auth.service';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';
import { SkeletonComponent } from '../../ui/skeleton.component';
import { GrantsDialogComponent } from './grants-dialog.component';

@Component({
  selector: 'app-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    TranslateModule,
    SkeletonComponent,
  ],
  templateUrl: './users.component.html',
  styleUrl: './users.component.scss',
})
export class UsersComponent {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly me = inject(AuthService).user;

  /** The website's demo keeps the people it came with. */
  protected readonly isDemo = isDemo;
  protected readonly roles: Role[] = ['admin', 'user', 'guest'];
  protected readonly users = signal<User[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly showForm = signal(false);
  protected readonly creating = signal(false);
  /** Id of the user with a request in flight, so only that card shows a spinner. */
  protected readonly working = signal<string | null>(null);

  protected readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    displayName: [''],
    password: ['', [Validators.required, Validators.minLength(8)]],
    role: ['user' as Role, Validators.required],
  });

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      this.users.set(await firstValueFrom(this.http.get<User[]>('/api/v1/users')));
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async create(): Promise<void> {
    if (this.form.invalid || this.creating()) {
      return;
    }
    this.creating.set(true);
    try {
      const u = await firstValueFrom(this.http.post<User>('/api/v1/users', this.form.getRawValue()));
      this.users.update((l) => [...l, u]);
      this.form.reset({ name: '', displayName: '', password: '', role: 'user' });
      this.showForm.set(false);
    } catch (e) {
      this.notify(errorKey(e));
    } finally {
      this.creating.set(false);
    }
  }

  protected setRole(u: User, role: Role): Promise<void> {
    return this.patch(u, { role });
  }

  protected toggleDisabled(u: User): Promise<void> {
    return this.patch(u, { disabled: !u.disabled });
  }

  protected permissions(u: User): void {
    this.dialog.open(GrantsDialogComponent, { data: u, width: '28rem', maxWidth: '95vw' });
  }

  protected async remove(u: User): Promise<void> {
    const ok = await firstValueFrom(
      this.dialog
        .open(ConfirmDialogComponent, {
          data: {
            title: this.t.instant('users.deleteTitle'),
            message: this.t.instant('users.deleteMessage', { name: u.displayName || u.name }),
            confirm: this.t.instant('common.delete'),
          },
        })
        .afterClosed(),
    );
    if (!ok) {
      return;
    }
    this.working.set(u.id);
    try {
      await firstValueFrom(this.http.delete(`/api/v1/users/${u.id}`));
      this.users.update((l) => l.filter((x) => x.id !== u.id));
    } catch (e) {
      const code = e instanceof HttpErrorResponse ? e.error?.code : undefined;
      this.notify(code === 'primary_account' ? 'users.primaryProtected'
        : code === 'primary_account_unknown' ? 'users.primaryUnknown'
        : errorKey(e) === 'error.conflict' ? 'users.lastAdmin' : errorKey(e));
    } finally {
      this.working.set(null);
    }
  }

  private async patch(u: User, body: Partial<Pick<User, 'role' | 'disabled'>>): Promise<void> {
    this.working.set(u.id);
    try {
      const updated = await firstValueFrom(this.http.patch<User>(`/api/v1/users/${u.id}`, body));
      this.users.update((l) => l.map((x) => (x.id === u.id ? updated : x)));
    } catch (e) {
      this.notify(errorKey(e) === 'error.conflict' ? 'users.lastAdmin' : errorKey(e));
      // Reload so the select shows the real server value again.
      await this.load();
    } finally {
      this.working.set(null);
    }
  }

  private notify(key: string): void {
    this.snack.open(this.t.instant(key), this.t.instant('common.close'));
  }
}
