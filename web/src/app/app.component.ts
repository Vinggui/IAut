import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from './service/auth.service';
import { TranslateService } from '@ngx-translate/core';


import { MainSidenavService } from './service/main-sidenav.service';
import { ThemeService } from './service/theme.service';
import { LanguageService } from './service/language.service';
import { NetworkStateService } from './core/network-state.service';
import { AppUpdateService } from './core/app-update.service';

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
    public theme: ThemeService,
    public lang: LanguageService,
    public net: NetworkStateService,
    private mainSidenav: MainSidenavService,
    updates: AppUpdateService
  ) {
    lang.init();
    updates.init();
  }

  public toggleSideNav() {
    this.mainSidenav.toggle();
  }

  OnInit(): void { }
}
