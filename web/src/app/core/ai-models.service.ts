import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../service/auth.service';

export interface AiModel { id: string; label: string; external: boolean;
  /** Set when the provider can also run code on uploaded files. */
  agent?: 'openai' | 'anthropic';
  /** Set for the main account's External Agent, which chats and takes whole scans, but no single house steps. */
  externalAgent?: string;
}
interface AiCatalogue { models: AiModel[]; default: string; houseDefault: string; automatic: boolean; }

const empty: AiCatalogue = { models: [], default: '', houseDefault: '', automatic: false };

/** Models offered by the configured endpoint, and this browser's choice for each use. */
@Injectable({ providedIn: 'root' })
export class AiModelsService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly catalogue = signal<AiCatalogue>(empty);
  private readonly picked = signal<{ chat: string; house: string }>({ chat: '', house: '' });
  /** External models approved since the page loaded; never persisted. */
  private readonly approved = signal<string[]>([]);
  private generation = 0;
  readonly models = computed(() => this.catalogue().models);
  /** Models that can be a default for every account. */
  readonly shared = computed(() => this.models().filter((model) => !model.externalAgent));
  readonly automatic = computed(() => this.catalogue().automatic);
  readonly chat = computed(() => this.resolve(this.picked().chat, this.catalogue().default));
  readonly house = computed(() => this.resolve(this.picked().house, this.catalogue().houseDefault));

  /** What answers single house steps: the External Agent leaves those to the server's default. */
  readonly houseStep = computed(() => this.house()?.externalAgent ? this.shared().find((model) => model.id === this.catalogue().houseDefault) : this.house());

  async load(): Promise<void> {
    const generation = ++this.generation;
    const system = this.auth.activeSystem()?.id;
    this.picked.set({ chat: this.stored('chat'), house: this.stored('house') });
    try {
      const catalogue = await firstValueFrom(this.http.get<AiCatalogue>('/api/v1/ai/models'));
      if (generation === this.generation && system === this.auth.activeSystem()?.id) this.catalogue.set(catalogue);
    } catch {
      // Chat and house requests still work with the server's default model.
      if (generation === this.generation) this.catalogue.set(empty);
    }
  }

  clear(): void {
    this.generation++;
    this.catalogue.set(empty);
    this.approved.set([]);
  }

  pick(use: 'chat' | 'house', id: string): void {
    this.picked.update((picked) => ({ ...picked, [use]: id }));
    try { localStorage.setItem(this.key(use), id); } catch { /* preference is optional */ }
  }

  /** Tells apart local models, external models with an API key, and the External Agent. */
  placeKey(model: AiModel): string {
    return model.externalAgent ? 'agent.title' : model.external ? 'ai.modelExternal' : 'ai.modelLocal';
  }

  hasConsent(model: AiModel | undefined): boolean {
    return !!model && this.approved().includes(model.id);
  }

  setConsent(model: AiModel | undefined, approved: boolean): void {
    if (!model) return;
    this.approved.update((ids) => [...ids.filter((id) => id !== model.id), ...(approved ? [model.id] : [])]);
  }

  private resolve(id: string, fallback: string): AiModel | undefined {
    const models = this.models();
    return models.find((model) => model.id === id) ?? models.find((model) => model.id === fallback);
  }

  private key(use: string): string { return `iaut.ai.model.${use}.${this.auth.activeSystem()?.id ?? ''}`; }

  private stored(use: string): string {
    try { return localStorage.getItem(this.key(use)) ?? ''; } catch { return ''; }
  }
}
