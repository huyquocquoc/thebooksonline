export type DomainEvent<TPayload> = {
  eventId: string;
  eventType: string;
  occurredAt: string;
  version: number;
  payload: TPayload;
};

export type OrderPlacedPayload = {
  orderId: string;
  customerId: string;
  totalCents: number;
  currency: string;
  items: Array<{
    bookId: string;
    quantity: number;
    unitPriceCents: number;
  }>;
};

export type OrderPlacedEvent = DomainEvent<OrderPlacedPayload> & {
  eventType: "OrderPlaced";
  version: 1;
};

export type PaymentAuthorizedPayload = {
  paymentId: string;
  orderId: string;
  customerId: string;
  amountCents: number;
  currency: string;
  providerReference: string;
};

export type PaymentAuthorizedEvent = DomainEvent<PaymentAuthorizedPayload> & {
  eventType: "PaymentAuthorized";
  version: 1;
};

export type PaymentFailedPayload = {
  paymentId: string;
  orderId: string;
  customerId: string;
  amountCents: number;
  currency: string;
  reason: string;
};

export type PaymentFailedEvent = DomainEvent<PaymentFailedPayload> & {
  eventType: "PaymentFailed";
  version: 1;
};

export type PaymentEvent = PaymentAuthorizedEvent | PaymentFailedEvent;

export const topics = {
  orders: "orders.events",
  catalog: "catalog.events",
  customers: "customers.events",
  payments: "payments.events"
} as const;
