import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { AuthService } from '../../service/auth.service';

@Component({
    selector: 'app-not-found',
    templateUrl: './not-found.component.html',
    styleUrls: ['./not-found.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class NotFoundComponent {
  constructor() {
    // This page has no guard, so it restores the session itself to show the right menu.
    void inject(AuthService).init();
  }
}
