import { Injectable, signal } from '@angular/core';

export type ThemeMode = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'iaut.theme';
const MODES: ThemeMode[] = ['system', 'light', 'dark'];

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly mode = signal<ThemeMode>(this.read());

  constructor() {
    this.apply(this.mode());
  }

  set(mode: ThemeMode): void {
    this.mode.set(mode);
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch { /* storage unavailable (private mode): keep in memory only */ }
    this.apply(mode);
  }

  cycle(): void {
    this.set(MODES[(MODES.indexOf(this.mode()) + 1) % MODES.length]);
  }

  private read(): ThemeMode {
    try {
      const v = localStorage.getItem(STORAGE_KEY) as ThemeMode | null;
      return v && MODES.includes(v) ? v : 'system';
    } catch {
      return 'system';
    }
  }

  private apply(mode: ThemeMode): void {
    const cl = document.documentElement.classList;
    cl.remove('theme-light', 'theme-dark');
    if (mode !== 'system') {
      cl.add('theme-' + mode);
    }
  }
}
