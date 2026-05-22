Integrated Stripe payment-method logic into the backend payment service.

Changed:
- Added Stripe SDK to [apps/payment-service/package.json](C:/Users/Huy/Documents/thebooksonline/apps/payment-service/package.json)
- Updated [payment-service](C:/Users/Huy/Documents/thebooksonline/apps/payment-service/src/index.ts) with:
  - `POST /payments/payment-intents`
  - `POST /payments/checkout`
  - `POST /payments/webhooks/stripe`
  - Stripe PaymentIntent creation/confirmation
  - Stripe webhook handling for succeeded/failed payments
  - local sandbox fallback when `STRIPE_SECRET_KEY` is unset
- Extended payment DB fields in [001_initial_schema.sql](C:/Users/Huy/Documents/thebooksonline/db/migrations/001_initial_schema.sql)
- Added [.env.example](C:/Users/Huy/Documents/thebooksonline/.env.example)
- Updated docs in [README.md](C:/Users/Huy/Documents/thebooksonline/README.md) and [architecture.md](C:/Users/Huy/Documents/thebooksonline/docs/architecture.md)

Stripe test example:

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

Verification:
- `npm install` completed.
- Full `npm run build` completed successfully.

References used:
- [Stripe PaymentIntents docs](https://docs.stripe.com/payments/payment-intents)
- [Stripe confirm PaymentIntent API](https://docs.stripe.com/api/payment_intents/confirm?lang=node)
- [Stripe accept a payment docs](https://docs.stripe.com/payments/accept-a-payment?api-integration=paymentintents&payment-ui=elements)