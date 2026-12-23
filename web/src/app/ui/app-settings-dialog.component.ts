import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { LanguageService } from '../service/language.service';
import { ThemeService } from '../service/theme.service';
import { AuthService } from '../service/auth.service';
import { House3dService } from '../features/zones/house3d.service';

@Component({
  selector: 'app-settings-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule, MatIconModule, MatSlideToggleModule, TranslateModule],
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
      @if (auth.isAdmin()) {
        <div class="row">
          <span>{{ 'house3d.setting' | translate }}</span>
          <mat-slide-toggle [checked]="house.enabled()" [disabled]="house.loading() || setting() || !!house.error()"
            (change)="setHouseEnabled($event.checked)" [attr.aria-label]="'house3d.setting' | translate" data-testid="settings-house3d" />
        </div>
        @if (house.error()) { <p role="alert">{{ 'house3d.loadFailed' | translate }}</p> }
        @if (settingError()) { <p role="alert">{{ settingError() }}</p> }
      }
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
  protected readonly auth = inject(AuthService);
  protected readonly house = inject(House3dService);
  protected readonly setting = signal(false);
  protected readonly settingError = signal('');

  protected async setHouseEnabled(enabled: boolean): Promise<void> {
    this.setting.set(true);
    this.settingError.set('');
    try { await this.house.setEnabled(enabled); }
    catch (error) { this.settingError.set(this.house.failure(error)); }
    finally { this.setting.set(false); }
  }
}
