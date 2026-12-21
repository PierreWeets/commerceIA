import { Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DecimalPipe } from '@angular/common';
import { Product } from '../models';
import { StoreService } from '../store.service';

@Component({
  standalone: true,
  imports: [RouterLink, DecimalPipe],
  templateUrl: './catalog.html',
  styleUrl: './catalog.css',
})
export class Catalog {
  readonly sort = signal<'name' | 'price' | 'stock'>('name');
  readonly products = computed(() =>
    this.store
      .products()
      .filter((product) => product.accessible)
      .sort((a, b) => this.compare(a, b)),
  );

  constructor(readonly store: StoreService) {}

  setSort(value: 'name' | 'price' | 'stock'): void {
    this.sort.set(value);
  }

  private compare(a: Product, b: Product): number {
    if (this.sort() === 'name') return a.name.localeCompare(b.name, 'fr');
    if (this.sort() === 'price') return a.price - b.price;
    return b.stock - a.stock;
  }
}
