import { computed, signal } from '@angular/core';

/** One paired IAUT system. An empty url means "the origin that served this web app". */
export interface SystemEntry {
  id: string;
  name: string;
  url: string;
  token?: string;
}

const LIST_KEY = 'iaut.systems';
const ACTIVE_KEY = 'iaut.activeSystem';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    /* storage unavailable: pairing lasts until reload */
  }
}

/** Registry of paired systems and the active one. The HTTP interceptor reads it without touching DI. */
export const systems = signal<SystemEntry[]>(read<SystemEntry[]>(LIST_KEY, []));
export const activeId = signal<string | null>(read<string | null>(ACTIVE_KEY, null));
export const activeSystem = computed(() => systems().find((s) => s.id === activeId()) ?? null);

function save(): void {
  write(LIST_KEY, systems());
  write(ACTIVE_KEY, activeId());
}

export const registry = {
  /** Adds a system, or refreshes name/url when the same id is already paired. Token is kept. */
  upsert(entry: SystemEntry): void {
    const rest = systems().filter((s) => s.id !== entry.id);
    const old = systems().find((s) => s.id === entry.id);
    systems.set([...rest, { ...entry, token: old?.token }].sort((a, b) => a.name.localeCompare(b.name)));
    save();
  },
  activate(id: string | null): void {
    activeId.set(id);
    save();
  },
  remove(id: string): void {
    systems.set(systems().filter((s) => s.id !== id));
    if (activeId() === id) {
      activeId.set(null);
    }
    save();
  },
  setToken(id: string, token: string | undefined): void {
    systems.set(systems().map((s) => (s.id === id ? { ...s, token } : s)));
    save();
  },
};

/**
 * Turns what a user pasted or scanned into a base URL. Accepts `iaut://pair?url=https://host`,
 * a plain http(s) URL, or `host[:port]`. Returns null when nothing usable is found.
 */
export function parsePairingCode(input: string): string | null {
  const text = input.trim();
  if (!text) {
    return null;
  }
  let candidate = text;
  if (/^iaut:\/\//i.test(text)) {
    try {
      candidate = new URL(text.replace(/^iaut:\/\//i, 'https://')).searchParams.get('url') ?? '';
    } catch {
      return null;
    }
  }
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    const u = new URL(candidate);
    return u.origin;
  } catch {
    return null;
  }
}
