import { HttpClient } from '@angular/common/http';
import { computed, Injectable, signal } from '@angular/core';
import { firstValueFrom, forkJoin } from 'rxjs';
import { CartItem, CartState, InaccessibleRecord, Order, Product } from './models';

@Injectable({ providedIn: 'root' })
export class StoreService {
  readonly products = signal<Product[]>([]);
  readonly cart = signal<CartItem[]>([]);
  readonly suspendedCartItems = signal<CartItem[]>([]);
  readonly inaccessibles = signal<InaccessibleRecord[]>([]);
  readonly history = signal<Order[]>([]);
  readonly historyError = signal<string | null>(null);
  readonly deletingOrderId = signal<number | null>(null);
  readonly purchaseInProgress = signal(false);
  readonly purchaseError = signal<string | null>(null);
  readonly stockError = computed(() => {
    const item = this.cart().find((entry) => entry.quantity > entry.product.stock);
    return item
      ? `Stock insuffisant pour ${item.product.name} : ${item.product.stock} disponible(s), ${item.quantity} demandée(s).`
      : null;
  });
  readonly cartError = signal<string | null>(null);
  readonly accessibilityError = signal<string | null>(null);
  readonly accessibilityUpdateInProgress = signal(false);
  readonly resetAccessibilityInProgress = signal(false);
  readonly resetAccessibilityError = signal<string | null>(null);
  private pendingConfirmationKey: string | null = null;
  private stockUpdatedForPendingConfirmation = false;

  constructor(private http: HttpClient) {
    this.load();
  }

  load(): void {
    forkJoin({
      products: this.http.get<Product[]>('/api/products'),
      cart: this.http.get<CartState | CartItem[]>('/api/cart'),
      inaccessibles: this.http.get<InaccessibleRecord[]>('/api/inaccessibles'),
      history: this.http.get<Order[]>('/api/history'),
    }).subscribe(({ products, cart, inaccessibles, history }) => {
      const normalizedProducts = products.map((product) => this.normalizeProduct(product));
      const normalizedInaccessibles = inaccessibles.map((item) =>
        this.normalizeInaccessibleRecord(item),
      );
      this.products.set(normalizedProducts);
      this.inaccessibles.set(normalizedInaccessibles);
      const cartItems = Array.isArray(cart) ? cart : cart.items;
      this.cart.set(cartItems.map((item) => this.normalizeCartItem(item)));
      const suspendedItems = Array.isArray(cart) ? [] : cart.suspendedItems ?? [];
      this.suspendedCartItems.set(suspendedItems.map((item) => this.normalizeCartItem(item)));
      this.history.set(history.map((order) => this.normalizeOrder(order)));
      void this.synchronizeInaccessibles(normalizedProducts, normalizedInaccessibles);
    });
  }

  persistCart(items: CartItem[], suspendedItems = this.suspendedCartItems()): void {
    this.cart.set(items);
    this.suspendedCartItems.set(suspendedItems);
    this.cartError.set(null);
    this.purchaseError.set(null);
    this.http.put<CartState>('/api/cart', { id: 1, items, suspendedItems }).subscribe({
      next: () => this.cartError.set(null),
      error: (error: unknown) => {
        console.error('Le panier n’a pas pu être sauvegardé.', error);
        this.cartError.set('Le panier n’a pas pu être sauvegardé.');
      },
    });
  }

  addToCart(product: Product): void {
    if (!product.accessible || product.stock <= 0) return;

    const items = [...this.cart()];
    const existing = items.find((item) => item.product.id === product.id);
    if (existing) {
      existing.quantity += 1;
    } else {
      items.push({ product, quantity: 1 });
    }
    this.persistCart(items);
  }

  removeFromCart(productId: number): void {
    this.persistCart(this.cart().filter((item) => item.product.id !== productId));
  }

  setQuantity(productId: number, quantity: number): void {
    if (quantity < 1) {
      this.removeFromCart(productId);
      return;
    }
    const items = this.cart().map((item) =>
      item.product.id === productId ? { ...item, quantity } : item,
    );
    this.persistCart(items);
  }

  toggleAccessibility(product: Product): void {
    if (this.accessibilityUpdateInProgress()) return;

    const accessible = !product.accessible;
    this.accessibilityError.set(null);
    this.accessibilityUpdateInProgress.set(true);
    void this.changeProductAccessibility(product, accessible);
  }

  private async changeProductAccessibility(product: Product, accessible: boolean): Promise<void> {
    try {
      const updated = this.normalizeProduct(
        await firstValueFrom(
          this.http.patch<Product>(`/api/products/${product.id}`, { accessible }),
        ),
      );
      this.products.update((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
      this.updateCartForAccessibility(updated);
      await this.reconcileInaccessibleRecord(updated);
    } catch (error) {
      console.error('Le statut d’accessibilité n’a pas pu être entièrement enregistré.', error);
      this.accessibilityError.set('Le statut du produit ou son suivi n’a pas pu être enregistré.');
      this.load();
    } finally {
      this.accessibilityUpdateInProgress.set(false);
    }
  }

  private async reconcileInaccessibleRecord(product: Product): Promise<void> {
    const records = (await firstValueFrom(
      this.http.get<InaccessibleRecord[]>('/api/inaccessibles'),
    )).map((record) => this.normalizeInaccessibleRecord(record));
    const matching = records.filter((record) => record.productId === product.id);

    if (!product.accessible && matching.length === 0) {
      const created = await firstValueFrom(
        this.http.post<InaccessibleRecord>('/api/inaccessibles', {
          productId: product.id,
          date: new Date().toISOString(),
        }),
      );
      this.inaccessibles.set([...records, this.normalizeInaccessibleRecord(created)]);
      return;
    }

    if (product.accessible && matching.length > 0) {
      for (const record of matching) {
        await firstValueFrom(this.http.delete(`/api/inaccessibles/${record.id}`));
      }
      this.inaccessibles.set(records.filter((record) => record.productId !== product.id));
      return;
    }

    this.inaccessibles.set(records);
  }

  private async synchronizeInaccessibles(
    products: Product[],
    records: InaccessibleRecord[],
  ): Promise<void> {
    const unavailableIds = new Set(
      products.filter((product) => !product.accessible).map((product) => product.id),
    );
    const registeredIds = new Set(records.map((record) => record.productId));
    const missingRecords = products.filter(
      (product) => !product.accessible && !registeredIds.has(product.id),
    );
    const staleRecords = records.filter((record) => !unavailableIds.has(record.productId));
    if (missingRecords.length === 0 && staleRecords.length === 0) return;

    try {
      for (const product of missingRecords) {
        await firstValueFrom(
          this.http.post<InaccessibleRecord>('/api/inaccessibles', {
          productId: product.id,
          date: new Date().toISOString(),
          }),
        );
      }
      for (const record of staleRecords) {
        await firstValueFrom(this.http.delete(`/api/inaccessibles/${record.id}`));
      }
      const updatedRecords = await firstValueFrom(
        this.http.get<InaccessibleRecord[]>('/api/inaccessibles'),
      );
      this.inaccessibles.set(
        updatedRecords.map((record) => this.normalizeInaccessibleRecord(record)),
      );
    } catch (error) {
      console.error('Le suivi des produits inaccessibles n’a pas pu être synchronisé.', error);
      this.accessibilityError.set('Le suivi des produits inaccessibles n’a pas pu être synchronisé.');
    }
  }

  async resetAllAccessibility(): Promise<void> {
    if (this.resetAccessibilityInProgress()) return;

    this.resetAccessibilityInProgress.set(true);
    this.resetAccessibilityError.set(null);
    try {
      const { products, cart, inaccessibles } = await firstValueFrom(
        forkJoin({
          products: this.http.get<Product[]>('/api/products'),
          cart: this.http.get<CartState | CartItem[]>('/api/cart'),
          inaccessibles: this.http.get<InaccessibleRecord[]>('/api/inaccessibles'),
        }),
      );
      const normalizedProducts = products.map((product) => this.normalizeProduct(product));
      const currentItems = (Array.isArray(cart) ? cart : cart.items).map((item) =>
        this.normalizeCartItem(item),
      );
      const suspendedItems = (
        Array.isArray(cart) ? [] : cart.suspendedItems ?? []
      ).map((item) => this.normalizeCartItem(item));
      const records = inaccessibles.map((record) =>
        this.normalizeInaccessibleRecord(record),
      );
      for (const product of normalizedProducts) {
        if (!product.accessible) {
          await firstValueFrom(
            this.http.patch<Product>(`/api/products/${product.id}`, { accessible: true }),
          );
        }
      }
      for (const record of records) {
        await firstValueFrom(this.http.delete(`/api/inaccessibles/${record.id}`));
      }

      const verified = await firstValueFrom(
        forkJoin({
          products: this.http.get<Product[]>('/api/products'),
          inaccessibles: this.http.get<InaccessibleRecord[]>('/api/inaccessibles'),
        }),
      );
      const accessibleProducts = verified.products.map((product) =>
        this.normalizeProduct(product),
      );
      const remainingRecords = verified.inaccessibles.map((record) =>
        this.normalizeInaccessibleRecord(record),
      );
      if (accessibleProducts.some((product) => !product.accessible) || remainingRecords.length) {
        throw new Error('The accessibility reset could not be verified.');
      }

      const restoredCart = this.restoreSuspendedItems(
        currentItems,
        suspendedItems,
        accessibleProducts,
      );
      await firstValueFrom(
        this.http.put<CartState>('/api/cart', {
          id: 1,
          items: restoredCart,
          suspendedItems: [],
        }),
      );
      this.products.set(accessibleProducts);
      this.inaccessibles.set([]);
      this.cart.set(restoredCart);
      this.suspendedCartItems.set([]);
    } catch (error) {
      console.error('Les produits n’ont pas tous pu être rendus accessibles.', error);
      this.resetAccessibilityError.set('La remise en accessibilité de tous les produits a échoué.');
      this.load();
    } finally {
      this.resetAccessibilityInProgress.set(false);
    }
  }

  private restoreSuspendedItems(
    activeItems: CartItem[],
    suspendedItems: CartItem[],
    products: Product[],
  ): CartItem[] {
    const restored = activeItems.map((item) => ({
      ...item,
      product: products.find((product) => product.id === item.product.id) ?? item.product,
    }));
    for (const item of suspendedItems) {
      const product = products.find((candidate) => candidate.id === item.product.id);
      if (!product) continue;
      const existing = restored.find((candidate) => candidate.product.id === product.id);
      if (existing) existing.quantity += item.quantity;
      else restored.push({ ...item, product });
    }
    return restored;
  }

  private updateCartForAccessibility(product: Product): void {
    const suspendedItems = this.suspendedCartItems();
    if (!product.accessible) {
      const selectedItem = this.cart().find((item) => item.product.id === product.id);
      if (!selectedItem) return;

      const nextSuspendedItems = suspendedItems.some((item) => item.product.id === product.id)
        ? suspendedItems
        : [...suspendedItems, { ...selectedItem, product }];
      this.persistCart(
        this.cart().filter((item) => item.product.id !== product.id),
        nextSuspendedItems,
      );
      return;
    }

    const suspendedItem = suspendedItems.find((item) => item.product.id === product.id);
    if (!suspendedItem) return;

    const remainingSuspendedItems = suspendedItems.filter(
      (item) => item.product.id !== product.id,
    );
    const currentItem = this.cart().find((item) => item.product.id === product.id);
    const nextCart = currentItem
      ? this.cart().map((item) =>
          item.product.id === product.id
            ? { ...item, quantity: item.quantity + suspendedItem.quantity, product }
            : item,
        )
      : [...this.cart(), { ...suspendedItem, product }];
    this.persistCart(nextCart, remainingSuspendedItems);
  }

  confirmPurchase(): void {
    const items = this.cart();
    if (!items.length || this.purchaseInProgress()) return;

    const tooMany = items.find((item) => item.quantity > item.product.stock);
    if (tooMany) {
      this.purchaseError.set(`Stock insuffisant pour ${tooMany.product.name}.`);
      return;
    }

    this.purchaseError.set(null);
    this.pendingConfirmationKey ??= crypto.randomUUID();
    this.purchaseInProgress.set(true);
    void this.saveConfirmedPurchase(items, this.pendingConfirmationKey);
  }

  private async saveConfirmedPurchase(items: CartItem[], confirmationKey: string): Promise<void> {
    try {
      const savedHistory = await firstValueFrom(this.http.get<Order[]>('/api/history'));
      const history = savedHistory.map((order) => this.normalizeOrder(order));
      this.history.set(history);

      const alreadySaved = history.some((order) => order.confirmationKey === confirmationKey);
      if (!alreadySaved) {
        const lines = items.map((item) => ({
          id: item.product.id,
          name: item.product.name,
          quantity: item.quantity,
          price: item.product.price,
          total: item.product.price * item.quantity,
        }));
        const total = lines.reduce((sum, line) => sum + line.total, 0);
        const nextId = Math.max(
          history.length,
          ...history.map((order) => Number(order.id) || 0),
        ) + 1;
        const order: Order = {
          id: String(nextId),
          confirmationKey,
          date: new Date().toISOString(),
          lines,
          total,
        };

        if (!this.stockUpdatedForPendingConfirmation) {
          const stockUpdates = items.map((item) =>
            this.http.patch<Product>(`/api/products/${item.product.id}`, {
              stock: item.product.stock - item.quantity,
            }),
          );
          await firstValueFrom(forkJoin(stockUpdates));
          this.stockUpdatedForPendingConfirmation = true;
        }

        const savedOrder = this.normalizeOrder(
          await firstValueFrom(this.http.post<Order>('/api/history', order)),
        );
        this.history.update((orders) => [...orders, savedOrder]);
      }

      await firstValueFrom(
        this.http.put<CartState>('/api/cart', {
          id: 1,
          items: [],
          suspendedItems: this.suspendedCartItems(),
        }),
      );
      this.cart.set([]);
      this.pendingConfirmationKey = null;
      this.stockUpdatedForPendingConfirmation = false;
      this.load();
    } catch (error) {
      console.error('La confirmation de commande a échoué.', error);
      this.purchaseError.set('La commande n’a pas pu être enregistrée. Réessayez.');
    } finally {
      this.purchaseInProgress.set(false);
    }
  }

  cartTotal(): number {
    return this.cart().reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  }

  cancelPurchase(): void {
    this.persistCart([]);
  }

  async deleteOrder(order: Order): Promise<boolean> {
    if (this.deletingOrderId() !== null) return false;

    const orderId = Number(order.id);
    this.historyError.set(null);
    this.deletingOrderId.set(orderId);
    const restocked: Array<{ productId: number; quantity: number }> = [];
    try {
      const products = (await firstValueFrom(this.http.get<Product[]>('/api/products')))
        .map((product) => this.normalizeProduct(product));
      const quantities = new Map<number, number>();
      for (const line of order.lines) {
        const productId = Number(line.id);
        quantities.set(productId, (quantities.get(productId) ?? 0) + line.quantity);
      }

      for (const [productId, quantity] of quantities) {
        const product = products.find((item) => item.id === productId);
        if (!product) throw new Error(`Produit ${productId} introuvable.`);

        const updated = this.normalizeProduct(
          await firstValueFrom(
            this.http.patch<Product>(`/api/products/${productId}`, {
              stock: product.stock + quantity,
            }),
          ),
        );
        restocked.push({ productId, quantity });
        this.products.update((items) =>
          items.map((item) => (item.id === productId ? updated : item)),
        );
      }

      await firstValueFrom(this.http.delete(`/api/history/${orderId}`));
      this.history.update((orders) => orders.filter((item) => Number(item.id) !== orderId));
      const updatedCart = this.cart().map((item) => ({
        ...item,
        product: this.products().find((product) => product.id === item.product.id) ?? item.product,
      }));
      if (updatedCart.some((item, index) => item.product !== this.cart()[index]?.product)) {
        this.persistCart(updatedCart);
      }
      return true;
    } catch (error) {
      await this.rollbackRestockedProducts(restocked);
      this.load();
      console.error(`La commande #${orderId} n’a pas pu être effacée.`, error);
      this.historyError.set(`La commande #${orderId} n’a pas pu être effacée.`);
      return false;
    } finally {
      this.deletingOrderId.set(null);
    }
  }

  private async rollbackRestockedProducts(
    restocked: Array<{ productId: number; quantity: number }>,
  ): Promise<void> {
    for (const item of [...restocked].reverse()) {
      try {
        const current = this.normalizeProduct(
          await firstValueFrom(this.http.get<Product>(`/api/products/${item.productId}`)),
        );
        const restored = this.normalizeProduct(
          await firstValueFrom(
            this.http.patch<Product>(`/api/products/${item.productId}`, {
              stock: current.stock - item.quantity,
            }),
          ),
        );
        this.products.update((products) =>
          products.map((product) => (product.id === item.productId ? restored : product)),
        );
      } catch (error) {
        console.error(`Le stock du produit ${item.productId} n’a pas pu être rétabli.`, error);
      }
    }
  }

  private normalizeProduct(product: Product): Product {
    return { ...product, id: Number(product.id) };
  }

  private normalizeCartItem(item: CartItem): CartItem {
    return { ...item, product: this.normalizeProduct(item.product) };
  }

  private normalizeInaccessibleRecord(record: InaccessibleRecord): InaccessibleRecord {
    return { ...record, productId: Number(record.productId) };
  }

  private normalizeOrder(order: Order): Order {
    return {
      ...order,
      id: Number(order.id),
      lines: order.lines.map((line) => ({ ...line, id: Number(line.id) })),
    };
  }
}
