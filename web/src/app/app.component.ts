import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from './service/auth.service';
import { TranslateService } from '@ngx-translate/core';


import { MainSidenavService } from './service/main-sidenav.service';
import { LanguageService } from './service/language.service';
import { NetworkStateService } from './core/network-state.service';
import { AppUpdateService } from './core/app-update.service';
import { SystemUpdateService } from './core/system-update.service';
import { AppSettingsDialogComponent } from './ui/app-settings-dialog.component';
import { MatDialog } from '@angular/material/dialog';
import { AiChatService } from './core/ai-chat.service';
import { ThemeService } from './service/theme.service';
import { Router } from '@angular/router';
import { House3dService } from './features/zones/house3d.service';

@Component({
    selector: 'app-root',
    templateUrl: './app.component.html',
    styleUrls: ['./app.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AppComponent {
  title = 'iaut-main-frontend';

  constructor(
    public auth: AuthService,
    public translate: TranslateService,
    public lang: LanguageService,
    theme: ThemeService,
    public chat: AiChatService,
    public net: NetworkStateService,
    private mainSidenav: MainSidenavService,
    public updates: AppUpdateService,
    public house: House3dService,
    private router: Router,
    public systemUpdates: SystemUpdateService,
    private dialog: MatDialog
  ) {
    lang.init();
    updates.init();
  }

  public toggleSideNav() {
    this.mainSidenav.toggle();
  }

  public openHouse(): void {
    this.house.setMode('3d');
    this.house.sceneOpen.set(true);
    void this.router.navigate(['/zones']);
  }

  public openSettings(): void {
    this.dialog.open(AppSettingsDialogComponent, { width: '420px', maxWidth: '95vw' });
  }

  OnInit(): void { }
}
