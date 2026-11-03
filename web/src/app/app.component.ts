import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from './service/auth.service';
import { TranslateService } from '@ngx-translate/core';
import { Subscription } from 'rxjs';

import { environment } from '../environments/environment';

import { MainSidenavService } from './service/main-sidenav.service';

@Component({
    selector: 'app-root',
    templateUrl: './app.component.html',
    styleUrls: ['./app.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AppComponent {
  title = 'iaut-main-frontend';
  currentLang = {};
  langOptions = environment.languages;

  constructor(
    public auth: AuthService,
    public translate: TranslateService,

    private mainSidenav: MainSidenavService
  ) {
    translate.addLangs(['en', 'pt']);
    translate.setDefaultLang('en');

    const browserLang = translate.getBrowserLang();

    //todo Verify user database setting
    translate.use(browserLang.match(/en|pt/) ? browserLang : 'en');
  }

  useLanguage(language) {
    console.log(language);
    this.translate.use(language);
  }

  public toggleSideNav() {
    this.mainSidenav.toggle();
  }

  OnInit(): void { }
}
