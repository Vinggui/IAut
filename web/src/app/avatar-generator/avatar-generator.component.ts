import { Component, OnInit, Input } from '@angular/core';
import { AuthService } from '../service/auth.service';

import { Observable, of } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { User } from '../db-models/user.model';

@Component({
  selector: 'app-avatar-generator',
  templateUrl: './avatar-generator.component.html',
  styleUrls: ['./avatar-generator.component.scss']
})
export class AvatarGeneratorComponent implements OnInit {
  @Input()
  size: Number = 40;

  @Input()
  shape: String = 'circle';

  private user: User;
  private displayNameInitials: String;

  constructor(
    public auth: AuthService)
  { }

  ngOnInit() {
    this.auth.user$.subscribe((user: User) => {
      this.user = user;
      this.displayNameInitials = user ? this.getDisplayNameInitials(user.displayName) : null;
    });
  }

  getDisplayNameInitials(displayName: string): string {
    if (!displayName) {
      return null;
    }
    const initialsRegExp: RegExpMatchArray = displayName.match(/\b\w/g) || [];
    const initials = ((initialsRegExp.shift() || '') + (initialsRegExp.pop() || '')).toUpperCase();
    return initials;
  }

  public avatarStyle() {
    var style = {};
    var teste = !null;
    if (!this.user || !this.user.photoURL) {
        style['background-color']= 'darkred';
        style['width.px']= String(this.size);
        style['height.px']= String(this.size);
    }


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