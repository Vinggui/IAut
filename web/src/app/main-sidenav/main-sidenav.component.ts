import { Component, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatSidenav, MatSidenavContainer } from '@angular/material/sidenav';
import { MatTooltipModule } from '@angular/material/tooltip';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { trigger, state, style, animate, transition } from '@angular/animations';

import { AuthService } from '../service/auth.service';
import { MainSidenavService } from '../service/main-sidenav.service';

import { sideNavOptions } from './side-options';
import { MatDialog } from '@angular/material/dialog';
import { AppSettingsDialogComponent } from '../ui/app-settings-dialog.component';



@Component({
    selector: 'app-main-sidenav',
    templateUrl: './main-sidenav.component.html',
    styleUrls: ['./main-sidenav.component.scss'],
    animations: [
        // Each unique animation requires its own trigger. The first argument of the trigger function is the name
        trigger('rotatedState', [
            state('default', style({ transform: 'rotate(0)' })),
            state('rotated', style({ transform: 'rotate(180deg)' })),
            transition('rotated => default', animate('200ms ease-out')),
            transition('default => rotated', animate('200ms ease-in'))
        ])
    ],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class MainSidenavComponent implements OnInit {
  @ViewChild('mainSidenav') public sidenav: MatSidenav;
  @ViewChild('mainSidenavContainer') public sidenavContainer: MatSidenavContainer;
  userLoginStatus
  iconsOnly = true
  state: string = 'default'
  isXs = false
  sideNavOptions = sideNavOptions

  constructor(
    private breakpoints: BreakpointObserver,
    public auth: AuthService,
    private mainSidenav: MainSidenavService,
    private dialog: MatDialog
  ) { }

  ngOnInit() {
    this.mainSidenav.sideNavToggleSubject.subscribe((action) => {
      switch (action) {
        case "open":
          this.sidenav.open();
          break;

        case "close":
          this.sidenav.close();
          break;

        case "toggle":
          this.sidenav.toggle();
          break;

        case "resize":
          this.resizeSidenav();
          break;

        default:
          console.log("wrong sidenav action");
          break;
      }
    });

    this.auth.user$.subscribe((user) => {
      if (user != null) {
        setTimeout(() => {
          this.sidenavContainer.updateContentMargins();
        }, 100);
      }
    });

    this.breakpoints.observe(Breakpoints.XSmall).subscribe((result) => {
      this.isXs = result.matches;
      // Labels stay visible by default; the user can collapse to icons on larger screens.
      this.openIcons();
    });
  }

  /** On phones the menu is a drawer over the page; get it out of the way once a page is picked. */
  navigated() {
    if (this.isXs) {
      this.sidenav.close();
    }
  }

  switchEnvironment() {
    if (this.isXs) {
      this.sidenav.close();
    }
    void this.auth.switchEnvironment();
  }

  openSettings() {
    this.navigated();
    this.dialog.open(AppSettingsDialogComponent, { width: '420px', maxWidth: '95vw' });
  }

  public resizeSidenav() {
    setTimeout(() => {
      this.sidenavContainer.updateContentMargins();
    }, 100);
  }

  public toggleIcons() {
    this.iconsOnly = !this.iconsOnly;
    this.resizeSidenav();
    this.rotateIcon();
  }

  public closeIcons() {
    this.iconsOnly = false;
    this.resizeSidenav();
    this.rotateIcon();
  }

  public openIcons() {
    this.iconsOnly = true;
    this.resizeSidenav();
    this.rotateIcon();
  }

  rotateIcon() {
    this.state = (!this.iconsOnly ? 'rotated' : 'default');
  }

}
