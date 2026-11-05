import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, inject, signal, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

import { SystemEntry } from '../../core/systems';
import { AuthService, InsecureAddressError, NeedsPairingError, PairingError } from '../../service/auth.service';
import { ConfirmDialogComponent } from '../../ui/confirm-dialog.component';

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type BarcodeDetectorCtor = new (opts: { formats: string[] }) => BarcodeDetectorLike;

/** Picker for the paired systems, plus pairing of new ones from a pasted or scanned code. */
@Component({
  selector: 'app-systems',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    TranslateModule,
  ],
  templateUrl: './systems.component.html',
  styleUrl: './systems.component.scss',
})
export class SystemsComponent implements OnDestroy {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly t = inject(TranslateService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly errorDetail = signal<string | null>(null);
  protected readonly scanning = signal(false);
  protected readonly canScan =
    typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && 'BarcodeDetector' in globalThis;

  protected readonly form = this.fb.group({ code: ['', Validators.required] });
  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  private stream?: MediaStream;

  constructor() {
    // A kernel-served app is bound to its own system, so there is nothing to pick.
    void this.auth.init().then(() => {
      if (this.auth.embedded()) {
        void this.router.navigate(['/']);
      }
    });
  }

  ngOnDestroy(): void {
    this.stopScan();
  }

  protected async open(s: SystemEntry): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.select(s.id);
      await this.router.navigate([this.auth.user() ? '/devices' : '/login']);
    } finally {
      this.busy.set(false);
    }
  }

  protected async pair(): Promise<void> {
    if (this.form.invalid || this.busy()) {
      return;
    }
    await this.pairCode(this.form.getRawValue().code);
  }

  private async pairCode(code: string): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.errorDetail.set(null);
    try {
      await this.auth.pair(code);
      this.form.reset();
      await this.router.navigate([this.auth.user() ? '/devices' : '/login']);
    } catch (e) {
      if (e instanceof PairingError) {
        this.error.set('systems.codeFailed');
        this.errorDetail.set(e.reason);
      } else if (e instanceof InsecureAddressError) {
        this.error.set('systems.httpsBlocked');
      } else if (e instanceof NeedsPairingError) {
        this.error.set('systems.needsPairing');
      } else {
        this.error.set('systems.pairFailed');
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async forget(s: SystemEntry): Promise<void> {
    const ok = await firstValueFrom(
      this.dialog
        .open(ConfirmDialogComponent, {
          data: {
            title: this.t.instant('systems.forgetTitle'),
            message: this.t.instant('systems.forgetMessage', { name: s.name }),
            confirm: this.t.instant('systems.forget'),
          },
        })
        .afterClosed(),
    );
    if (ok) {
      this.auth.forget(s.id);
    }
  }

  protected async startScan(): Promise<void> {
    this.error.set(null);
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    } catch {
      this.error.set('systems.cameraDenied');
      return;
    }
    this.scanning.set(true);
    await Promise.resolve();
    const el = this.video()?.nativeElement;
    if (!el) {
      this.stopScan();
      return;
    }
    el.srcObject = this.stream;
    await el.play();
    const Detector = (globalThis as unknown as { BarcodeDetector: BarcodeDetectorCtor }).BarcodeDetector;
    const detector = new Detector({ formats: ['qr_code'] });
    while (this.scanning()) {
      try {
        const [hit] = await detector.detect(el);
        if (hit) {
          this.stopScan();
          await this.pairCode(hit.rawValue);
          return;
        }
      } catch {
        /* frame not ready yet */
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  protected stopScan(): void {
    this.scanning.set(false);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
  }
}
