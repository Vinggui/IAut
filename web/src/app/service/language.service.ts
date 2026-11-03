import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { TranslateService } from '@ngx-translate/core';

export interface LanguageInfo {
  code: string;
  name: string;
  dir: 'ltr' | 'rtl';
}

const STORAGE_KEY = 'iaut.lang';
const FALLBACK: LanguageInfo[] = [{ code: 'en', name: 'English', dir: 'ltr' }];

// Languages are plain JSON files under assets/i18n, listed in languages.json.
@Injectable({ providedIn: 'root' })
export class LanguageService {
  private http = inject(HttpClient);
  private translate = inject(TranslateService);

  readonly languages = signal<LanguageInfo[]>(FALLBACK);

  init(): void {
    this.translate.setDefaultLang('en');
    this.http.get<LanguageInfo[]>('assets/i18n/languages.json').subscribe({
      next: (list) => this.setup(list?.length ? list : FALLBACK),
      error: () => this.setup(FALLBACK),
    });
  }

  use(code: string): void {
    if (!this.languages().some((l) => l.code === code)) {
      code = 'en';
    }
    try {
      localStorage.setItem(STORAGE_KEY, code);
    } catch { /* storage unavailable: keep in memory only */ }
    this.translate.use(code);
    const info = this.languages().find((l) => l.code === code);
    document.documentElement.lang = code;
    document.documentElement.dir = info?.dir ?? 'ltr';
  }

  private setup(list: LanguageInfo[]): void {
    this.languages.set(list);
    this.translate.addLangs(list.map((l) => l.code));
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
    } catch { /* ignore */ }
    this.use(saved ?? this.translate.getBrowserLang() ?? 'en');
  }
}
