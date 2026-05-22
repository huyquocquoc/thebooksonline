# The Books Online

Enterprise-style full stack reference system for an online bookstore using an event-driven microservices architecture and a relational information system.

## Architecture

```mermaid
flowchart LR
  Web[Web Client] --> Gateway[API Gateway]
  Gateway --> Catalog[Catalog Service]
  Gateway --> Orders[Order Service]
  Gateway --> Customers[Customer Service]
  Orders --> Postgres[(PostgreSQL)]
  Catalog --> Postgres
  Customers --> Postgres
  Orders --> Kafka[(Kafka)]
  Catalog --> Kafka
  Kafka --> Notifications[Notification Service]
  Kafka --> Reporting[Reporting Service]
```

## Services

- `api-gateway`: Public HTTP API and request routing.
- `catalog-service`: Books, authors, categories, stock views.
- `customer-service`: Customer profiles and account data.
- `order-service`: Order placement, order state, transactional writes.
- `payment-service`: Checkout authorization, payment state, payment integration events.
- `notification-service`: Event consumer for email/SMS style notifications.
- `reporting-service`: Event consumer that builds read-side reporting tables.
- `web-client`: Angular frontend that consumes the API gateway.

Each service owns its application logic. The relational database is split by schema so local development stays simple while preserving clear ownership boundaries.

## Event Flow

1. Client posts an order to `api-gateway`.
2. `order-service` writes the order and outbox event in one database transaction.
3. The outbox publisher emits `OrderPlaced` to Kafka.
4. `payment-service`, `notification-service`, and `reporting-service` consume the event independently.
5. Checkout calls `payment-service`, which publishes `PaymentAuthorized` or `PaymentFailed`.
6. `order-service` consumes payment events and updates order status.

## Stripe Checkout Integration

The payment service supports Stripe PaymentIntents when `STRIPE_SECRET_KEY` is configured. If the key is not configured, it falls back to a local sandbox simulator for development.

Create or retrieve a Stripe-backed PaymentIntent:

```http
POST /payments/payments/payment-intents
```

```json
{
  "orderId": "order-uuid",
  "customerId": "customer-uuid",
  "amountCents": 2599,
  "currency": "USD"
}
```

Confirm payment server-side with a Stripe PaymentMethod ID:

```http
POST /payments/payments/checkout
```

```json
{
  "orderId": "order-uuid",
  "customerId": "customer-uuid",
  "amountCents": 2599,
  "currency": "USD",
  "paymentMethod": {
    "type": "card",
    "stripePaymentMethodId": "pm_card_visa"
  }
}
```

Stripe webhooks should be forwarded to:

```http
POST /payments/payments/webhooks/stripe
```

For local development without Stripe credentials, use `"token": "declined"` to simulate a failed payment; any other token authorizes.

## Local Run

Prerequisites:

- Docker Desktop
- Node.js 20+

```bash
docker compose up -d postgres kafka zookeeper
npm install
npm run dev
```

Main URLs:

- Angular client: `http://localhost:4200`
- API gateway: `http://localhost:8080`
- Postgres: `localhost:5432`
- Kafka broker: `localhost:9092`

## Repository Layout

```text
apps/
  web-client/
  api-gateway/
  catalog-service/
  customer-service/
  payment-service/
  notification-service/
  order-service/
  reporting-service/
db/
  migrations/
docs/
packages/
  shared/
```

## Database Strategy

This starter uses PostgreSQL schemas to represent service-owned data:

- `catalog`
- `customers`
- `orders`
- `payments`
- `notifications`
- `reporting`

For production, move each schema to a separate physical database when independent scaling, operational isolation, or stricter ownership is required.

## Reliability Pattern

The `orders.outbox_events` table implements the transactional outbox pattern. Business data and integration events are committed together, then a publisher safely forwards pending events to Kafka.
