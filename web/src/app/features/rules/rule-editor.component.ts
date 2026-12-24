import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, OnInit, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

import { errorKey } from '../../core/api.interceptor';
import { AiChatService, RuleEditorSession } from '../../core/ai-chat.service';
import { AiConfig, BlockType, Device, Rule, RuleDraft, RuleEdge, RuleGraph, RuleNode, RuleStep } from '../../core/models';
import { SkeletonComponent } from '../../ui/skeleton.component';

export const NODE_W = 200;
export const NODE_H = 76;

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const BLOCKS: { type: BlockType; icon: string }[] = [
  { type: 'trigger.state', icon: 'sensors' },
  { type: 'trigger.time', icon: 'schedule' },
  { type: 'condition.state', icon: 'help' },
  { type: 'condition.ifelse', icon: 'call_split' },
  { type: 'action.command', icon: 'bolt' },
  { type: 'action.delay', icon: 'hourglass_top' },
  { type: 'action.ai', icon: 'smart_toy' },
];

const DEFAULTS: Record<BlockType, Record<string, string>> = {
  'trigger.state': { device: '', io: '', op: 'any', value: '' },
  'trigger.time': { time: '07:00', days: '' },
  'condition.state': { device: '', io: '', op: 'eq', value: '' },
  'condition.ifelse': { device: '', io: '', op: 'eq', value: '' },
  'action.command': { device: '', io: '', value: '' },
  'action.delay': { seconds: '5', amount: '5', unit: 'seconds' },
  'action.ai': { prompt: '' },
};

@Component({
  selector: 'app-rule-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatIconModule, MatProgressSpinnerModule, MatSlideToggleModule, TranslateModule, SkeletonComponent],
  templateUrl: './rule-editor.component.html',
  styleUrl: './rule-editor.component.scss',
})
export class RuleEditorComponent implements OnInit {
  /** Route parameter: a rule id or "new". */
  readonly id = input.required<string>();

  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  protected readonly chat = inject(AiChatService);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);

  protected readonly NODE_W = NODE_W;
  protected readonly NODE_H = NODE_H;
  // AI authoring blocks are offered only when a local model and model ID are configured.
  protected readonly aiReady = signal(false);
  protected readonly blockGroups = computed(() => (['trigger', 'condition', 'action'] as const).map((category) => ({
    category,
    blocks: BLOCKS.filter((b) => b.type.startsWith(category + '.') && (b.type !== 'action.ai' || this.aiReady())),
  })));
  protected readonly days = DAYS;
  protected readonly branches = ['true', 'false'] as const;

  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly saving = signal(false);
  protected readonly testing = signal(false);
  protected readonly dirty = signal(false);
  private readonly locationRequests = new Map<string, { timer: number }>();
  protected readonly locatingNodes = signal<Set<string>>(new Set());
  private readonly locationErrors = signal<Record<string, string>>({});
  protected readonly locating = computed(() => this.locatingNodes().has(this.selected() ?? ''));
  protected readonly locationError = computed(() => this.locationErrors()[this.selected() ?? ''] ?? '');

  protected readonly name = signal('');
  protected readonly enabled = signal(false);
  protected readonly nodes = signal<RuleNode[]>([]);
  protected readonly edges = signal<RuleEdge[]>([]);
  protected readonly devices = signal<Device[]>([]);

  protected readonly selected = signal<string | null>(null);
  protected readonly selectedEdge = signal<number | null>(null);
  /** Output being linked from: the block id plus the branch for if/else blocks. */
  protected readonly connecting = signal<{ id: string; branch?: 'true' | 'false' } | null>(null);
  protected readonly steps = signal<RuleStep[] | null>(null);
  protected readonly stepStatus = computed(() => {
    const m = new Map<string, string>();
    for (const s of this.steps() ?? []) {
      if (!m.has(s.node) || s.status === 'error') {
        m.set(s.node, s.status);
      }
    }
    return m;
  });

  protected readonly node = computed(() => this.nodes().find((n) => n.id === this.selected()) ?? null);
  protected readonly canvasSize = computed(() => ({
    w: Math.max(640, ...this.nodes().map((n) => n.x + NODE_W + 80)),
    h: Math.max(420, ...this.nodes().map((n) => n.y + NODE_H + 80)),
  }));

  protected readonly linkDrag = signal<{ from: string; branch?: 'true' | 'false'; x: number; y: number; sx: number; sy: number; moved: boolean } | null>(null);
  private readonly canvasEl = viewChild<ElementRef<HTMLElement>>('canvas');
  private suppressClick = false;
  private drag: { id: string; px: number; py: number; nx: number; ny: number; moved: boolean } | null = null;
  private readonly editorSession: RuleEditorSession = {
    snapshot: () => ({ id: this.id(), name: this.name(), enabled: this.enabled(), graph: this.graph() }),
    apply: (draft) => this.applyAssistantDraft(draft),
  };

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      for (const id of this.locationRequests.keys()) this.cancelLocationRequest(id);
      this.chat.closeRuleEditor(this.editorSession);
    });
    effect((onCleanup) => {
      this.id();
      onCleanup(() => this.chat.closeRuleEditor(this.editorSession));
    });
  }

  ngOnInit(): void {
    void this.init();
  }

  protected async init(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      const devs = firstValueFrom(this.http.get<Device[]>('/api/v1/devices'));
      // Not essential: without it the AI block is simply not offered.
      const ai = firstValueFrom(this.http.get<AiConfig>('/api/v1/ai/config')).then((c) => c.localConfigured && (!!c.reasoning || !!c.local.model), () => false);
      if (this.id() !== 'new') {
        const rules = await firstValueFrom(this.http.get<Rule[]>('/api/v1/rules'));
        const r = rules.find((x) => x.id === this.id());
        if (!r) {
          throw new HttpErrorResponse({ status: 404 });
        }
        this.name.set(r.name);
        this.enabled.set(r.enabled);
        this.nodes.set(r.graph.nodes);
        this.edges.set(r.graph.edges ?? []);
      }
      this.devices.set(await devs);
      this.aiReady.set(await ai);
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected label(type: string): string {
    return 'rules.block_' + type.replace('.', '_');
  }

  protected icon(type: string): string {
    return BLOCKS.find((b) => b.type === type)?.icon ?? 'extension';
  }

  protected isTrigger(n: RuleNode): boolean {
    return n.type.startsWith('trigger.');
  }

  protected deviceName(key: string): string {
    return this.devices().find((d) => d.key === key)?.name ?? key;
  }

  protected summary(n: RuleNode): string {
    const d = n.data;
    switch (n.type) {
      case 'trigger.state':
      case 'condition.state':
      case 'condition.ifelse': {
        const sym: Record<string, string> = { any: '', eq: '=', ne: '≠', gt: '>', lt: '<' };
        if (!d['device']) {
          return '…';
        }
        return `${this.deviceName(d['device'])} · ${d['io']} ${sym[d['op']] ?? ''} ${d['value'] ?? ''}`.trim();
      }
      case 'trigger.time':
        return `${d['time'] === 'sunrise' || d['time'] === 'sunset' ? this.t.instant('rules.' + d['time']) : d['time']} ${d['days'] || this.t.instant('rules.daily')}`;
      case 'action.command':
        return d['device'] ? `${this.deviceName(d['device'])} · ${d['io']} → ${d['value']}` : '…';
      case 'action.ai':
        return d['prompt'] || '…';
      case 'action.delay':
        return `${d['amount'] ?? d['seconds']} ${this.t.instant('rules.unit.' + (d['unit'] ?? 'seconds'))}`;
    }
  }

  protected ios(deviceKey: string) {
    return this.devices().find((d) => d.key === deviceKey)?.ios ?? [];
  }

  protected ioType(n: RuleNode): string {
    return this.ios(n.data['device']).find((i) => i.id === n.data['io'])?.type ?? '';
  }

  protected writableIos(deviceKey: string) {
    return this.ios(deviceKey).filter((i) => i.writable);
  }

  protected addBlock(type: BlockType): void {
    const list = this.nodes();
    let n = 1;
    while (list.some((x) => x.id === 'n' + n)) {
      n++;
    }
    const node: RuleNode = {
      id: 'n' + n,
      type,
      x: 30 + (list.length % 3) * (NODE_W + 40),
      y: 30 + Math.floor(list.length / 3) * (NODE_H + 40),
      data: { ...DEFAULTS[type] },
    };
    this.nodes.set([...list, node]);
    this.select(node.id);
    this.touch();
  }

  protected select(id: string | null): void {
    this.selected.set(id);
    this.selectedEdge.set(null);
  }

  protected removeNode(id: string): void {
    this.cancelLocationRequest(id);
    this.setLocationError(id, '');
    this.nodes.update((l) => l.filter((n) => n.id !== id));
    this.edges.update((l) => l.filter((e) => e.from !== id && e.to !== id));
    this.selected.set(null);
    this.touch();
  }

  protected readonly units = ['seconds', 'minutes', 'hours', 'days'];
  private readonly unitSecs: Record<string, number> = { seconds: 1, minutes: 60, hours: 3600, days: 86400 };

  // The kernel only knows seconds; amount and unit are kept so the editor shows what the user chose.
  protected setDelay(key: 'amount' | 'unit', value: string): void {
    const id = this.selected();
    this.nodes.update((l) =>
      l.map((n) => {
        if (n.id !== id) {
          return n;
        }
        const data = { ...n.data, [key]: value };
        const secs = Math.round(Number(data['amount'] || 0) * (this.unitSecs[data['unit'] || 'seconds'] ?? 1));
        data['seconds'] = String(secs);
        return { ...n, data };
      }),
    );
    this.dirty.set(true);
  }

  protected setData(key: string, value: string): void {
    const id = this.selected();
    if (id && (key === 'latitude' || key === 'longitude')) this.setLocationError(id, '');
    this.nodes.update((l) =>
      l.map((n) => {
        if (n.id !== id) {
          return n;
        }
        const data = { ...n.data, [key]: value };
        // Changing the device invalidates the chosen io.
        if (key === 'device') {
          data['io'] = '';
        }
        return { ...n, data };
      }),
    );
    this.touch();
  }

  protected setTimeKind(kind: string): void {
    const node = this.node();
    if (!node) return;
    this.setLocationError(node.id, '');
    if (kind === 'fixed') this.cancelLocationRequest(node.id);
    this.setData('time', kind === 'fixed' ? '07:00' : kind);
    if (kind !== 'fixed' && !node.data['timezone']) {
      this.setData('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone || '');
    }
    if (kind !== 'fixed' && !node.data['latitude'] && !node.data['longitude']) {
      this.detectLocation();
    }
  }

  protected detectLocation(): void {
    const node = this.node();
    if (!node || this.locationRequests.has(node.id)) return;
    this.setLocationError(node.id, '');
    if (!navigator.geolocation) {
      this.setLocationError(node.id, this.t.instant('rules.locationUnavailable'));
      return;
    }
    const id = node.id;
    const latitude = node.data['latitude'];
    const longitude = node.data['longitude'];
    const request = { timer: 0 };
    const fail = () => {
      if (this.locationRequests.get(id) !== request) return;
      this.cancelLocationRequest(id);
      const current = this.nodes().find((n) => n.id === id);
      if (current && current.data['latitude'] === latitude && current.data['longitude'] === longitude) {
        this.setLocationError(id, this.t.instant('rules.locationUnavailable'));
      }
    };
    request.timer = window.setTimeout(fail, 15000);
    this.locationRequests.set(id, request);
    this.locatingNodes.update((nodes) => new Set(nodes).add(id));
    navigator.geolocation.getCurrentPosition((position) => {
      if (this.locationRequests.get(id) !== request) return;
      this.cancelLocationRequest(id);
      const current = this.nodes().find((n) => n.id === id);
      if (!current || current.data['latitude'] !== latitude || current.data['longitude'] !== longitude ||
        (current.data['time'] !== 'sunrise' && current.data['time'] !== 'sunset')) return;
      this.nodes.update((nodes) => nodes.map((n) => n.id === id ? {
        ...n, data: { ...n.data, latitude: position.coords.latitude.toFixed(4), longitude: position.coords.longitude.toFixed(4) },
      } : n));
      this.touch();
    }, fail, { timeout: 10000, maximumAge: 600000 });
  }

  private cancelLocationRequest(id: string): void {
    const request = this.locationRequests.get(id);
    if (request) window.clearTimeout(request.timer);
    this.locationRequests.delete(id);
    this.locatingNodes.update((nodes) => {
      const next = new Set(nodes);
      next.delete(id);
      return next;
    });
  }

  private setLocationError(id: string, error: string): void {
    this.locationErrors.update((errors) => {
      const next = { ...errors };
      if (error) next[id] = error;
      else delete next[id];
      return next;
    });
  }

  protected toggleDay(day: string): void {
    const n = this.node();
    if (!n) {
      return;
    }
    const cur = new Set((n.data['days'] ?? '').split(',').filter(Boolean));
    cur.has(day) ? cur.delete(day) : cur.add(day);
    this.setData('days', DAYS.filter((d) => cur.has(d)).join(','));
  }

  protected hasDay(n: RuleNode, day: string): boolean {
    return (n.data['days'] ?? '').split(',').includes(day);
  }

  // Dragging uses pointer events so mouse, touch and pen behave the same.
  /** A block moves when pressed anywhere on it; its link dots and any controls keep their own behaviour. */
  protected dragStart(ev: PointerEvent, n: RuleNode): void {
    if (ev.button !== 0 || (ev.target as HTMLElement).closest('button, input, select, textarea, a, .port')) {
      return;
    }
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    this.drag = { id: n.id, px: ev.clientX, py: ev.clientY, nx: n.x, ny: n.y, moved: false };
    this.select(n.id);
  }

  protected dragMove(ev: PointerEvent): void {
    const d = this.drag;
    if (!d) {
      return;
    }
    // A tap with a slightly shaky finger only selects the block.
    if (!d.moved && Math.hypot(ev.clientX - d.px, ev.clientY - d.py) < 4) {
      return;
    }
    d.moved = true;
    const x = Math.max(0, Math.round(d.nx + ev.clientX - d.px));
    const y = Math.max(0, Math.round(d.ny + ev.clientY - d.py));
    this.nodes.update((l) => l.map((n) => (n.id === d.id ? { ...n, x, y } : n)));
    this.dirty.set(true);
  }

  protected dragEnd(): void {
    this.drag = null;
  }

  // Connecting: tap an output port, then the input port of another block.
  protected outPort(n: RuleNode, branch?: 'true' | 'false'): void {
    const c = this.connecting();
    this.connecting.set(c?.id === n.id && c.branch === branch ? null : { id: n.id, branch });
  }

  protected isArmed(n: RuleNode, branch?: 'true' | 'false'): boolean {
    const c = this.connecting();
    return c?.id === n.id && c.branch === branch;
  }

  protected inPort(n: RuleNode): void {
    const from = this.connecting();
    this.connecting.set(null);
    this.connect(from, n);
  }

  /** Drag a link: press an output dot, move, release over an input dot. A plain click still works as before. */
  protected linkStart(ev: PointerEvent, n: RuleNode, branch?: 'true' | 'false'): void {
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    this.linkDrag.set({ from: n.id, branch, x: ev.clientX, y: ev.clientY, sx: ev.clientX, sy: ev.clientY, moved: false });
    this.select(n.id);
  }

  protected linkMove(ev: PointerEvent): void {
    const d = this.linkDrag();
    if (d) {
      const moved = d.moved || Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) > 5;
      this.linkDrag.set({ ...d, x: ev.clientX, y: ev.clientY, moved });
    }
  }

  protected linkEnd(ev: PointerEvent): void {
    const d = this.linkDrag();
    this.linkDrag.set(null);
    if (!d?.moved) {
      return;
    }
    this.suppressClick = true;
    setTimeout(() => (this.suppressClick = false));
    const id = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-in]')?.getAttribute('data-in');
    const to = this.nodes().find((n) => n.id === id);
    if (to) {
      this.connect({ id: d.from, branch: d.branch }, to);
    }
  }

  protected linkPreview = computed(() => {
    const d = this.linkDrag();
    const a = d && this.nodes().find((n) => n.id === d.from);
    const box = this.canvasEl()?.nativeElement.getBoundingClientRect();
    if (!d || !a || !box || !d.moved) {
      return '';
    }
    const ax = a.x + this.outX(d.branch), ay = a.y + NODE_H, bx = d.x - box.left, by = d.y - box.top;
    const k = Math.max(50, Math.abs(by - ay) / 2);
    return `M ${ax} ${ay} C ${ax} ${ay + k}, ${bx} ${by - k}, ${bx} ${by}`;
  });

  protected outClick(n: RuleNode, branch?: 'true' | 'false'): void {
    if (!this.suppressClick) {
      this.outPort(n, branch);
    }
  }

  /** Horizontal position of an output dot along the bottom edge of its block. */
  protected outX(branch?: 'true' | 'false'): number {
    return branch === 'true' ? NODE_W * 0.28 : branch === 'false' ? NODE_W * 0.72 : NODE_W / 2;
  }

  private connect(src: { id: string; branch?: 'true' | 'false' } | null, n: RuleNode): void {
    const from = src?.id;
    if (!src || !from || from === n.id || this.edges().some((e) => e.from === from && e.to === n.id && e.branch === src.branch)) {
      return;
    }
    // Refuse links that would close a loop; the kernel rejects them too.
    if (this.reaches(n.id, from)) {
      this.snack.open(this.t.instant('rules.loop'), this.t.instant('common.close'), { duration: 3000 });
      return;
    }
    this.edges.update((l) => [...l, src.branch ? { from, to: n.id, branch: src.branch } : { from, to: n.id }]);
    this.touch();
  }

  private reaches(start: string, target: string): boolean {
    const seen = new Set<string>();
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === target) {
        return true;
      }
      if (!seen.has(cur)) {
        seen.add(cur);
        this.edges().filter((e) => e.from === cur).forEach((e) => stack.push(e.to));
      }
    }
    return false;
  }

  protected edgePath(i: number): string {
    const e = this.edges()[i];
    const a = this.nodes().find((n) => n.id === e.from);
    const b = this.nodes().find((n) => n.id === e.to);
    if (!a || !b) {
      return '';
    }
    const ax = a.x + this.outX(e.branch), ay = a.y + NODE_H, bx = b.x + NODE_W / 2, by = b.y;
    const k = Math.max(50, Math.abs(by - ay) / 2);
    return `M ${ax} ${ay} C ${ax} ${ay + k}, ${bx} ${by - k}, ${bx} ${by}`;
  }

  protected removeEdge(): void {
    const i = this.selectedEdge();
    if (i !== null) {
      this.edges.update((l) => l.filter((_, idx) => idx !== i));
      this.selectedEdge.set(null);
      this.touch();
    }
  }

  protected rename(v: string): void {
    this.name.set(v);
    this.touch();
  }

  protected setEnabled(v: boolean): void {
    this.enabled.set(v);
    this.touch();
  }

  private touch(): void {
    this.dirty.set(true);
    this.steps.set(null);
  }

  private graph(): RuleGraph {
    return { nodes: this.nodes(), edges: this.edges() };
  }

  protected async test(): Promise<void> {
    this.testing.set(true);
    try {
      this.steps.set(await firstValueFrom(this.http.post<RuleStep[]>('/api/v1/rules/dry-run', { graph: this.graph() })));
    } catch (e) {
      this.steps.set(null);
      this.notify(this.apiMessage(e));
    } finally {
      this.testing.set(false);
    }
  }

  protected openAssistant(): void {
    this.chat.openRuleEditor(this.editorSession);
  }

  private applyAssistantDraft(draft: RuleDraft): void {
    if (!draft?.graph || !draft.name) return;
    for (const id of this.locationRequests.keys()) this.cancelLocationRequest(id);
    this.locationErrors.set({});
    this.name.set(draft.name);
    this.nodes.set(draft.graph.nodes);
    this.edges.set(draft.graph.edges);
    this.selected.set(null);
    this.selectedEdge.set(null);
    this.connecting.set(null);
    this.steps.set(draft.preview ?? null);
    this.dirty.set(true);
  }

  protected async save(): Promise<void> {
    if (!this.name().trim()) {
      this.notify(this.t.instant('rules.nameRequired'));
      return;
    }
    this.saving.set(true);
    const body = { name: this.name().trim(), enabled: this.enabled(), graph: this.graph() };
    try {
      if (this.id() === 'new') {
        const r = await firstValueFrom(this.http.post<Rule>('/api/v1/rules', body));
        this.dirty.set(false);
        await this.router.navigate(['/rules', r.id], { replaceUrl: true });
      } else {
        await firstValueFrom(this.http.put<Rule>(`/api/v1/rules/${this.id()}`, body));
        this.dirty.set(false);
      }
      this.snack.open(this.t.instant('rules.saved'), undefined, { duration: 2000 });
    } catch (e) {
      // The kernel explains what is wrong with the graph (missing trigger, loop, ...).
      this.notify(this.apiMessage(e));
    } finally {
      this.saving.set(false);
    }
  }

  private apiMessage(e: unknown): string {
    const msg = e instanceof HttpErrorResponse && [400, 409, 422, 502].includes(e.status) ? (e.error as { error?: string })?.error : undefined;
    return msg ?? this.t.instant(errorKey(e));
  }

  private notify(msg: string): void {
    this.snack.open(msg, this.t.instant('common.close'), { duration: 5000 });
  }
}
