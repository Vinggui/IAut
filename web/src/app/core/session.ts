import { activeId, activeSystem, registry } from './systems';

/** Token of the active system. Kept separate so the HTTP interceptor can read it without depending on AuthService. */
export const session = {
  get(): string | null {
    return activeSystem()?.token ?? null;
  },
  set(token: string): void {
    const id = activeId();
    if (id) {
      registry.setToken(id, token);
    }
  },
  clear(): void {
    const id = activeId();
    if (id) {
      registry.setToken(id, undefined);
    }
  },
};
