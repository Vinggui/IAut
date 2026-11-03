import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from '../service/auth.service';
import { TranslateService } from '@ngx-translate/core';

@Component({
    selector: 'app-avatar-button',
    templateUrl: './avatar-button.component.html',
    styleUrls: ['./avatar-button.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AvatarButtonComponent implements OnInit {

  constructor(
    public auth: AuthService,
    public translate: TranslateService
  ) { }

  ngOnInit() {
  }

}
