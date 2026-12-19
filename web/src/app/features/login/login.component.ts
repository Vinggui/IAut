import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { Router } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';

import { errorKey } from '../../core/api.interceptor';
import { AuthService } from '../../service/auth.service';
import { SkeletonComponent } from '../../ui/skeleton.component';

@Component({
  selector: 'app-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    TranslateModule,
    SkeletonComponent,
  ],
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss',
})
export class LoginComponent {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly errorStatus = signal<number | null>(null);

  protected readonly loginForm = this.fb.group({
    name: ['', Validators.required],
    password: ['', Validators.required],
  });

  protected readonly tokenForm = this.fb.group({
    token: ['', Validators.required],
  });

  protected readonly setupForm = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    displayName: [''],
    password: ['', [Validators.required, Validators.minLength(8)]],
    confirm: ['', Validators.required],
  });

  constructor() {
    void this.auth.init().then(() => {
      if (!this.auth.activeSystem() && !this.auth.embedded()) {
        void this.router.navigate(['/systems']);
      } else if (this.auth.user()) {
        void this.router.navigate(['/devices']);
      }
    });
  }

  protected get mismatch(): boolean {
    const v = this.setupForm.value;
    return !!v.confirm && v.password !== v.confirm;
  }

  protected async signIn(): Promise<void> {
    if (this.loginForm.invalid || this.busy()) {
      return;
    }
    const { name, password } = this.loginForm.getRawValue();
    await this.run(() => this.auth.signIn(name, password));
  }

  protected async createAdmin(): Promise<void> {
    if (this.setupForm.invalid || this.mismatch || this.busy()) {
      return;
    }
    const { name, displayName, password } = this.setupForm.getRawValue();
    await this.run(() => this.auth.setup(name, displayName, password));
  }

  protected switchSystem(): void {
    void this.router.navigate(['/systems']);
  }

  protected async retry(): Promise<void> {
    this.error.set(null);
    await this.auth.retry();
    if (this.auth.user()) {
      await this.router.navigate(['/devices']);
    }
  }

  protected async useToken(): Promise<void> {
    if (this.tokenForm.invalid || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    const token = this.tokenForm.getRawValue().token.trim();
    this.tokenForm.reset();
    try {
      await this.auth.useBootstrapToken(token);
    } catch (e) {
      this.error.set(e instanceof HttpErrorResponse && e.status === 0 ? 'error.offline' : 'pairing.tokenInvalid');
    } finally {
      this.busy.set(false);
    }
  }

  private async run(action: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.errorStatus.set(null);
    try {
      await action();
      try {
        await this.router.navigate(['/devices']);
      } catch {
        this.error.set('login.navigationFailed');
      }
    } catch (e) {
      if (e instanceof HttpErrorResponse && e.status >= 400 && errorKey(e) === 'error.generic') {
        this.errorStatus.set(e.status);
        this.error.set('login.serverFailure');
      } else if (e instanceof HttpErrorResponse && e.status >= 200 && e.status < 300) {
        this.error.set('login.invalidResponse');
      } else {
        this.error.set(errorKey(e) === 'error.unauthorized' ? 'login.invalid' : errorKey(e));
      }
    } finally {
      this.busy.set(false);
    }
  }
}
