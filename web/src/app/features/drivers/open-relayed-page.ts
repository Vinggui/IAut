import { Router } from '@angular/router';

/**
 * Opens a page that IAUT relays: in its own window, or in place in an installed app or on a phone.
 * Returns whether it opened in place.
 */
export function openRelayedPage(router: Router, commands: string[], name?: string): boolean {
  const target = router.createUrlTree(commands, { queryParams: { name: name || null } });
  const url = new URL('.' + router.serializeUrl(target), document.baseURI).href;
  const inPlace = matchMedia('(display-mode: standalone), (max-width: 599px)').matches;
  if (!inPlace && window.open(url, '_blank', 'popup,width=1200,height=850')) return false;
  void router.navigateByUrl(target);
  return true;
}
