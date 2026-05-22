import { AsyncPipe, CurrencyPipe, DatePipe, NgFor, NgIf } from "@angular/common";
import { HttpClient, provideHttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { FormsModule } from "@angular/forms";

type Book = {
  id: string;
  isbn: string;
  title: string;
  price_cents: number;
  currency: string;
  stock_quantity: number;
};

type Customer = {
  id: string;
  email: string;
  full_name: string;
  status: string;
};

type DailyOrderSummary = {
  summary_date: string;
  order_count: number;
  revenue_cents: number;
};

type CartItem = Book & {
  quantity: number;
};

@Component({
  selector: "app-root",
  standalone: true,
  imports: [AsyncPipe, CurrencyPipe, DatePipe, FormsModule, NgFor, NgIf],
  template: `
    <main class="shell">
      <section class="masthead">
        <div>
          <p class="eyebrow">Enterprise bookstore operations</p>
          <h1>The Books Online</h1>
          <p class="summary">Angular client connected to the API gateway, catalog, customer, order, and reporting services.</p>
        </div>
        <div class="health" [class.online]="gatewayOnline()" [class.offline]="!gatewayOnline()">
          <span></span>
          {{ gatewayOnline() ? "Gateway online" : "Gateway unavailable" }}
        </div>
      </section>

      <section class="toolbar">
        <label>
          <span>Search catalog</span>
          <input name="search" [(ngModel)]="searchText" placeholder="Title or ISBN">
        </label>
        <button type="button" class="icon-button" (click)="refresh()" aria-label="Refresh data">Refresh</button>
      </section>

      <section class="grid">
        <div class="panel catalog-panel">
          <div class="panel-heading">
            <div>
              <p class="kicker">Catalog service</p>
              <h2>Books</h2>
            </div>
            <span class="count">{{ filteredBooks().length }}</span>
          </div>

          <div class="empty" *ngIf="!loadingCatalog() && filteredBooks().length === 0">
            No books returned from the catalog service.
          </div>

          <div class="book-list">
            <article class="book-card" *ngFor="let book of filteredBooks()">
              <div>
                <h3>{{ book.title }}</h3>
                <p>{{ book.isbn }}</p>
              </div>
              <div class="book-meta">
                <strong>{{ book.price_cents / 100 | currency: book.currency }}</strong>
                <span>{{ book.stock_quantity }} in stock</span>
              </div>
              <button type="button" (click)="addToCart(book)" [disabled]="book.stock_quantity === 0">Add</button>
            </article>
          </div>
        </div>

        <div class="stack">
          <div class="panel">
            <div class="panel-heading">
              <div>
                <p class="kicker">Customer service</p>
                <h2>Customer</h2>
              </div>
            </div>

            <form class="form" (ngSubmit)="createCustomer()">
              <label>
                <span>Full name</span>
                <input name="fullName" [(ngModel)]="customerForm.fullName" required>
              </label>
              <label>
                <span>Email</span>
                <input name="email" type="email" [(ngModel)]="customerForm.email" required>
              </label>
              <button type="submit">Create customer</button>
            </form>

            <div class="customer" *ngIf="activeCustomer() as customer">
              <strong>{{ customer.full_name }}</strong>
              <span>{{ customer.email }}</span>
            </div>
          </div>

          <div class="panel">
            <div class="panel-heading">
              <div>
                <p class="kicker">Order service</p>
                <h2>Cart</h2>
              </div>
              <span class="count">{{ cart().length }}</span>
            </div>

            <div class="empty" *ngIf="cart().length === 0">Add catalog items to build an order.</div>

            <div class="cart-row" *ngFor="let item of cart()">
              <span>{{ item.title }}</span>
              <div>
                <button type="button" class="step" (click)="decrease(item.id)">-</button>
                <strong>{{ item.quantity }}</strong>
                <button type="button" class="step" (click)="increase(item.id)">+</button>
              </div>
            </div>

            <div class="total">
              <span>Total</span>
              <strong>{{ cartTotalCents() / 100 | currency: "USD" }}</strong>
            </div>

            <button type="button" class="primary" (click)="submitOrder()" [disabled]="!activeCustomer() || cart().length === 0">
              Place order
            </button>
          </div>

          <div class="panel">
            <div class="panel-heading">
              <div>
                <p class="kicker">Reporting service</p>
                <h2>Daily summary</h2>
              </div>
            </div>

            <div class="report-row" *ngFor="let report of reports()">
              <span>{{ report.summary_date | date }}</span>
              <strong>{{ report.order_count }} orders</strong>
              <em>{{ report.revenue_cents / 100 | currency: "USD" }}</em>
            </div>

            <div class="empty" *ngIf="reports().length === 0">No reporting data yet.</div>
          </div>
        </div>
      </section>

      <p class="message" *ngIf="message()">{{ message() }}</p>
    </main>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush
})
class AppComponent {
  private readonly http = inject(HttpClient);

  readonly books = signal<Book[]>([]);
  readonly reports = signal<DailyOrderSummary[]>([]);
  readonly activeCustomer = signal<Customer | null>(null);
  readonly cart = signal<CartItem[]>([]);
  readonly message = signal("");
  readonly loadingCatalog = signal(false);
  readonly gatewayOnline = signal(false);

  searchText = "";
  customerForm = {
    fullName: "",
    email: ""
  };

  readonly filteredBooks = computed(() => {
    const query = this.searchText.trim().toLowerCase();
    if (!query) return this.books();

    return this.books().filter((book) => {
      return book.title.toLowerCase().includes(query) || book.isbn.toLowerCase().includes(query);
    });
  });

  readonly cartTotalCents = computed(() => {
    return this.cart().reduce((sum, item) => sum + item.price_cents * item.quantity, 0);
  });

  constructor() {
    this.refresh();
  }

  refresh() {
    this.checkGateway();
    this.loadBooks();
    this.loadReports();
  }

  checkGateway() {
    this.http.get<{ status: string }>("/api/health").subscribe({
      next: () => this.gatewayOnline.set(true),
      error: () => this.gatewayOnline.set(false)
    });
  }

  loadBooks() {
    this.loadingCatalog.set(true);
    this.http.get<Book[]>("/api/catalog/books").subscribe({
      next: (books) => {
        this.books.set(books);
        this.loadingCatalog.set(false);
      },
      error: () => {
        this.books.set([]);
        this.loadingCatalog.set(false);
        this.message.set("Catalog service is not reachable through the API gateway.");
      }
    });
  }

  loadReports() {
    this.http.get<DailyOrderSummary[]>("/api/reports/daily-orders").subscribe({
      next: (reports) => this.reports.set(reports),
      error: () => this.reports.set([])
    });
  }

  createCustomer() {
    this.http.post<Customer>("/api/customers/customers", this.customerForm).subscribe({
      next: (customer) => {
        this.activeCustomer.set(customer);
        this.message.set(`Customer ${customer.full_name} is active for checkout.`);
      },
      error: () => this.message.set("Customer service could not create the customer.")
    });
  }

  addToCart(book: Book) {
    const current = this.cart();
    const existing = current.find((item) => item.id === book.id);

    if (existing) {
      this.increase(book.id);
      return;
    }

    this.cart.set([...current, { ...book, quantity: 1 }]);
  }

  increase(bookId: string) {
    this.cart.update((items) => items.map((item) => item.id === bookId ? { ...item, quantity: item.quantity + 1 } : item));
  }

  decrease(bookId: string) {
    this.cart.update((items) => {
      return items
        .map((item) => item.id === bookId ? { ...item, quantity: item.quantity - 1 } : item)
        .filter((item) => item.quantity > 0);
    });
  }

  submitOrder() {
    const customer = this.activeCustomer();
    if (!customer) return;

    const payload = {
      customerId: customer.id,
      currency: "USD",
      items: this.cart().map((item) => ({
        bookId: item.id,
        quantity: item.quantity,
        unitPriceCents: item.price_cents
      }))
    };

    this.http.post("/api/orders/orders", payload).subscribe({
      next: () => {
        this.cart.set([]);
        this.message.set("Order placed. Downstream notification and reporting consumers will process the event.");
        this.loadReports();
      },
      error: () => this.message.set("Order service could not place the order.")
    });
  }
}

bootstrapApplication(AppComponent, {
  providers: [provideHttpClient()]
}).catch((error) => console.error(error));
