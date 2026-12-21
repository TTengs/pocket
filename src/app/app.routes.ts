import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./practice/practice').then((m) => m.PracticeComponent) },
  { path: 'callback', loadComponent: () => import('./callback/callback').then((m) => m.CallbackComponent) },
  { path: '**', redirectTo: '' },
];
