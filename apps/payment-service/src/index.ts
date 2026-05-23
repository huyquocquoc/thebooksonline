import crypto from "node:crypto";
import express from "express";
import { Kafka } from "kafkajs";
import pg from "pg";
import Stripe from "stripe";
import {
  topics,
  type OrderPlacedEvent,
  type PaymentAuthorizedEvent,
  type PaymentFailedEvent
} from "@thebooksonline/shared";

type CheckoutRequest = {
  orderId: string;
  customerId: string;
  amountCents: number;
  currency?: string;
  paymentMethod: {
    type: "card";
    token?: string;
    stripePaymentMethodId?: string;
    last4?: string;
  };
  idempotencyKey?: string;
};

type CreatePaymentIntentRequest = {
  orderId: string;
  customerId: string;
  amountCents: number;
  currency?: string;
  idempotencyKey?: string;
};

const app = express();
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5438/thebooksonline"
});
const kafka = new Kafka({
  clientId: "payment-service",
  brokers: [process.env.KAFKA_BROKER ?? "localhost:9092"]
});
const producer = kafka.producer();
const consumer = kafka.consumer({ groupId: "payment-service" });
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

app.post("/payments/webhooks/stripe", express.raw({ type: "application/json" }), async (req, res, next) => {
  try {
    const signature = req.header("stripe-signature");
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const event = signature && webhookSecret
      ? Stripe.webhooks.constructEvent(req.body, signature, webhookSecret)
      : JSON.parse(req.body.toString()) as Stripe.Event;

    await handleStripeWebhook(event);
    res.json({ received: true });
  } catch (error) {
    next(error);
  }
});

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "payment-service" });
});

app.post("/payments/checkout", async (req, res, next) => {
  try {
    const checkout = req.body as CheckoutRequest;
    const payment = await authorizePayment(checkout);
    const status = payment.status === "authorized" || payment.status === "requires_action" ? 201 : 402;
    res.status(status).json(payment);
  } catch (error) {
    next(error);
  }
});

app.post("/payments/payment-intents", async (req, res, next) => {
  try {
    const paymentIntent = await createPaymentIntent(req.body as CreatePaymentIntentRequest);
    res.status(201).json(paymentIntent);
  } catch (error) {
    next(error);
  }
});

app.get("/payments/order/:orderId", async (req, res, next) => {
  try {
    const result = await pool.query(
      `select id, order_id, customer_id, amount_cents, currency, payment_method,
              provider_reference, stripe_payment_intent_id, status, failure_reason,
              created_at, updated_at
       from payments.payment_transactions
       where order_id = $1
       order by created_at desc`,
      [req.params.orderId]
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

const port = Number(process.env.PORT ?? 8084);
app.listen(port, async () => {
  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: topics.orders, fromBeginning: false });
  await consumer.run({
    eachMessage: async ({ message }) => {
      if (!message.value) return;

      const event = JSON.parse(message.value.toString()) as OrderPlacedEvent;
      if (event.eventType !== "OrderPlaced") return;

      await createPendingPaymentIntent(event);
    }
  });

  setInterval(publishOutboxBatch, 3000);
  console.log(`payment-service listening on ${port}`);
});

async function createPendingPaymentIntent(event: OrderPlacedEvent) {
  await pool.query(
    `insert into payments.payment_transactions
       (order_id, customer_id, amount_cents, currency, payment_method, status, idempotency_key)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (idempotency_key) do nothing`,
    [
      event.payload.orderId,
      event.payload.customerId,
      event.payload.totalCents,
      event.payload.currency,
      "card",
      "pending",
      `order-placed:${event.payload.orderId}`
    ]
  );
}

async function createPaymentIntent(request: CreatePaymentIntentRequest) {
  const idempotencyKey = request.idempotencyKey ?? `order-placed:${request.orderId}`;
  const existing = await pool.query(
    `select id, order_id, customer_id, amount_cents, currency, payment_method,
            provider_reference, stripe_payment_intent_id, stripe_client_secret,
            status, failure_reason, created_at, updated_at
     from payments.payment_transactions
     where idempotency_key = $1`,
    [idempotencyKey]
  );

  if (existing.rowCount && existing.rows[0].stripe_client_secret) {
    return existing.rows[0];
  }

  if (!stripe) {
    return upsertPaymentIntentRecord({
      ...request,
      idempotencyKey,
      providerReference: `sandbox_intent_${crypto.randomUUID()}`,
      stripePaymentIntentId: null,
      stripeClientSecret: `sandbox_secret_${crypto.randomUUID()}`,
      status: "requires_payment_method",
      paymentMethod: "card"
    });
  }

  const intent = await stripe.paymentIntents.create(
    {
      amount: request.amountCents,
      currency: request.currency ?? "usd",
      payment_method_types: ["card"],
      metadata: {
        orderId: request.orderId,
        customerId: request.customerId
      }
    },
    { idempotencyKey }
  );

  return upsertPaymentIntentRecord({
    ...request,
    idempotencyKey,
    providerReference: intent.id,
    stripePaymentIntentId: intent.id,
    stripeClientSecret: intent.client_secret,
    status: mapStripeIntentStatus(intent.status),
    paymentMethod: "card"
  });
}

async function authorizePayment(checkout: CheckoutRequest) {
  const client = await pool.connect();

  try {
    const idempotencyKey = checkout.idempotencyKey ?? `order-placed:${checkout.orderId}`;
    const existing = await client.query(
      `select id, order_id, customer_id, amount_cents, currency, payment_method,
              provider_reference, stripe_payment_intent_id, stripe_client_secret,
              status, failure_reason, created_at, updated_at
       from payments.payment_transactions
       where idempotency_key = $1`,
      [idempotencyKey]
    );

    if (existing.rowCount && existing.rows[0].status !== "pending") {
      return existing.rows[0];
    }

    const stripeResult = await confirmWithStripeIfConfigured(checkout, existing.rows[0]);
    const approved = stripeResult.status === "authorized";
    const requiresAction = stripeResult.status === "requires_action";
    const status = stripeResult.status;
    const providerReference = stripeResult.providerReference;
    const failureReason = stripeResult.failureReason;

    await client.query("begin");

    const payment = existing.rowCount
      ? await client.query(
        `update payments.payment_transactions
         set amount_cents = $2,
             currency = $3,
             payment_method = $4,
             provider_reference = $5,
             stripe_payment_intent_id = $6,
             stripe_client_secret = $7,
             status = $8,
             failure_reason = $9,
             updated_at = now()
         where id = $1
         returning id, order_id, customer_id, amount_cents, currency, payment_method,
                   provider_reference, stripe_payment_intent_id, stripe_client_secret,
                   status, failure_reason, created_at, updated_at`,
        [
          existing.rows[0].id,
          checkout.amountCents,
          checkout.currency ?? "USD",
          checkout.paymentMethod.type,
          providerReference,
          stripeResult.stripePaymentIntentId,
          stripeResult.stripeClientSecret,
          status,
          failureReason
        ]
      )
      : await client.query(
        `insert into payments.payment_transactions
           (order_id, customer_id, amount_cents, currency, payment_method, provider_reference,
            stripe_payment_intent_id, stripe_client_secret, status, failure_reason, idempotency_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         returning id, order_id, customer_id, amount_cents, currency, payment_method,
                   provider_reference, stripe_payment_intent_id, stripe_client_secret,
                   status, failure_reason, created_at, updated_at`,
        [
          checkout.orderId,
          checkout.customerId,
          checkout.amountCents,
          checkout.currency ?? "USD",
          checkout.paymentMethod.type,
          providerReference,
          stripeResult.stripePaymentIntentId,
          stripeResult.stripeClientSecret,
          status,
          failureReason,
          idempotencyKey
        ]
      );

    const row = payment.rows[0];
    if (!requiresAction) {
      const event = approved
        ? buildPaymentAuthorizedEvent(row)
        : buildPaymentFailedEvent(row, failureReason ?? "payment_failed");

      await client.query(
        "insert into payments.outbox_events (aggregate_type, aggregate_id, event_type, payload) values ($1, $2, $3, $4)",
        ["Payment", row.id, event.eventType, event]
      );
    }

    await client.query("commit");
    return row;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function confirmWithStripeIfConfigured(checkout: CheckoutRequest, existing?: Record<string, string | number | null>) {
  if (!stripe) {
    const approved = checkout.paymentMethod.token !== "declined";
    return {
      status: approved ? "authorized" : "failed",
      providerReference: approved ? `sandbox_${crypto.randomUUID()}` : null,
      stripePaymentIntentId: existing?.stripe_payment_intent_id ?? null,
      stripeClientSecret: existing?.stripe_client_secret ?? null,
      failureReason: approved ? null : "payment_method_declined"
    };
  }

  if (!checkout.paymentMethod.stripePaymentMethodId) {
    return {
      status: "failed",
      providerReference: existing?.provider_reference ?? null,
      stripePaymentIntentId: existing?.stripe_payment_intent_id ?? null,
      stripeClientSecret: existing?.stripe_client_secret ?? null,
      failureReason: "stripe_payment_method_required"
    };
  }

  const intent = existing?.stripe_payment_intent_id
    ? await stripe.paymentIntents.confirm(String(existing.stripe_payment_intent_id), {
      payment_method: checkout.paymentMethod.stripePaymentMethodId
    })
    : await stripe.paymentIntents.create({
      amount: checkout.amountCents,
      currency: checkout.currency ?? "usd",
      payment_method: checkout.paymentMethod.stripePaymentMethodId,
      payment_method_types: ["card"],
      confirm: true,
      metadata: {
        orderId: checkout.orderId,
        customerId: checkout.customerId
      }
    });

  const status = mapStripeIntentStatus(intent.status);
  return {
    status,
    providerReference: intent.id,
    stripePaymentIntentId: intent.id,
    stripeClientSecret: intent.client_secret,
    failureReason: status === "failed" ? intent.last_payment_error?.message ?? "stripe_payment_failed" : null
  };
}

async function upsertPaymentIntentRecord(input: CreatePaymentIntentRequest & {
  idempotencyKey: string;
  providerReference: string | null;
  stripePaymentIntentId: string | null;
  stripeClientSecret: string | null;
  status: string;
  paymentMethod: string;
}) {
  const result = await pool.query(
    `insert into payments.payment_transactions
       (order_id, customer_id, amount_cents, currency, payment_method, provider_reference,
        stripe_payment_intent_id, stripe_client_secret, status, idempotency_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (idempotency_key)
     do update set stripe_payment_intent_id = excluded.stripe_payment_intent_id,
                   stripe_client_secret = excluded.stripe_client_secret,
                   provider_reference = excluded.provider_reference,
                   status = excluded.status,
                   updated_at = now()
     returning id, order_id, customer_id, amount_cents, currency, payment_method,
               provider_reference, stripe_payment_intent_id, stripe_client_secret,
               status, failure_reason, created_at, updated_at`,
    [
      input.orderId,
      input.customerId,
      input.amountCents,
      input.currency ?? "USD",
      input.paymentMethod,
      input.providerReference,
      input.stripePaymentIntentId,
      input.stripeClientSecret,
      input.status,
      input.idempotencyKey
    ]
  );

  return result.rows[0];
}

function mapStripeIntentStatus(status: Stripe.PaymentIntent.Status) {
  if (status === "succeeded" || status === "requires_capture") return "authorized";
  if (status === "requires_action" || status === "processing") return "requires_action";
  if (status === "canceled" || status === "requires_payment_method") return "failed";
  return "requires_payment_method";
}

async function handleStripeWebhook(event: Stripe.Event) {
  if (event.type !== "payment_intent.succeeded" && event.type !== "payment_intent.payment_failed") {
    return;
  }

  const intent = event.data.object as Stripe.PaymentIntent;
  const status = event.type === "payment_intent.succeeded" ? "authorized" : "failed";
  const failureReason = status === "failed" ? intent.last_payment_error?.message ?? "stripe_payment_failed" : null;
  const result = await pool.query(
    `update payments.payment_transactions
     set status = $2,
         failure_reason = $3,
         updated_at = now()
     where stripe_payment_intent_id = $1
     returning id, order_id, customer_id, amount_cents, currency, payment_method,
               provider_reference, stripe_payment_intent_id, stripe_client_secret,
               status, failure_reason, created_at, updated_at`,
    [intent.id, status, failureReason]
  );

  if (!result.rowCount) return;

  const row = result.rows[0];
  const domainEvent = status === "authorized"
    ? buildPaymentAuthorizedEvent(row)
    : buildPaymentFailedEvent(row, failureReason ?? "stripe_payment_failed");

  await pool.query(
    "insert into payments.outbox_events (aggregate_type, aggregate_id, event_type, payload) values ($1, $2, $3, $4)",
    ["Payment", row.id, domainEvent.eventType, domainEvent]
  );
}

function buildPaymentAuthorizedEvent(row: Record<string, string | number | null>): PaymentAuthorizedEvent {
  return {
    eventId: crypto.randomUUID(),
    eventType: "PaymentAuthorized",
    occurredAt: new Date().toISOString(),
    version: 1,
    payload: {
      paymentId: String(row.id),
      orderId: String(row.order_id),
      customerId: String(row.customer_id),
      amountCents: Number(row.amount_cents),
      currency: String(row.currency),
      providerReference: String(row.provider_reference)
    }
  };
}

function buildPaymentFailedEvent(row: Record<string, string | number | null>, reason: string): PaymentFailedEvent {
  return {
    eventId: crypto.randomUUID(),
    eventType: "PaymentFailed",
    occurredAt: new Date().toISOString(),
    version: 1,
    payload: {
      paymentId: String(row.id),
      orderId: String(row.order_id),
      customerId: String(row.customer_id),
      amountCents: Number(row.amount_cents),
      currency: String(row.currency),
      reason
    }
  };
}

async function publishOutboxBatch() {
  const client = await pool.connect();

  try {
    const pending = await client.query(
      `select id, aggregate_id, payload
       from payments.outbox_events
       where published_at is null
       order by occurred_at
       limit 25`
    );

    for (const row of pending.rows) {
      await producer.send({
        topic: topics.payments,
        messages: [
          {
            key: row.aggregate_id,
            value: JSON.stringify(row.payload)
          }
        ]
      });

      await client.query("update payments.outbox_events set published_at = now() where id = $1", [row.id]);
    }
  } catch (error) {
    console.error("failed to publish payment outbox batch", error);
  } finally {
    client.release();
  }
}
