import { Injectable, inject, signal } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { NavigationError, Router } from '@angular/router';
import { SwUpdate, VersionReadyEvent } from '@angular/service-worker';
import { TranslateService } from '@ngx-translate/core';
import { filter } from 'rxjs';

/** When the installed app has downloaded a newer version, offers to reload into it. */
@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly sw = inject(SwUpdate);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);
  private readonly router = inject(Router);
  readonly pageLoadFailed = signal(false);

  init(): void {
    this.router.events.pipe(filter((event): event is NavigationError => event instanceof NavigationError)).subscribe(({ error }) => {
      if (error instanceof Error && /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|failed to load module script/i.test(error.message)) {
        this.pageLoadFailed.set(true);
      }
    });
    if (!this.sw.isEnabled) {
      return;
    }
    this.sw.versionUpdates.pipe(filter((e): e is VersionReadyEvent => e.type === 'VERSION_READY')).subscribe(() => {
      this.snack
        .open(this.t.instant('update.ready'), this.t.instant('update.reload'), { duration: 0 })
        .onAction()
        .subscribe(() => document.location.reload());
    });
    this.sw.unrecoverable.subscribe(() => document.location.reload());
    // Installed apps can stay open for days; look for a new version every hour.
    setInterval(() => void this.sw.checkForUpdate().catch(() => undefined), 60 * 60 * 1000);
  }

  reload(): void {
    document.location.reload();
  }
}
