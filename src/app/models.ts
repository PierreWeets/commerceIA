export interface Product {
  id: number;
  name: string;
  image: string;
  price: number;
  description: string;
  stock: number;
  accessible: boolean;
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export interface CartState {
  id: number;
  items: CartItem[];
  suspendedItems?: CartItem[];
}

export interface InaccessibleRecord {
  id: number | string;
  productId: number;
  date: string;
}

export interface OrderLine {
  id: number;
  name: string;
  quantity: number;
  price: number;
  total: number;
}

export interface Order {
  id: number | string;
  confirmationKey?: string;
  date: string;
  lines: OrderLine[];
  total: number;
}
