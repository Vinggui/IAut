import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { TranslateModule } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../service/auth.service';
import { apiBase } from '../../core/systems';

interface GpuSample { ts: number; gpuId: string; name: string; usedMiB: number; totalMiB: number; }
interface GpuRequest {
  id: string; source: string; model: string; trigger?: string; started: number; ended: number;
  status: string; samplingError: string; sampleCount: number; samples?: GpuSample[];
}
interface GpuHistory { configured: boolean; requests: GpuRequest[]; nextBefore: string; }

@Component({
  selector: 'app-gpu-history',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, DecimalPipe, MatButtonModule, MatCardModule, MatIconModule, TranslateModule],
  templateUrl: './gpu-history.component.html',
  styleUrl: './gpu-history.component.scss',
})
export class GpuHistoryComponent {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private generation = 0;
  private detailGeneration = 0;
  protected readonly history = signal<GpuHistory | null>(null);
  protected readonly selected = signal<GpuRequest | null>(null);
  protected readonly loading = signal(false);
  protected readonly loadingDetail = signal(false);
  protected readonly error = signal(false);
  protected readonly detailError = signal(false);
  protected readonly older = signal(false);
  /** Drawn in real pixels, so the chart keeps its height and its text size at any width. */
  protected readonly HEIGHT = 150;
  protected readonly LEFT = 32;
  protected readonly RIGHT = 8;
  protected readonly TOP = 22;
  protected readonly BOTTOM = 22;
  private readonly chart = viewChild<ElementRef<HTMLElement>>('chart');
  protected readonly width = signal(480);
  protected readonly plotWidth = computed(() => Math.max(1, this.width() - this.LEFT - this.RIGHT));
  /** The sampled moment under the pointer, with one sample per series. */
  protected readonly hover = signal<{ ts: number; values: GpuSample[] } | null>(null);
  protected readonly series = computed(() => {
    const groups = new Map<string, { id: string; name: string; peak: number; total: number; points: GpuSample[] }>();
    for (const sample of this.selected()?.samples ?? []) {
      const group = groups.get(sample.gpuId) ?? { id: sample.gpuId, name: sample.name, peak: 0, total: 0, points: [] };
      group.points.push(sample);
      group.peak = Math.max(group.peak, sample.usedMiB);
      group.total = Math.max(group.total, sample.totalMiB);
      groups.set(sample.gpuId, group);
    }
    return [...groups.values()];
  });
  protected readonly ceiling = computed(() => Math.max(1024, ...this.series().map((s) => s.total)));
  protected readonly duration = computed(() => {
    const r = this.selected();
    return r ? Math.max(1000, r.ended - r.started, ...(r.samples ?? []).map((s) => s.ts - r.started)) : 1000;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.generation++; this.detailGeneration++; });
    effect((onCleanup) => {
      const element = this.chart()?.nativeElement;
      if (!element) return;
      const observer = new ResizeObserver(() => this.width.set(Math.max(200, element.clientWidth)));
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
    effect(() => {
      apiBase();
      const admin = this.auth.isAdmin();
      this.auth.user()?.id;
      untracked(() => {
        this.generation++;
        this.detailGeneration++;
        this.history.set(null);
        this.selected.set(null);
        this.loadingDetail.set(false);
        this.error.set(false);
        this.detailError.set(false);
        if (admin) void this.load();
      });
    });
  }

  protected async load(before = ''): Promise<void> {
    const generation = this.generation;
    this.loading.set(true);
    this.error.set(false);
    try {
      const history = await firstValueFrom(this.http.get<GpuHistory>('/api/v1/ai/gpu-history', { params: before ? { before } : {} }));
      if (generation !== this.generation) return;
      this.history.set(history);
      this.older.set(!!before);
      const current = this.selected()?.id;
      const record = history.requests.find((r) => r.id === current) ?? history.requests[0];
      if (record) void this.select(record);
      else { this.detailGeneration++; this.selected.set(null); this.loadingDetail.set(false); }
    } catch {
      if (generation === this.generation) this.error.set(true);
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  protected async select(record: GpuRequest): Promise<void> {
    const generation = this.generation, detail = ++this.detailGeneration;
    this.selected.set(record);
    this.hover.set(null);
    this.loadingDetail.set(true);
    this.detailError.set(false);
    try {
      const response = await firstValueFrom(this.http.get<GpuRequest>(`/api/v1/ai/gpu-history/${encodeURIComponent(record.id)}`));
      if (generation === this.generation && detail === this.detailGeneration) this.selected.set(response);
    } catch {
      if (generation === this.generation && detail === this.detailGeneration) this.detailError.set(true);
    } finally {
      if (generation === this.generation && detail === this.detailGeneration) this.loadingDetail.set(false);
    }
  }

  /** Selects the sample nearest to the pointer in every series. */
  protected point(event: PointerEvent): void {
    const element = this.chart()?.nativeElement;
    const started = this.selected()?.started;
    if (!element || started === undefined) return;
    const fraction = (event.clientX - element.getBoundingClientRect().left - this.LEFT) / this.plotWidth();
    const ts = started + fraction * this.duration();
    const values = this.series().map((s) => s.points.reduce((best, p) => Math.abs(p.ts - ts) < Math.abs(best.ts - ts) ? p : best));
    if (values.length) this.hover.set({ ts: values[0].ts, values });
  }

  protected x(ts: number): number { return this.LEFT + Math.max(0, ts - (this.selected()?.started ?? ts)) / this.duration() * this.plotWidth(); }
  protected y(used: number): number { return this.HEIGHT - this.BOTTOM - used / this.ceiling() * (this.HEIGHT - this.TOP - this.BOTTOM); }
  protected line(samples: GpuSample[]): string { return samples.map((s) => `${this.x(s.ts)},${this.y(s.usedMiB)}`).join(' '); }
  protected triggerKey(trigger?: string): string {
    return 'gpuHistory.trigger_' + (['web_chat', 'telegram_text', 'telegram_voice', 'automation', 'house_proposal', 'rule_editor', 'connection_test'].includes(trigger ?? '') ? trigger : 'unknown');
  }
}
