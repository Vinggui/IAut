import { Injectable, inject } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { RouterStateSnapshot, TitleStrategy } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { Subscription } from 'rxjs';

/** Route titles are translation keys, so each page has its own tab title in the chosen language. */
@Injectable()
export class PageTitleStrategy extends TitleStrategy {
  private readonly title = inject(Title);
  private readonly translate = inject(TranslateService);
  private subscription?: Subscription;

  override updateTitle(snapshot: RouterStateSnapshot): void {
    this.subscription?.unsubscribe();
    const key = this.buildTitle(snapshot);
    if (!key) {
      this.title.setTitle('IAut');
      return;
    }
    this.subscription = this.translate.stream(key).subscribe((text: string) => {
      // Until the language file arrives the service answers with the key itself.
      this.title.setTitle(text === key ? 'IAut' : `${text} · IAut`);
    });
  }
}
