import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';

/**
 * True only in the public demo on the website, whose page marks itself before the app loads. The
 * visitor then stays signed in as the one administrator, so signing out, the login page and adding
 * or deleting users are switched off. It only takes options away: the server decides who may do what.
 */
export const isDemo = document.documentElement.hasAttribute('data-iaut-demo');

/** Keeps the demo away from pages that would sign its visitor out. */
export const notInDemo: CanActivateFn = () => !isDemo || inject(Router).createUrlTree(['/devices']);
