import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { LanguageService } from '../service/language.service';
import { ThemeService } from '../service/theme.service';

@Component({
  selector: 'app-settings-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule, MatIconModule, TranslateModule],
  template: `
    <h2 mat-dialog-title>{{ 'appSettings.title' | translate }}</h2>
    <mat-dialog-content>
      <label class="row">
        <span>{{ 'appSettings.language' | translate }}</span>
        <select #language [value]="translate.currentLang" (change)="lang.use(language.value)" data-testid="settings-language">
          @for (l of lang.languages(); track l.code) { <option [value]="l.code">{{ l.name }}</option> }
        </select>
      </label>
      <div class="row">
        <span>{{ 'appSettings.theme' | translate }}</span>
        <button mat-stroked-button (click)="theme.cycle()" data-testid="theme-toggle">
          <mat-icon>{{ theme.mode() === 'dark' ? 'dark_mode' : theme.mode() === 'light' ? 'light_mode' : 'brightness_auto' }}</mat-icon>
          {{ 'theme.' + theme.mode() | translate }}
        </button>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end"><button mat-button mat-dialog-close>{{ 'common.close' | translate }}</button></mat-dialog-actions>
  `,
  styles: `
    .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
    select { padding: 0.6rem; border-radius: 8px; background: var(--mat-sys-surface-container); color: var(--mat-sys-on-surface); border: 1px solid var(--mat-sys-outline); }
  `,
})
export class AppSettingsDialogComponent {
  protected readonly lang = inject(LanguageService);
  protected readonly theme = inject(ThemeService);
  protected readonly translate = inject(TranslateService);
}
