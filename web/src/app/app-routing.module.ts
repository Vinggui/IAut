import { NgModule } from '@angular/core';
import { Routes, RouterModule } from '@angular/router';
// import { LoggedInGuard  } from 'ngx-auth-firebaseui';

import { PagesComponent } from './pages/pages.component';

const routes: Routes = [
  { path: '', redirectTo: '/welcome', pathMatch: 'full' }
];

@NgModule({
  imports: [RouterModule.forRoot(routes, { relativeLinkResolution: 'legacy' })],
  exports: [RouterModule]
})
export class AppRoutingModule { }
