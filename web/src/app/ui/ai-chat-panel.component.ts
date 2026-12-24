import { A11yModule } from '@angular/cdk/a11y';
import { JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule } from '@ngx-translate/core';
import { AiChatService } from '../core/ai-chat.service';

@Component({
  selector: 'app-ai-chat-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [A11yModule, JsonPipe, FormsModule, MatButtonModule, MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule, MatProgressSpinnerModule, TranslateModule],
  template: `
    @if (chat.opened()) {
      <section id="global-ai-chat" class="panel" role="dialog" aria-labelledby="ai-chat-title"
        [cdkTrapFocus]="!chat.ruleEditorActive()" [cdkTrapFocusAutoCapture]="true" (keydown.escape)="close($event)" data-testid="ai-chat-panel">
        <header>
          <h2 id="ai-chat-title">{{ 'ai.chatTitle' | translate }}</h2>
          <button mat-icon-button (click)="chat.opened.set(false)" [attr.aria-label]="'ai.closeChat' | translate" data-testid="ai-chat-close">
            <mat-icon>close</mat-icon>
          </button>
        </header>
        @if (chat.ruleEditorActive()) {
          <div class="rule-context" data-testid="ai-rule-context">
            <span>{{ 'ai.ruleEditorHint' | translate }}</span>
            <button mat-button type="button" (click)="chat.closeRuleEditor()">{{ 'ai.ruleEditorExit' | translate }}</button>
          </div>
        }
        <div class="log" #log role="log" aria-live="polite" data-testid="ai-log">
          @if (chat.lines().length === 0) { <p class="hint">{{ 'ai.chatEmpty' | translate }}</p> }
          @for (line of chat.lines(); track $index) {
            <div class="line" [class.me]="line.from === 'me'" [class.note]="line.from === 'note'">{{ line.text }}</div>
          }
          @if (chat.sending()) { <div class="line note" role="status" [attr.aria-label]="'common.loading' | translate"><mat-spinner diameter="20" /></div> }
          @if (chat.job(); as job) {
            <div class="line note" role="status" data-testid="ai-sequence-job">
              {{ ('ai.sequence_' + job.status) | translate: { completed: job.completed, total: job.total } }}
              @if (job.error) { <p>{{ job.error }}</p> }
              @if (job.status === 'running') {
                <button mat-button (click)="chat.cancelJob()" [disabled]="chat.cancelling()" data-testid="ai-sequence-cancel">{{ 'common.cancel' | translate }}</button>
              }
            </div>
          }
          @if (chat.jobError()) { <div class="line note" role="status">{{ chat.jobError() }}</div> }
        </div>
        @if (chat.ruleProposal(); as proposal) {
          @if (proposal.ruleDraft; as rule) {
            <div class="rule-preview" data-testid="ai-rule-preview">
              <strong>{{ 'ai.ruleDraft' | translate }}: {{ rule.name }}</strong>
              <p>{{ 'ai.rulePreviewHint' | translate }}</p>
              @for (node of rule.graph?.nodes; track node.id) {
                <div class="rule-node"><strong>{{ node.id }} · {{ node.type }}</strong><pre>{{ node.data | json }}</pre></div>
              }
              <strong>{{ 'ai.ruleLinks' | translate }}</strong>
              @for (edge of rule.graph?.edges; track $index) {
                <div>{{ edge.from }} → {{ edge.to }} @if (edge.branch) { ({{ edge.branch }}) }</div>
              }
              @if (rule.preview?.length) {
                <strong>{{ 'ai.ruleSimulation' | translate }}</strong>
                @for (step of rule.preview; track $index) { <div>{{ step.node }} · {{ step.status }} · {{ step.detail }}</div> }
              }
              @if (proposal.ruleBlocked) { <p role="status">{{ 'ai.ruleBlocked' | translate }} {{ proposal.ruleBlocked }}</p> }
              @if (proposal.saveConfirmation) {
                <button mat-button type="button" (click)="chat.saveRule()" [disabled]="!chat.canSaveRule()" data-testid="ai-rule-save">{{ 'ai.ruleSave' | translate }}</button>
              }
              @if (!proposal.confirmation) {
                <button mat-button (click)="chat.ruleProposal.set(null)">{{ 'common.close' | translate }}</button>
              }
            </div>
          }
        }
        @if (chat.pending(); as proposal) {
          <div class="pending" data-testid="ai-pending">
            <div class="pending-details">
              <p>{{ (proposal.ruleDraft ? 'ai.ruleConfirm' : proposal.sequence ? 'ai.sequenceConfirm' : 'ai.confirmHint') | translate }}</p>
              @for (action of proposal.actions; track $index) { <p>{{ action.device }} · {{ action.io }} = {{ action.value }}</p> }
              @if (proposal.sequence; as steps) {
                <ol data-testid="ai-sequence-preview">
                  @for (step of steps; track $index) {
                    @if (step.kind === 'wait') { <li>{{ 'ai.sequenceWait' | translate: { ms: step.ms } }}</li> }
                    @else { <li>{{ step.device }} · {{ step.io }} = {{ step.value }}</li> }
                  }
                </ol>
              }
            </div>
            <div class="pending-buttons">
              <button mat-flat-button type="button" (click)="chat.confirm()" [disabled]="!chat.canDecide()" data-testid="ai-confirm">{{ (proposal.ruleDraft ? 'ai.ruleActivate' : 'ai.confirm') | translate }}</button>
              <button mat-button type="button" (click)="chat.deny()" [disabled]="!chat.canDecide()" data-testid="ai-deny">{{ 'ai.deny' | translate }}</button>
            </div>
          </div>
        }
        @if (chat.pending()) { <p class="decision-hint" role="status">{{ 'ai.decideFirst' | translate }}</p> }
        @if (chat.reasoningEnabled() && !chat.ruleEditorActive()) {
          <div class="reasoning-control" [attr.data-tier]="chat.reasoning()">
            <mat-select [value]="chat.reasoning()" (selectionChange)="chat.reasoning.set($event.value)"
              [disabled]="chat.sending() || !!chat.pending()" [aria-label]="('reasoning.tier' | translate) + ': ' + ('reasoning.' + chat.reasoning() | translate)"
              [title]="'reasoning.' + chat.reasoning() | translate" data-testid="ai-reasoning">
              <mat-select-trigger>{{ 'reasoning.tier' | translate }}: {{ reasoningLabels[chat.reasoning()] }}</mat-select-trigger>
              @for (tier of ['auto', 'light', 'heavy']; track tier) {
                <mat-option [value]="tier">{{ 'reasoning.' + tier | translate }}</mat-option>
              }
            </mat-select>
          </div>
        }
        <form class="compose" (submit)="$event.preventDefault(); chat.send()">
          <mat-form-field subscriptSizing="dynamic" class="message">
            <mat-label>{{ 'ai.message' | translate }}</mat-label>
            <input matInput [ngModel]="chat.draft()" (ngModelChange)="chat.draft.set($event)" name="message" [attr.maxlength]="chat.ruleEditorActive() ? 2000 : 4000"
              autocomplete="off" cdkFocusInitial data-testid="ai-message" />
          </mat-form-field>
          <button mat-icon-button type="submit" [disabled]="!chat.canSend() || !chat.draft().trim()" [attr.aria-label]="'ai.send' | translate" data-testid="ai-send">
            <mat-icon>send</mat-icon>
          </button>
        </form>
      </section>
    }
  `,
  styles: `
    .panel { position: fixed; top: var(--app-toolbar-height, 64px); right: 0; bottom: 0; z-index: 20;
      width: min(100%, 28rem); box-sizing: border-box; display: flex; flex-direction: column;
      padding: 1rem; gap: 0.75rem; background: var(--mat-sys-surface); color: var(--mat-sys-on-surface);
      border-left: 1px solid var(--mat-sys-outline-variant); box-shadow: -6px 0 24px #0002; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
    h2 { margin: 0; font: var(--mat-sys-title-large); }
    .log { display: flex; flex: 1; min-height: 0; flex-direction: column; gap: 0.5rem; overflow-y: auto; }
    .line { max-width: 90%; padding: 0.5rem 0.75rem; border-radius: 12px; white-space: pre-wrap;
      background: var(--mat-sys-surface-container-high); overflow-wrap: anywhere; align-self: flex-start; }
    .line.me { align-self: flex-end; background: var(--mat-sys-primary-container); color: var(--mat-sys-on-primary-container); }
    .line.note, .hint { color: var(--mat-sys-on-surface-variant); }
    .pending { flex-shrink: 0; max-height: 35%; display: flex; flex-direction: column; padding: 0.75rem;
      border: 1px solid var(--mat-sys-outline); border-radius: 12px; overflow-wrap: anywhere; }
    .pending-details { min-height: 0; overflow-y: auto; }
    .pending-buttons { display: flex; flex-wrap: wrap; gap: 0.25rem; }
    .decision-hint { margin: 0; color: var(--mat-sys-on-surface-variant); }
    .rule-preview { flex-shrink: 0; max-height: 35%; overflow-y: auto; padding: 0.75rem;
      border: 1px solid var(--mat-sys-outline); border-radius: 12px; overflow-wrap: anywhere; }
    .rule-node { margin: 0.5rem 0; padding: 0.5rem; border-radius: 8px; background: var(--mat-sys-surface-container-high); }
    .rule-node pre { white-space: pre-wrap; margin: 0.25rem 0 0; }
    .rule-context { display: flex; align-items: center; gap: 0.5rem; color: var(--mat-sys-on-surface-variant); }
    .compose { display: flex; gap: 0.5rem; align-items: center; padding-bottom: env(safe-area-inset-bottom); }
    .reasoning-control { display: flex; align-items: center; align-self: flex-end; flex-shrink: 0;
      width: 7.5rem; height: 28px; box-sizing: border-box; padding: 0 0.4rem; font-size: 0.75rem;
      border: 1px solid var(--reasoning-color); border-radius: 8px; color: var(--reasoning-color);
      --mat-select-enabled-trigger-text-color: var(--reasoning-color);
      --mat-select-enabled-arrow-color: var(--reasoning-color); }
    .reasoning-control[data-tier='light'] { background: #dbeafe; --reasoning-color: #1e3a8a; }
    .reasoning-control[data-tier='auto'] { background: #dcfce7; --reasoning-color: #14532d; }
    .reasoning-control[data-tier='heavy'] { background: #f3e8ff; --reasoning-color: #581c87; }
    .reasoning-control mat-select { font-size: inherit; }
    .message { flex: 1; min-width: 0; }
    @media (max-width: 599px) { .panel { border-left: 0; } }
  `,
})
export class AiChatPanelComponent {
  protected readonly chat = inject(AiChatService);
  protected readonly reasoningLabels = { auto: 'A', heavy: 'H', light: 'L' };
  private readonly log = viewChild<ElementRef<HTMLElement>>('log');

  constructor() {
    effect(() => {
      this.chat.lines();
      this.chat.sending();
      const log = this.log()?.nativeElement;
      if (log) queueMicrotask(() => { log.scrollTop = log.scrollHeight; });
    });
  }

  protected close(event: Event): void {
    event.stopPropagation();
    this.chat.opened.set(false);
  }
}
