import { Routes } from '@angular/router';
import { RouteNavigationService } from './services/route-navigation.service';

export const routes: Routes = [
  {
    path: RouteNavigationService.PRACTICE,
    loadComponent: async () => import('./components/practice/practice.component'),
    pathMatch: 'full',
  },
  {
    path: RouteNavigationService.CALLBACK,
    loadComponent: async () => import('./components/callback/callback.component'),
    pathMatch: 'full',
  },
  { path: '**', redirectTo: RouteNavigationService.PRACTICE },
];
