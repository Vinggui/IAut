import { computed, signal } from '@angular/core';

/** One paired IAUT system. An empty url means "the origin that served this web app". */
export interface SystemEntry {
  id: string;
  name: string;
  /** Address on the home network (or '' for the serving origin). */
  url: string;
  /** Address through the remote tunnel; learned from the kernel, so a changed domain is picked up. */
  publicUrl?: string;
  token?: string;
  /** Device keys by lower-case account name; authorize both LAN and remote login. */
  deviceKeys?: Record<string, string>;
  /** Account last signed in here, to pick its device key. */
  userName?: string;
}

/** Header carrying the paired-device key (see the kernel's tunnel gate). */
export const DEVICE_HEADER = 'X-Iaut-Device';
/** Host-issued setup credential; never persisted in browser storage. */
export const bootstrapKey = signal<string | null>(null);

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
/** Base URL the active system is reached at right now (home or public); null until chosen. */
export const activeRoute = signal<string | null>(null);
/** Prefix for API calls: the chosen route, else the system's home address. */
export const apiBase = computed(() => activeRoute() ?? activeSystem()?.url ?? '');

/**
 * Whether this page may call an address at all. An app served over HTTPS (the hosted PWA) cannot
 * call plain-http addresses such as a kernel's LAN address: browsers block it as mixed content.
 */
export function reachableFrom(url: string, pageProtocol = location.protocol): boolean {
  if (pageProtocol !== 'https:' || !/^http:/i.test(url)) {
    return true;
  }
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
}

/** Device key to send to a system for an account (defaults to the last signed-in account). */
export function deviceKeyFor(entry: SystemEntry | null, userName?: string): string | undefined {
  const keys = entry?.deviceKeys;
  if (!keys) {
    return undefined;
  }
  const name = (userName ?? entry.userName ?? '').toLowerCase();
  return keys[name] ?? Object.values(keys)[0];
}

/** Headers for a raw fetch to the active system (bearer + device key). */
export function apiHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { ...extra };
  const sys = activeSystem();
  if (sys?.token) {
    h['Authorization'] = 'Bearer ' + sys.token;
  }
  const key = deviceKeyFor(sys);
  if (key) {
    h[DEVICE_HEADER] = key;
  }
  return h;
}

function save(): void {
  write(LIST_KEY, systems());
  write(ACTIVE_KEY, activeId());
}

export const registry = {
  /** Adds a system, or refreshes name/urls when the same id is already paired. Token and device keys are kept. */
  upsert(entry: SystemEntry): void {
    const rest = systems().filter((s) => s.id !== entry.id);
    const old = systems().find((s) => s.id === entry.id);
    const merged: SystemEntry = {
      ...entry,
      publicUrl: entry.publicUrl || old?.publicUrl,
      token: old?.token,
      deviceKeys: old?.deviceKeys,
      userName: old?.userName,
    };
    systems.set([...rest, merged].sort((a, b) => a.name.localeCompare(b.name)));
    save();
  },
  update(id: string, patch: Partial<SystemEntry>): void {
    systems.set(systems().map((s) => (s.id === id ? { ...s, ...patch } : s)));
    save();
  },
  setDeviceKey(id: string, userName: string, key: string): void {
    systems.set(systems().map((s) => (s.id === id ? { ...s, deviceKeys: { ...s.deviceKeys, [userName.toLowerCase()]: key } } : s)));
    save();
  },
  activate(id: string | null): void {
    if (id !== activeId()) {
      activeRoute.set(null);
    }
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

/** What a pairing QR code / link carries. */
export interface PairingLink {
  /** Home-network address (always present). */
  url: string;
  publicUrl?: string;
  systemId?: string;
  /** One-time code that turns this phone into a paired device. */
  code?: string;
}

export function connectionOrigin(raw: string | null | undefined): string | null {
  let candidate = (raw ?? '').trim();
  if (!candidate) {
    return null;
  }
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

/** Loopback addresses refer to this browser's own machine. */
export function isLoopbackOrigin(raw: string | null | undefined): boolean {
  const origin = connectionOrigin(raw);
  if (!origin) return false;
  const host = new URL(origin).hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host.startsWith('127.');
}

/** A loopback or wildcard origin is not useful to a different device. */
export function localConnectionOrigin(raw: string | null | undefined): string | null {
  const origin = connectionOrigin(raw);
  if (!origin || isLoopbackOrigin(origin)) return null;
  const host = new URL(origin).hostname.toLowerCase();
  return host === '[::]' || host === '0.0.0.0' ? null : origin;
}

/**
 * Reads what a user pasted or scanned: `iaut://pair?url=...&public=...&sys=...&code=...`,
 * a plain http(s) URL, or `host[:port]`. Returns null when nothing usable is found.
 */
export function parsePairingLink(input: string): PairingLink | null {
  const text = input.trim();
  if (!text) {
    return null;
  }
  if (!/^iaut:\/\//i.test(text)) {
    try {
      const u = new URL(text);
      if (u.hash.startsWith('#connect?')) {
        return parseConnectionFragment(u.hash);
      }
    } catch { /* a bare host is handled below */ }
    const url = connectionOrigin(text);
    return url ? { url } : null;
  }
  let q: URLSearchParams;
  try {
    q = new URL(text.replace(/^iaut:\/\//i, 'https://')).searchParams;
  } catch {
    return null;
  }
  const url = connectionOrigin(q.get('url')) ?? connectionOrigin(q.get('public'));
  if (!url) {
    return null;
  }
  const link: PairingLink = { url };
  const pub = connectionOrigin(q.get('public'));
  if (pub) {
    link.publicUrl = pub;
  }
  const sys = q.get('sys')?.trim();
  if (sys) {
    link.systemId = sys;
  }
  const code = q.get('code')?.trim();
  if (code) {
    link.code = code;
  }
  return link;
}

/** Builds the link encoded in pairing QR codes. */
export function pairingLink(l: PairingLink): string {
  const q = new URLSearchParams({ url: l.url });
  if (l.publicUrl) {
    q.set('public', l.publicUrl);
  }
  if (l.systemId) {
    q.set('sys', l.systemId);
  }
  if (l.code) {
    q.set('code', l.code);
  }
  return `iaut://pair?${q.toString()}`;
}

/** A regular browser link; the invitation fragment is not sent to servers or in referrers. */
export function connectionLink(l: PairingLink, destination = l.publicUrl || l.url): string {
  const q = new URLSearchParams({ url: l.url });
  if (l.publicUrl) q.set('public', l.publicUrl);
  if (l.systemId) q.set('sys', l.systemId);
  if (l.code) q.set('code', l.code);
  return `${destination}/#connect?${q}`;
}

export function parseConnectionFragment(hash: string): PairingLink | null {
  if (!hash.startsWith('#connect?')) return null;
  return parsePairingLink(`iaut://pair?${hash.slice('#connect?'.length)}`);
}

/** Base URL from a pasted/scanned code (kept for callers that only need the address). */
export function parsePairingCode(input: string): string | null {
  return parsePairingLink(input)?.url ?? null;
}
