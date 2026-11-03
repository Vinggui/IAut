import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { Injector, inject } from '@angular/core';
import { catchError, finalize, tap, throwError } from 'rxjs';

import { AuthService } from '../service/auth.service';
import { NetworkStateService } from './network-state.service';
import { session } from './session';
import { activeSystem } from './systems';

/** Adds the bearer token to API calls, tracks network state and drops the session on 401. */
export const apiInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api/')) {
    return next(req);
  }
  const net = inject(NetworkStateService);
  const injector = inject(Injector);
  const token = session.get();
  const routed = req.clone({ url: (activeSystem()?.url ?? '') + req.url });
  const authed = token ? routed.clone({ setHeaders: { Authorization: 'Bearer ' + token } }) : routed;

  net.begin();
  return next(authed).pipe(
    tap({ next: (e) => e.type !== 0 && net.serverReachable.set(true) }),
    catchError((err: HttpErrorResponse) => {
      if (err.status === 0) {
        net.serverReachable.set(false);
      } else {
        net.serverReachable.set(true);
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
