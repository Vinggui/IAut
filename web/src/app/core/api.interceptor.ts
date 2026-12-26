import { HttpErrorResponse, HttpEventType, HttpInterceptorFn } from '@angular/common/http';
import { Injector, inject } from '@angular/core';
import { catchError, finalize, tap, throwError } from 'rxjs';

import { AuthService } from '../service/auth.service';
import { NetworkStateService } from './network-state.service';
import { session } from './session';
import { DEVICE_HEADER, activeSystem, apiBase, bootstrapKey, deviceKeyFor } from './systems';

/** Adds the bearer token to API calls, tracks network state and drops the session on 401. */
export const apiInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api/')) {
    return next(req);
  }
  const net = inject(NetworkStateService);
  const injector = inject(Injector);
  const token = session.get();
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  // Both LAN and remote login require authorization; first setup overrides stale keys.
  const loginName = req.url.endsWith('/auth/login') ? (req.body as { name?: string } | null)?.name : undefined;
  const key = bootstrapKey() || deviceKeyFor(activeSystem(), loginName);
  if (key) {
    headers[DEVICE_HEADER] = key;
  }
  const authed = req.clone({ url: apiBase() + req.url, setHeaders: headers });

  net.begin();
  return next(authed).pipe(
    tap({ next: (e) => e.type !== HttpEventType.Sent && e.type !== HttpEventType.UploadProgress && net.serverReachable.set(true) }),
    catchError((err: HttpErrorResponse) => {
      if (err.status === 0) {
        net.serverReachable.set(false);
      } else {
        net.serverReachable.set(true);
        if (isDeviceRequired(err)) {
          injector.get(AuthService).deviceLocked();
          return throwError(() => err);
        }
        // A 401 on /auth/login is just a wrong password, not an expired session.
        if (err.status === 401 && token && !req.url.endsWith('/auth/login')) {
          injector.get(AuthService).expire();
        }
      }
      return throwError(() => err);
    }),
    finalize(() => net.end()),
  );
};

/** True when the kernel refused a request before login because the device is not authorized. */
export function isDeviceRequired(err: unknown): boolean {
  return err instanceof HttpErrorResponse && err.status === 401 && (err.error as { code?: string } | null)?.code === 'device_required';
}

/** Maps an HTTP failure to a translation key. */
export function errorKey(err: unknown): string {
  const status = err instanceof HttpErrorResponse ? err.status : -1;
  switch (status) {
    case 0:
      return 'error.offline';
    case 401:
      return 'error.unauthorized';
    case 403:
      return 'error.forbidden';
    case 404:
      return 'error.notFound';
    case 409:
      return 'error.conflict';
    case 429:
      return 'error.locked';
    default:
      return 'error.generic';
  }
}
