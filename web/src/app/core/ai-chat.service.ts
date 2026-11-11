import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { Subject, catchError, firstValueFrom, merge, of, switchMap, timer } from 'rxjs';
import { AuthService } from '../service/auth.service';
import { errorKey } from './api.interceptor';
import { apiBase } from './systems';

interface AiReply {
  reply: string;
  confirmation?: string;
  actions?: { device: string; io: string; value: string }[];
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
  readonly canSend = computed(() => this.available() && !this.sending());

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
          this.opened.set(false);
          this.pending.set(null);
        }
      });
      onCleanup(() => sub.unsubscribe());
    });
  }

  refresh(): void {
    this.pending.set(null);
    this.refreshStatus.next();
  }

  toggle(): void {
    if (this.available()) this.opened.update((open) => !open);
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

  private async request(body: { message: string } | { confirmation: string }): Promise<void> {
    const generation = this.generation;
    this.sending.set(true);
    this.pending.set(null);
    try {
      const reply = await firstValueFrom(this.http.post<AiReply>('/api/v1/ai/chat', body));
      if (generation !== this.generation) return;
      this.lines.update((lines) => [...lines, { from: 'ai', text: reply.reply }]);
      this.pending.set(reply.confirmation ? reply : null);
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
