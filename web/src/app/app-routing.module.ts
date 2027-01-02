import { NgModule } from '@angular/core';
import { Routes, RouterModule } from '@angular/router';

import { notInDemo } from './core/demo';
import { adminGuard, authGuard } from './core/guards';

const routes: Routes = [
  { path: '', redirectTo: '/devices', pathMatch: 'full' },
  { path: 'login', title: 'login.title', canActivate: [notInDemo], loadComponent: () => import('./features/login/login.component').then(m => m.LoginComponent) },
  { path: 'systems', title: 'systems.title', canActivate: [notInDemo], loadComponent: () => import('./features/systems/systems.component').then(m => m.SystemsComponent) },
  {
    path: 'devices',
    title: 'devices.title',
    canActivate: [authGuard],
    loadComponent: () => import('./features/devices/devices.component').then(m => m.DevicesComponent)
  },
  {
    path: 'devices/:id/:device/page',
    title: 'devices.title',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/drivers/driver-page.component').then(m => m.DriverPageComponent)
  },
  {
    path: 'services',
    title: 'services.title',
    canActivate: [authGuard],
    loadComponent: () => import('./features/services/services.component').then(m => m.ServicesComponent)
  },
  {
    path: 'drivers',
    title: 'drivers.title',
    canActivate: [authGuard],
    loadComponent: () => import('./features/drivers/drivers.component').then(m => m.DriversComponent)
  },
  {
    path: 'drivers/:id/page',
    title: 'drivers.title',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/drivers/driver-page.component').then(m => m.DriverPageComponent)
  },
  {
    path: 'zones',
    title: 'zones.title',
    canActivate: [authGuard],
    loadComponent: () => import('./features/zones/zones.component').then(m => m.ZonesComponent)
  },
  {
    path: 'rules',
    title: 'rules.title',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/rules/rules.component').then(m => m.RulesComponent)
  },
  {
    path: 'rules/:id',
    title: 'rules.title',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/rules/rule-editor.component').then(m => m.RuleEditorComponent)
  },
  {
    path: 'account',
    title: 'account.title',
    canActivate: [authGuard],
    loadComponent: () => import('./features/account/account.component').then(m => m.AccountComponent)
  },
  {
    path: 'remote',
    title: 'remote.title',
    canActivate: [authGuard],
    loadComponent: () => import('./features/remote/remote.component').then(m => m.RemoteComponent)
  },
  {
    path: 'ai',
    title: 'ai.title',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/ai/ai.component').then(m => m.AiComponent)
  },
  {
    path: 'users',
    title: 'users.title',
    canActivate: [adminGuard],
    loadComponent: () => import('./features/users/users.component').then(m => m.UsersComponent)
  }
];

@NgModule({
  imports: [RouterModule.forRoot(routes, { bindToComponentInputs: true })],
  exports: [RouterModule]
})
export class AppRoutingModule { }
