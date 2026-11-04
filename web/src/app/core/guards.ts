import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';

import { AuthService } from '../service/auth.service';
import { activeSystem } from './systems';

// inject() only works synchronously, so dependencies are resolved before the first await.
export const authGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.init();
  if (!activeSystem() && !auth.embedded()) {
    return router.createUrlTree(['/systems']);
  }
  return auth.user() ? true : router.createUrlTree(['/login']);
};

export const adminGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.init();
  if (!activeSystem() && !auth.embedded()) {
    return router.createUrlTree(['/systems']);
  }
  if (!auth.user()) {
    return router.createUrlTree(['/login']);
  }
  return auth.isAdmin() ? true : router.createUrlTree(['/devices']);
};
