import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'index' },
  { path: 'index', loadComponent: () => import('./catalog/catalog').then((m) => m.Catalog) },
  { path: 'details/:id', loadComponent: () => import('./details/details').then((m) => m.Details) },
  { path: 'cart', loadComponent: () => import('./cart/cart').then((m) => m.CartPage) },
  { path: 'history', loadComponent: () => import('./history/history').then((m) => m.HistoryPage) },
  { path: '**', redirectTo: 'index' },
];
