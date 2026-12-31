import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { AiChatService } from '../../core/ai-chat.service';
import { errorKey } from '../../core/api.interceptor';

interface AgentKind { id: string; name: string; provider: string; models: { id: string; label: string }[]; signIn: string; termsUrl: string; }
interface AgentConfig {
  enabled: boolean; agent: string; model: string; minutes: number;
  installed: boolean; agents: AgentKind[];
  status?: { version: string; signedIn: boolean };
  error?: string;
}

/** Settings of the main account's External Agent. The kernel refuses every other account, which sees nothing here. */
@Component({
  selector: 'app-external-agent',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatButtonModule, MatCardModule, MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule, MatSlideToggleModule, TranslateModule],
  styles: `
    mat-card-content { display: grid; gap: var(--iaut-space-3); }
    .ok { color: var(--iaut-success); }
    p, ul { margin: 0; }
    .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: var(--iaut-space-3); }
    .status { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; }
    .hint { color: var(--mat-sys-on-surface-variant); font: var(--mat-sys-body-small); }
    .notice { padding: 0.75rem 1rem; border: 1px solid var(--mat-sys-outline-variant); border-radius: 8px; font: var(--mat-sys-body-medium); }
    .notice ul { padding-left: 1.25rem; display: grid; gap: 0.375rem; }
    code { display: block; padding: 0.5rem 0.75rem; border-radius: 8px; background: var(--mat-sys-surface-container-high); overflow-wrap: anywhere; user-select: all; }
    mat-card-actions { justify-content: flex-end; padding: 1rem; }
  `,
  template: `
    @if (failed()) {
      <p role="alert">{{ 'agent.loadFailed' | translate }} <button mat-button type="button" (click)="load()">{{ 'common.retry' | translate }}</button></p>
    }
    @if (config(); as c) {
      <mat-card appearance="outlined" data-testid="external-agent">
        <mat-card-header>
          <mat-card-title>{{ 'agent.title' | translate }}</mat-card-title>
          <mat-card-subtitle>{{ 'agent.subtitle' | translate }}</mat-card-subtitle>
        </mat-card-header>
        <mat-card-content>
          @if (!c.installed) {
            <p role="status">{{ 'agent.notInstalled' | translate }}</p>
          } @else {
            <mat-slide-toggle [(ngModel)]="c.enabled" [disabled]="busy()" data-testid="external-agent-enabled">{{ 'agent.enable' | translate }}</mat-slide-toggle>
            <div class="fields">
              <mat-form-field subscriptSizing="dynamic">
                <mat-label>{{ 'agent.program' | translate }}</mat-label>
                <mat-select [ngModel]="c.agent" (ngModelChange)="pickAgent($event)" data-testid="external-agent-program">
                  @for (option of c.agents; track option.id) { <mat-option [value]="option.id">{{ option.name }}</mat-option> }
                </mat-select>
              </mat-form-field>
              <mat-form-field subscriptSizing="dynamic">
                <mat-label>{{ 'ai.model' | translate }}</mat-label>
                <mat-select [(ngModel)]="c.model" data-testid="external-agent-model">
                  @for (option of kind()?.models; track option.id) { <mat-option [value]="option.id">{{ option.label }}</mat-option> }
                </mat-select>
              </mat-form-field>
              <mat-form-field subscriptSizing="dynamic">
                <mat-label>{{ 'agent.minutes' | translate }}</mat-label>
                <input matInput type="number" min="5" max="60" step="1" required pattern="[0-9]+" [(ngModel)]="c.minutes" #minutes="ngModel" data-testid="external-agent-minutes" />
                @if (minutes.invalid) { <mat-error>{{ 'agent.minutesError' | translate }}</mat-error> }
              </mat-form-field>
            </div>
            <div class="status" role="status" data-testid="external-agent-status">
              @if (c.status; as status) {
                <mat-icon aria-hidden="true" [class.ok]="status.signedIn">{{ status.signedIn ? 'check_circle' : 'login' }}</mat-icon>
                <span>{{ 'agent.connected' | translate: { version: status.version } }} · {{ (status.signedIn ? 'agent.signedIn' : 'agent.signedOut') | translate }}</span>
              } @else {
                <mat-icon aria-hidden="true">cloud_off</mat-icon>
                <span>{{ 'agent.notRunning' | translate }} {{ c.error }}</span>
              }
              <button mat-button type="button" (click)="check()" [disabled]="busy()" data-testid="external-agent-refresh">{{ 'agent.refresh' | translate }}</button>
            </div>
            @if (kind(); as agent) {
              @if (c.status && !c.status.signedIn) {
                <div data-testid="external-agent-sign-in">
                  <strong>{{ 'agent.signInTitle' | translate }}</strong>
                  <p>{{ 'agent.signIn' | translate }}</p>
                  <code>{{ agent.signIn }}</code>
                </div>
              }
              <div class="notice" role="note" data-testid="external-agent-notice">
                <ul>
                  <li>{{ 'agent.' + agent.id + '.responsibility' | translate }}
                    <a [href]="agent.termsUrl" target="_blank" rel="noopener noreferrer">{{ 'agent.terms' | translate: { provider: agent.provider } }}</a></li>
                  <li>{{ 'agent.' + agent.id + '.privacy' | translate }}</li>
                  <li>{{ 'agent.' + agent.id + '.usage' | translate }}</li>
                  <li>{{ 'agent.devices' | translate }}</li>
                </ul>
              </div>
            }
          }
        </mat-card-content>
        @if (c.installed) {
          <mat-card-actions>
            <button mat-flat-button type="button" (click)="save()" [disabled]="busy()" data-testid="external-agent-save">{{ 'common.save' | translate }}</button>
          </mat-card-actions>
        }
      </mat-card>
    }
  `,
})
export class ExternalAgentComponent {
  private readonly http = inject(HttpClient);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly chat = inject(AiChatService);
  protected readonly config = signal<AgentConfig | null>(null);
  protected readonly failed = signal(false);
  protected readonly busy = signal(false);
  protected readonly kind = computed(() => this.config()?.agents.find((agent) => agent.id === this.config()?.agent));

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.failed.set(false);
    try {
      this.config.set(await firstValueFrom(this.http.get<AgentConfig>('/api/v1/ai/agent')));
    } catch (e) {
      // Other administrators do not have this option.
      this.failed.set(!(e instanceof HttpErrorResponse && (e.status === 403 || e.status === 404)));
    }
  }

  /** Updates the connection without discarding unsaved choices. */
  protected async check(): Promise<void> {
    this.busy.set(true);
    try {
      const { status, error, installed } = await firstValueFrom(this.http.get<AgentConfig>('/api/v1/ai/agent'));
      this.config.update((c) => c && { ...c, status, error, installed });
    } catch (e) {
      this.report(e);
    } finally {
      this.busy.set(false);
    }
  }

  protected pickAgent(id: string): void {
    this.config.update((c) => c && { ...c, agent: id, model: c.agents.find((agent) => agent.id === id)?.models[0]?.id ?? '' });
  }

  protected async save(): Promise<void> {
    const c = this.config();
    if (!c || this.busy()) return;
    this.busy.set(true);
    try {
      this.config.set(await firstValueFrom(this.http.put<AgentConfig>('/api/v1/ai/agent',
        { enabled: c.enabled, agent: c.agent, model: c.model, minutes: c.minutes })));
      this.chat.refresh(false);
      this.snack.open(this.t.instant('agent.saved'), undefined, { duration: 2000 });
    } catch (e) {
      this.report(e);
    } finally {
      this.busy.set(false);
    }
  }

  private report(e: unknown): void {
    const text = e instanceof HttpErrorResponse && typeof e.error?.error === 'string' ? e.error.error : this.t.instant(errorKey(e));
    this.snack.open(text, this.t.instant('common.close'), { duration: 5000 });
  }
}
