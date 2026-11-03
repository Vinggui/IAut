import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, catchError, merge, of, switchMap, tap, timer } from 'rxjs';

import { DriverInfo } from '../../core/models';
import { SkeletonComponent } from '../../ui/skeleton.component';
import { StatusChipComponent } from '../../ui/status-chip.component';

const REFRESH_MS = 5000;

@Component({
  selector: 'app-drivers',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatCardModule, MatIconModule, TranslateModule, SkeletonComponent, StatusChipComponent],
  templateUrl: './drivers.component.html',
  styleUrl: './drivers.component.scss',
})
export class DriversComponent {
  private readonly http = inject(HttpClient);
  private readonly manualRefresh = new Subject<void>();

  protected readonly drivers = signal<DriverInfo[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly refreshing = signal(false);

  constructor() {
    // Polls while the page is open; takeUntilDestroyed stops it on navigation.
    merge(timer(0, REFRESH_MS), this.manualRefresh)
      .pipe(
        tap(() => this.refreshing.set(true)),
        switchMap(() =>
          this.http.get<DriverInfo[]>('/api/v1/drivers').pipe(
            tap(() => this.failed.set(false)),
            catchError(() => {
              this.failed.set(true);
              return of(null);
            }),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((list) => {
        if (list) {
          this.drivers.set(list);
        }
        this.loading.set(false);
        this.refreshing.set(false);
      });
  }

  protected refresh(): void {
    this.manualRefresh.next();
  }
}
