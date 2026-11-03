import { Component, OnInit } from '@angular/core';
import { AuthService } from '../service/auth.service';


@Component({
    selector: 'app-pages',
    templateUrl: './pages.component.html',
    styleUrls: ['./pages.component.scss'],
    standalone: false
})
export class PagesComponent implements OnInit {

  constructor(public auth: AuthService) { }

  ngOnInit() {
  }

}
