import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslateModule } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { Service } from '../../core/models';
import { AuthService } from '../../service/auth.service';
import { ServiceChatDialogComponent } from './service-chat-dialog.component';

type Candidate = Pick<Service, 'key' | 'name' | 'icon' | 'kind'>;

@Component({
  selector: 'app-services',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatCardModule, MatIconModule, TranslateModule],
  template: `
    <section class="page">
      <header class="page-header">
        <h1 class="iaut-headline">{{ 'services.title' | translate }}</h1>
        <button mat-stroked-button (click)="load()" [disabled]="loading()"><mat-icon>refresh</mat-icon>{{ 'common.refresh' | translate }}</button>
      </header>
      @if (loading()) { <p role="status">{{ 'common.loading' | translate }}</p> }
      @if (error()) { <p role="alert">{{ 'error.generic' | translate }}</p> }
      @if (auth.isAdmin()) {
        <h2>{{ 'services.pending' | translate }}</h2>
        @if (!loading() && pending().length === 0) { <p>{{ 'services.noPending' | translate }}</p> }
        @for (candidate of pending(); track candidate.key) {
          <div class="candidate">
            <span>{{ candidate.name }} · {{ candidate.key }}</span>
            <button mat-stroked-button (click)="approve(candidate)" [disabled]="approving()">{{ 'services.add' | translate }}</button>
          </div>
        }
      }
      @if (!loading() && services().length === 0) { <p>{{ 'services.empty' | translate }}</p> }
      <div class="card-grid">
        @for (service of services(); track service.key) {
          <mat-card appearance="outlined">
            <mat-card-header>
              <mat-icon mat-card-avatar>{{ service.icon || 'extension' }}</mat-icon>
              <mat-card-title>{{ service.name }}</mat-card-title>
              <mat-card-subtitle>{{ service.online ? service.driverId : ('devices.offline' | translate) }}</mat-card-subtitle>
            </mat-card-header>
            <mat-card-actions>
              @if (service.kind === 'chat' && service.canControl) {
                <button mat-button [disabled]="!service.online" (click)="chat(service)">
                  <mat-icon>chat</mat-icon>{{ 'deviceChat.open' | translate }}
                </button>
              }
            </mat-card-actions>
          </mat-card>
        }
      </div>
    </section>
  `,
  styles: `.candidate { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem;
      padding: 0.75rem 1rem; margin-bottom: 0.5rem; border: 1px solid var(--iaut-line);
      border-radius: var(--iaut-radius-m); background: var(--iaut-surface); }
    mat-card-header { align-items: center; }
    mat-icon[mat-card-avatar] { display: grid; place-items: center; width: 48px; height: 48px; margin-bottom: 0;
      border-radius: 15px; background: var(--iaut-surface-soft); color: var(--iaut-accent); }`,
})
export class ServicesComponent {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  protected readonly auth = inject(AuthService);
  protected readonly services = signal<Service[]>([]);
  protected readonly pending = signal<Candidate[]>([]);
  protected readonly loading = signal(false);
  protected readonly approving = signal(false);
  protected readonly error = signal(false);

  constructor() { void this.load(); }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      const [services, pending] = await Promise.all([
        firstValueFrom(this.http.get<Service[]>('/api/v1/services')),
        this.auth.isAdmin() ? firstValueFrom(this.http.get<Candidate[]>('/api/v1/service-discoveries')) : Promise.resolve([]),
      ]);
      this.services.set(services);
      this.pending.set(pending);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async approve(service: Candidate): Promise<void> {
    this.approving.set(true);
    try {
      await firstValueFrom(this.http.post(`/api/v1/service-discoveries/${service.key.split('/').map(encodeURIComponent).join('/')}`, {}));
      await this.load();
    } catch {
      this.error.set(true);
    } finally {
      this.approving.set(false);
    }
  }

  protected chat(service: Service): void {
    this.dialog.open(ServiceChatDialogComponent, { data: service, width: '560px', maxWidth: '95vw' });
  }
}
