# Architecture

## Architectural Style

The system is a full stack, event-driven microservices information system backed by a relational database. Synchronous APIs handle direct user workflows, while asynchronous events handle cross-service side effects, integration, and reporting.

## Service Boundaries

| Service | Owns | Exposes | Publishes | Consumes |
| --- | --- | --- | --- | --- |
| API Gateway | Public API composition | HTTP | None | None |
| Catalog | Books, authors, inventory view | HTTP | `BookUpdated` | None |
| Customers | Customer accounts | HTTP | `CustomerRegistered` | None |
| Orders | Orders and order items | HTTP | `OrderPlaced`, `OrderCancelled` | `PaymentAuthorized`, `PaymentFailed` |
| Payments | Payment transactions and authorization results | HTTP | `PaymentAuthorized`, `PaymentFailed` | `OrderPlaced` |
| Notifications | Notification logs | None | None | `OrderPlaced`, `CustomerRegistered` |
| Reporting | Read-side summaries | HTTP | None | `OrderPlaced`, `OrderCancelled` |

## Data Ownership

Each service owns its schema. Other services must not write into another service's tables. Cross-service state is shared through events or API calls, depending on consistency needs.

## Event Contracts

Events include:

- `eventId`
- `eventType`
- `occurredAt`
- `version`
- `payload`

Events are immutable after publication. New fields should be additive. Breaking changes require a new event version.

## Consistency

Order creation uses strong consistency inside the order service. Checkout authorization uses strong consistency inside the payment service. Order payment status, notifications, and reports are eventually consistent because they are derived from Kafka events.

## Checkout Payments

The checkout flow can be synchronous at the edge and asynchronous between services:

1. `order-service` creates an order and publishes `OrderPlaced`.
2. `payment-service` consumes `OrderPlaced` and creates a pending payment intent.
3. The client calls `POST /payments/payments/checkout` through the API gateway with card token details.
4. `payment-service` authorizes or declines the payment and writes a payment outbox event.
5. `order-service` consumes `PaymentAuthorized` or `PaymentFailed` and updates order status.

When `STRIPE_SECRET_KEY` is configured, `payment-service` uses Stripe PaymentIntents:

- `POST /payments/payment-intents` creates or retrieves the PaymentIntent and returns the client secret.
- `POST /payments/checkout` confirms the intent when a Stripe PaymentMethod ID is supplied.
- `POST /payments/webhooks/stripe` receives `payment_intent.succeeded` and `payment_intent.payment_failed` events and converts them into internal domain events.

The service keeps Stripe references in its own `payments.payment_transactions` table and only emits internal payment events to the rest of the system.

## Failure Handling

- The outbox table prevents lost events.
- Consumers must be idempotent using `eventId`.
- Failed events should be retried and then routed to a dead-letter topic after retry exhaustion.
