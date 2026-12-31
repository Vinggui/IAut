import { BrowserModule } from '@angular/platform-browser';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { NgModule, isDevMode } from '@angular/core';
import { TitleStrategy } from '@angular/router';

import { AppRoutingModule } from './app-routing.module';
import { AppComponent } from './app.component';


import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MAT_FORM_FIELD_DEFAULT_OPTIONS } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatMenuModule } from '@angular/material/menu';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatSnackBarModule, MatSnackBarConfig, MAT_SNACK_BAR_DEFAULT_OPTIONS } from '@angular/material/snack-bar';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatTooltipModule } from '@angular/material/tooltip';

import { environment } from '../environments/environment';

// import ngx-translate and the http loader
import { TranslateLoader, TranslateModule } from '@ngx-translate/core';
import { TranslateHttpLoader } from '@ngx-translate/http-loader';
import { HttpClient, provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { MatDialogModule } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { PageTitleStrategy } from './core/page-title.strategy';
import { apiInterceptor } from './core/api.interceptor';

import { PagesModule } from './pages/pages.module';
import { MainSidenavComponent } from './main-sidenav/main-sidenav.component';
import { AvatarButtonComponent } from './avatar-button/avatar-button.component';
import { AvatarGeneratorComponent } from './avatar-generator/avatar-generator.component';
import { ServiceWorkerModule } from '@angular/service-worker';
import { AiChatPanelComponent } from './ui/ai-chat-panel.component';


@NgModule({ declarations: [
        AppComponent,
        MainSidenavComponent,
        AvatarButtonComponent,
        AvatarGeneratorComponent
    ],
    bootstrap: [AppComponent], imports: [BrowserModule,
        AppRoutingModule,
        MatSidenavModule,
        MatToolbarModule,
        MatIconModule,
        MatListModule,
        MatMenuModule,
        MatButtonModule,
        MatCardModule,
        MatTooltipModule,
        MatSnackBarModule,
        MatDialogModule,
        MatProgressBarModule,
        AiChatPanelComponent,
        TranslateModule.forRoot({
            loader: {
                provide: TranslateLoader,
                useFactory: HttpLoaderFactory,
                deps: [HttpClient]
            }
        }),
        BrowserAnimationsModule,
        PagesModule,
        // Makes the app installable and usable offline when served over HTTPS (or localhost).
        ServiceWorkerModule.register('ngsw-worker.js', {
            enabled: !isDevMode(),
            registrationStrategy: 'registerWhenStable:30000'
        })], providers: [{ provide: TitleStrategy, useClass: PageTitleStrategy },
        { provide: MAT_FORM_FIELD_DEFAULT_OPTIONS, useValue: { appearance: 'outline', subscriptSizing: 'dynamic' } },
        { provide: MAT_SNACK_BAR_DEFAULT_OPTIONS, useValue: { duration: 3000 } }, provideHttpClient(withXhr(), withInterceptors([apiInterceptor]))] })
export class AppModule { }

// required for AOT compilation
export function HttpLoaderFactory(http: HttpClient) {
  return new TranslateHttpLoader(http);
}
