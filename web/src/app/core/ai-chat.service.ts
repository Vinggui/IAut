import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { Subject, catchError, exhaustMap, firstValueFrom, merge, of, switchMap, timeout, timer } from 'rxjs';
import { AuthService } from '../service/auth.service';
import { errorKey } from './api.interceptor';
import { RuleDraft, RuleGraph } from './models';
import { apiBase } from './systems';
import { ReasoningRequestService } from './reasoning-request.service';
import { AiModelsService } from './ai-models.service';

interface AiReply {
  reply: string;
  language?: string;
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

export interface RuleEditorSnapshot {
  id: string;
  name: string;
  enabled: boolean;
  graph: RuleGraph;
}

export interface RuleEditorSession {
  snapshot(): RuleEditorSnapshot;
  apply(draft: RuleDraft): void;
}

@Injectable({ providedIn: 'root' })
export class AiChatService {
  private readonly reasoningRequests = inject(ReasoningRequestService);
  readonly models = inject(AiModelsService);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly t = inject(TranslateService);
  private readonly refreshStatus = new Subject<void>();
  private generation = 0;
  private editorGeneration = 0;
  private ruleEditor: RuleEditorSession | null = null;
  private ruleHistory: { role: 'user' | 'assistant'; text: string }[] = [];
  private history: { role: 'user' | 'assistant'; text: string }[] = [];
  private language = '';
  private modelsStale = false;
  readonly available = signal(false);
  readonly statusError = signal('');
  readonly opened = signal(false);
  readonly ruleEditorActive = signal(false);
  readonly lines = signal<{ from: 'me' | 'ai' | 'note'; text: string }[]>([]);
  readonly draft = signal('');
  readonly sending = signal(false);
  readonly pending = signal<AiReply | null>(null);
  readonly ruleProposal = signal<AiReply | null>(null);
  readonly job = signal<SequenceJob | null>(null);
  readonly cancelling = signal(false);
  readonly jobError = signal('');
  private readonly runningId = computed(() => this.job()?.status === 'running' ? this.job()?.id : undefined);
  readonly canSend = computed(() => this.available() && !this.sending() && !this.runningId() && !this.pending());
  readonly canDecide = computed(() => !this.sending() && !this.runningId());
  readonly canSaveRule = computed(() => this.available() && this.canDecide());

  constructor() {
    effect((onCleanup) => {
      const user = this.auth.user();
      const system = this.auth.activeSystem()?.id;
      const base = apiBase();
      const generation = ++this.generation;
      this.available.set(false);
      this.models.clear();
      this.statusError.set('');
      this.opened.set(false);
      this.ruleEditor = null;
      this.editorGeneration++;
      this.ruleHistory = [];
      this.history = [];
      this.language = '';
      this.ruleEditorActive.set(false);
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
        const available = status.enabled && status.connected;
        if (available && (!this.available() || this.modelsStale)) {
          this.modelsStale = false;
          void this.models.load();
        }
        this.available.set(available);
        this.statusError.set(status.error ?? '');
        if ((!status.enabled || !status.connected) && !this.pending()) {
          if (!this.runningId()) this.opened.set(false);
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

  refresh(clearProposal = true): void {
    if (clearProposal) {
      this.pending.set(null);
      this.ruleProposal.set(null);
    }
    this.modelsStale = true;
    this.refreshStatus.next();
  }

  toggle(): void {
    if (this.available() || this.job() || this.pending()) this.opened.update((open) => !open);
  }

  openRuleEditor(editor: RuleEditorSession): void {
    if (!this.available()) return;
    if (this.ruleEditor !== editor) {
      this.editorGeneration++;
      this.ruleEditor = editor;
      this.ruleHistory = [];
      this.lines.update((lines) => [...lines, { from: 'note', text: this.t.instant('ai.ruleEditorStarted') }]);
    }
    this.pending.set(null);
    this.ruleProposal.set(null);
    this.ruleEditorActive.set(true);
    this.opened.set(true);
  }

  closeRuleEditor(editor?: RuleEditorSession): void {
    if (editor && this.ruleEditor !== editor) return;
    this.ruleEditor = null;
    this.editorGeneration++;
    this.ruleHistory = [];
    this.ruleEditorActive.set(false);
  }

  async send(): Promise<void> {
    const text = this.draft().trim();
    if (!text || !this.canSend()) return;
    this.lines.update((lines) => [...lines, { from: 'me', text }]);
    this.draft.set('');
    const editor = this.ruleEditor;
    if (editor) {
      await this.requestRuleEdit(text, editor);
    } else {
      await this.request({ message: text, history: this.history.slice(-8) });
    }
  }

  private async requestRuleEdit(message: string, editor: RuleEditorSession): Promise<void> {
    const generation = this.generation;
    const editorGeneration = this.editorGeneration;
    const snapshot = structuredClone(editor.snapshot());
    this.sending.set(true);
    try {
      const reply = await this.reasoningRequests.post<AiReply>('/api/v1/ai/chat', {
        message,
        language: this.language,
        ruleEditor: { name: snapshot.name, enabled: snapshot.enabled, graph: snapshot.graph, history: this.ruleHistory.slice(-12) },
      }, () => generation === this.generation && editorGeneration === this.editorGeneration && this.ruleEditor === editor
        && JSON.stringify(editor.snapshot()) === JSON.stringify(snapshot));
      if (generation !== this.generation || editorGeneration !== this.editorGeneration || this.ruleEditor !== editor) return;
      if (reply.language) this.language = reply.language;
      if (JSON.stringify(editor.snapshot()) !== JSON.stringify(snapshot)) {
        this.ruleHistory = [];
        this.lines.update((lines) => [...lines, { from: 'note', text: this.t.instant('ai.ruleEditorChanged') }]);
        return;
      }
      this.lines.update((lines) => [...lines, { from: 'ai', text: reply.reply }]);
      this.ruleHistory.push({ role: 'user', text: message }, { role: 'assistant', text: reply.reply });
      this.ruleHistory = this.ruleHistory.slice(-12);
      if (reply.ruleDraft?.graph && reply.ruleDraft.name) editor.apply(reply.ruleDraft);
    } catch (e) {
      if (generation === this.generation && editorGeneration === this.editorGeneration && this.ruleEditor === editor) {
        this.lines.update((lines) => [...lines, { from: 'note', text: this.failure(e) }]);
      }
    } finally {
      if (generation === this.generation) this.sending.set(false);
    }
  }

  async confirm(): Promise<void> {
    const confirmation = this.pending()?.confirmation;
    if (!confirmation || !this.canDecide()) return;
    await this.request({ confirmation });
  }

  async deny(): Promise<void> {
    const confirmation = this.pending()?.confirmation;
    if (!confirmation || !this.canDecide()) return;
    const generation = this.generation;
    this.sending.set(true);
    try {
      await firstValueFrom(this.http.post<AiReply>('/api/v1/ai/chat', { denyConfirmation: confirmation }));
      if (generation !== this.generation) return;
      this.pending.set(null);
      this.ruleProposal.set(null);
      const text = this.t.instant('ai.denied');
      this.lines.update((lines) => [...lines, { from: 'note', text }]);
      this.remember('assistant', text);
    } catch (e) {
      if (generation !== this.generation) return;
      if (e instanceof HttpErrorResponse && e.status === 422) {
        this.pending.set(null);
        this.ruleProposal.set(null);
      }
      this.lines.update((lines) => [...lines, { from: 'note', text: this.failure(e) }]);
    } finally {
      if (generation === this.generation) this.sending.set(false);
    }
  }

  async saveRule(): Promise<void> {
    const saveConfirmation = this.ruleProposal()?.saveConfirmation;
    if (!saveConfirmation || !this.canSaveRule()) return;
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

  private remember(role: 'user' | 'assistant', text: string): void {
    if (!text.trim()) return;
    this.history.push({ role, text: text.slice(0, 500) });
    this.history = this.history.slice(-8);
  }

  private async request(body: { message: string; history: { role: 'user' | 'assistant'; text: string }[] } | { confirmation: string } | { saveConfirmation: string }): Promise<void> {
    const generation = this.generation;
    const decision = 'confirmation' in body || 'saveConfirmation' in body;
    const model = 'message' in body ? this.models.chat() : undefined;
    this.sending.set(true);
    if (!decision) {
      this.pending.set(null);
      this.ruleProposal.set(null);
    }
    try {
      const reply = await this.reasoningRequests.post<AiReply>('/api/v1/ai/chat', {
        ...body, language: this.language, ...(model ? { model: model.id } : {}), ...(this.models.hasConsent(model) ? { externalConsent: true } : {}),
      }, () => generation === this.generation, { externalApproved: () => this.models.setConsent(model, true),
        ...(model?.externalAgent ? { externalWarning: { key: `agent.${model.externalAgent}.chatWarning` } } : {}) });
      if (generation !== this.generation) return;
      if (reply.language) this.language = reply.language;
      if ('message' in body) this.remember('user', body.message);
      this.remember('assistant', reply.reply);
      this.lines.update((lines) => [...lines, { from: 'ai', text: reply.reply }]);
      this.pending.set(reply.confirmation ? reply : null);
      this.ruleProposal.set(reply.ruleDraft ? reply : null);
      if (reply.job) {
        this.jobError.set('');
        this.job.set(reply.job);
      }
    } catch (e) {
      if (generation !== this.generation) return;
      if (decision && e instanceof HttpErrorResponse && e.status === 422) {
        this.pending.set(null);
        this.ruleProposal.set(null);
      }
      this.lines.update((lines) => [...lines, { from: 'note', text: this.failure(e) }]);
    } finally {
      if (generation === this.generation) this.sending.set(false);
    }
  }

  private failure(e: unknown): string {
    return e instanceof HttpErrorResponse && typeof e.error?.error === 'string' ? e.error.error : this.t.instant(errorKey(e));
  }
}
