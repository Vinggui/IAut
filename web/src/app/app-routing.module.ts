import { NgModule } from '@angular/core';
import { Routes, RouterModule } from '@angular/router';

import { adminGuard, authGuard } from './core/guards';

const routes: Routes = [
  { path: '', redirectTo: '/devices', pathMatch: 'full' },
  { path: 'login', loadComponent: () => import('./features/login/login.component').then(m => m.LoginComponent) },
  { path: 'systems', loadComponent: () => import('./features/systems/systems.component').then(m => m.SystemsComponent) },
  {
    path: 'devices',
    canActivate: [authGuard],
    loadComponent: () => import('./features/devices/devices.component').then(m => m.DevicesComponent)
  },
  {
    path: 'services',
    canActivate: [authGuard],
    loadComponent: () => import('./features/services/services.component').then(m => m.ServicesComponent)
  },
  {
    path: 'drivers',
    canActivate: [authGuard],
    loadComponent: () => import('./features/drivers/drivers.component').then(m => m.DriversComponent)
  },
  {
    path: 'drivers/:id/page',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/drivers/driver-page.component').then(m => m.DriverPageComponent)
  },
  {
    path: 'zones',
    canActivate: [authGuard],
    loadComponent: () => import('./features/zones/zones.component').then(m => m.ZonesComponent)
  },
  {
    path: 'rules',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/rules/rules.component').then(m => m.RulesComponent)
  },
  {
    path: 'rules/:id',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/rules/rule-editor.component').then(m => m.RuleEditorComponent)
  },
  {
    path: 'account',
    canActivate: [authGuard],
    loadComponent: () => import('./features/account/account.component').then(m => m.AccountComponent)
  },
  {
    path: 'remote',
    canActivate: [authGuard],
    loadComponent: () => import('./features/remote/remote.component').then(m => m.RemoteComponent)
  },
  {
    path: 'ai',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/ai/ai.component').then(m => m.AiComponent)
  },
  {
    path: 'users',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/users/users.component').then(m => m.UsersComponent)
  }
];

@NgModule({
  imports: [RouterModule.forRoot(routes, { bindToComponentInputs: true })],
  exports: [RouterModule]
})
export class AppRoutingModule { }
