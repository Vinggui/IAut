import { NgModule } from '@angular/core';
import { Routes, RouterModule } from '@angular/router';
// import { LoggedInGuard  } from 'ngx-auth-firebaseui';



const routes: Routes = [
  {
    path: 'welcome', loadChildren: () =>
      import('./welcome/welcome.module').then(m => m.WelcomeModule)
  },

  {
    path: 'pageNotFound404', loadChildren: () =>
      import('./not-found/not-found.module').then(m => m.NotFoundModule)
  },

  // { path: 'dashboard', loadChildren: () =>
  //   import('./dashboard/dashboard.module').then(m => m.DashboardModule),
  //                                               canActivate: [LoggedInGuard]},
  // { path: 'account', loadChildren: () =>
  //   import('./account-manager/account-manager.module').then(m => m.AccountManagerModule),
  //                                               canActivate: [LoggedInGuard]},

  { path: '**', redirectTo: '/pageNotFound404' }
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule]
})
export class PagesRoutingModule { }
