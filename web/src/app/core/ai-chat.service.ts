import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { Subject, catchError, exhaustMap, firstValueFrom, merge, of, switchMap, timeout, timer } from 'rxjs';
import { AuthService } from '../service/auth.service';
import { errorKey } from './api.interceptor';
import { RuleDraft } from './models';
import { apiBase } from './systems';

interface AiReply {
  reply: string;
  confirmation?: string;
  actions?: { device: string; io: string; value: string }[];
  sequence?: ({ kind: 'wait'; ms: number } | { kind: 'set'; device: string; io: string; value: string })[];
  job?: SequenceJob;
  ruleDraft?: RuleDraft;
  ruleBlocked?: string;
  saveConfirmation?: string;
}
interface SequenceJob {
  id: string;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  completed: number;
  total: number;
  error?: string;
}
interface AiStatus { enabled: boolean; connected: boolean; error?: string; }

@Injectable({ providedIn: 'root' })
export class AiChatService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly t = inject(TranslateService);
  private readonly refreshStatus = new Subject<void>();
  private generation = 0;
  readonly available = signal(false);
  readonly statusError = signal('');
  readonly opened = signal(false);
  readonly lines = signal<{ from: 'me' | 'ai' | 'note'; text: string }[]>([]);
  readonly draft = signal('');
  readonly sending = signal(false);
  readonly pending = signal<AiReply | null>(null);
  readonly ruleProposal = signal<AiReply | null>(null);
  readonly job = signal<SequenceJob | null>(null);
  readonly cancelling = signal(false);
  readonly jobError = signal('');
  private readonly runningId = computed(() => this.job()?.status === 'running' ? this.job()?.id : undefined);
  readonly canSend = computed(() => this.available() && !this.sending() && !this.runningId());

  constructor() {
    effect((onCleanup) => {
      const user = this.auth.user();
      const system = this.auth.activeSystem()?.id;
      const base = apiBase();
      const generation = ++this.generation;
      this.available.set(false);
      this.statusError.set('');
      this.opened.set(false);
      this.lines.set([]);
      this.draft.set('');
      this.pending.set(null);
      this.ruleProposal.set(null);
      this.job.set(null);
      this.jobError.set('');
      this.cancelling.set(false);
      this.sending.set(false);
      if (!user || (user.role !== 'admin' && user.role !== 'user') || !system) return;
      const sub = merge(timer(0, 30000), this.refreshStatus).pipe(
        switchMap(() => this.http.get<AiStatus>('/api/v1/ai/status').pipe(
          catchError((e: unknown) => of<AiStatus>({ enabled: false, connected: false, error: this.failure(e) })),
        )),
      ).subscribe((status) => {
        if (generation !== this.generation || base !== apiBase()) return;
        this.available.set(status.enabled && status.connected);
        this.statusError.set(status.error ?? '');
        if (!status.enabled || !status.connected) {
          if (!this.runningId()) this.opened.set(false);
          this.pending.set(null);
          this.ruleProposal.set(null);
        }
      });
      onCleanup(() => sub.unsubscribe());
    });
    effect((onCleanup) => {
      const id = this.runningId();
      if (!id) return;
      const generation = this.generation;
      const started = Date.now();
      const sub = timer(0, 600).pipe(exhaustMap(() =>
        this.http.get<SequenceJob>(this.jobUrl(id)).pipe(timeout(4000), catchError((err: unknown) => {
          if (generation === this.generation) {
            this.jobError.set(this.failure(err));
            if ((err instanceof HttpErrorResponse && err.status === 404) || Date.now() - started > 24000) this.job.set(null);
          }
          return of(null);
        })),
      )).subscribe((job) => {
        if (job && generation === this.generation) {
          this.jobError.set('');
          this.job.set(job);
        }
      });
      onCleanup(() => sub.unsubscribe());
    });
  }

  refresh(): void {
    this.pending.set(null);
    this.ruleProposal.set(null);
    this.refreshStatus.next();
  }

  toggle(): void {
    if (this.available() || this.job()) this.opened.update((open) => !open);
  }

  async send(): Promise<void> {
    const text = this.draft().trim();
    if (!text || !this.canSend()) return;
    this.lines.update((lines) => [...lines, { from: 'me', text }]);
    this.draft.set('');
    await this.request({ message: text });
  }

  async confirm(): Promise<void> {
    const confirmation = this.pending()?.confirmation;
    if (!confirmation || !this.canSend()) return;
    await this.request({ confirmation });
  }

  async saveRule(): Promise<void> {
    const saveConfirmation = this.ruleProposal()?.saveConfirmation;
    if (!saveConfirmation || !this.canSend()) return;
    await this.request({ saveConfirmation });
  }

  async cancelJob(): Promise<void> {
    const id = this.runningId();
    if (!id || this.cancelling()) return;
    const generation = this.generation;
    this.cancelling.set(true);
    try {
      await firstValueFrom(this.http.delete<SequenceJob>(this.jobUrl(id)).pipe(timeout(4000)));
    } catch (e) {
      if (generation === this.generation) this.lines.update((lines) => [...lines, { from: 'note', text: this.failure(e) }]);
    } finally {
      if (generation === this.generation) this.cancelling.set(false);
    }
  }

  private jobUrl(id: string): string {
    return `/api/v1/ai/sequences/${encodeURIComponent(id)}`;
  }

  private async request(body: { message: string } | { confirmation: string } | { saveConfirmation: string }): Promise<void> {
    const generation = this.generation;
    this.sending.set(true);
    this.pending.set(null);
    this.ruleProposal.set(null);
    try {
      const reply = await firstValueFrom(this.http.post<AiReply>('/api/v1/ai/chat', body));
      if (generation !== this.generation) return;
      this.lines.update((lines) => [...lines, { from: 'ai', text: reply.reply }]);
      this.pending.set(reply.confirmation ? reply : null);
      this.ruleProposal.set(reply.ruleDraft ? reply : null);
      if (reply.job) {
        this.jobError.set('');
        this.job.set(reply.job);
      }
    } catch (e) {
      if (generation !== this.generation) return;
      this.lines.update((lines) => [...lines, { from: 'note', text: this.failure(e) }]);
    } finally {
      if (generation === this.generation) this.sending.set(false);
    }
  }

  private failure(e: unknown): string {
    return e instanceof HttpErrorResponse && typeof e.error?.error === 'string' ? e.error.error : this.t.instant(errorKey(e));
  }
}
