import { Component, OnInit, Input, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from '../service/auth.service';

import { Observable, of } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { User } from '../core/models';

@Component({
    selector: 'app-avatar-generator',
    templateUrl: './avatar-generator.component.html',
    styleUrls: ['./avatar-generator.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AvatarGeneratorComponent implements OnInit {
  @Input()
  size: Number = 40;

  @Input()
  shape: String = 'circle';

  user: User;
  displayNameInitials: string;

  constructor(
    public auth: AuthService)
  { }

  ngOnInit() {
    this.auth.user$.subscribe((user: User) => {
      this.user = user;
      this.displayNameInitials = user ? this.getDisplayNameInitials(user.displayName || user.name) : null;
    });
  }

  getDisplayNameInitials(displayName: string): string {
    if (!displayName) {
      return null;
    }
    const initialsRegExp: string[] = displayName.match(/\b\w/g) || [];
    const initials = ((initialsRegExp.shift() || '') + (initialsRegExp.pop() || '')).toUpperCase();
    return initials;
  }

  public avatarStyle() {
    var style = {};
    style['background-color']= 'var(--iaut-avatar)';
    style['color']= 'var(--iaut-on-avatar)';
    style['font-size.px']= '16';
    style['font-weight']= '500';
    style['width.px']= String(this.size);
    style['height.px']= String(this.size);


    if(this.shape === "circle") {
      style['border-radius']= '50%';
    }

    style['max-width.px']= String(this.size);
    style['max-height.px']= String(this.size);
    return style;
  }

  public initialsStyle() {
    var style = {
        'width.px': String(this.size),
        'height.px': String(this.size)
    };
    return style;
  }
}