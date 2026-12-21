import { Component, computed } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { StoreService } from '../store.service';

@Component({
  standalone: true,
  imports: [RouterLink],
  templateUrl: './details.html',
  styleUrl: './details.css',
})
export class Details {
  private readonly id;
  readonly product = computed(() => this.store.products().find((item) => item.id === this.id()));
  readonly inCart = computed(() => this.store.cart().some((item) => item.product.id === this.id()));

  constructor(private route: ActivatedRoute, readonly store: StoreService) {
    this.id = toSignal(this.route.paramMap.pipe(map((params) => Number(params.get('id')))), { initialValue: 0 });
  }

  toggleCart(): void {
    const product = this.product();
    if (!product?.accessible) return;
    if (!this.inCart() && product.stock <= 0) return;
    if (this.inCart()) this.store.removeFromCart(product.id);
    else this.store.addToCart(product);
  }
}
