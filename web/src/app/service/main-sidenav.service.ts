import { Injectable, EventEmitter } from '@angular/core';
import { MatSidenav } from '@angular/material/sidenav';
import { BehaviorSubject } from 'rxjs';


@Injectable({
  providedIn: 'root'
})
export class MainSidenavService {
  public sideNavToggleSubject: BehaviorSubject<any> = new BehaviorSubject(null);

  constructor() { }

  public toggle() {
    return this.sideNavToggleSubject.next("toggle");
  } 

  public open() {
    return this.sideNavToggleSubject.next("open");
  }

  public close() {
    return this.sideNavToggleSubject.next("close");
  }

  public resize() {
    return this.sideNavToggleSubject.next("resize");
  }  
}
