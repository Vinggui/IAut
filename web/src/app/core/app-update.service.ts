import { Injectable, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { SwUpdate, VersionReadyEvent } from '@angular/service-worker';
import { TranslateService } from '@ngx-translate/core';
import { filter } from 'rxjs';

/** When the installed app has downloaded a newer version, offers to reload into it. */
@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly sw = inject(SwUpdate);
  private readonly snack = inject(MatSnackBar);
  private readonly t = inject(TranslateService);

  init(): void {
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
}
