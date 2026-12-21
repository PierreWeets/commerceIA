import { Component, signal } from '@angular/core';
import { DecimalPipe, DatePipe } from '@angular/common';
import { StoreService } from '../store.service';
import { Order } from '../models';

@Component({
  standalone: true,
  imports: [DecimalPipe, DatePipe],
  templateUrl: './history.html',
  styleUrl: './history.css',
})
export class HistoryPage {
  readonly selected = signal<Order | null>(null);
  constructor(readonly store: StoreService) {}

  async deleteOrder(order: Order): Promise<void> {
    if (!window.confirm(`Effacer le résumé de la commande #${order.id} ?`)) return;
    const deleted = await this.store.deleteOrder(order);
    if (deleted && this.selected()?.id === order.id) this.selected.set(null);
  }
}
