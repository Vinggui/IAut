import { TestBed } from '@angular/core/testing';
import { ThemeService } from './theme.service';

describe('ThemeService', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
    TestBed.configureTestingModule({});
  });

  it('defaults to system and sets no class', () => {
    const s = TestBed.inject(ThemeService);
    expect(s.mode()).toBe('system');
    expect(document.documentElement.classList.contains('theme-dark')).toBeFalse();
  });

  it('cycles system -> light -> dark -> system and persists', () => {
    const s = TestBed.inject(ThemeService);
    s.cycle();
    expect(s.mode()).toBe('light');
    expect(document.documentElement.classList.contains('theme-light')).toBeTrue();
    s.cycle();
    expect(document.documentElement.classList.contains('theme-dark')).toBeTrue();
    expect(localStorage.getItem('iaut.theme')).toBe('dark');
    s.cycle();
    expect(s.mode()).toBe('system');
    expect(document.documentElement.classList.contains('theme-dark')).toBeFalse();
  });
});
