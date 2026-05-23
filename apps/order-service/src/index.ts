import crypto from "node:crypto";
import express from "express";
import { Kafka } from "kafkajs";
import pg from "pg";
import { topics, type OrderPlacedEvent, type PaymentEvent } from "@thebooksonline/shared";

const app = express();
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5438/thebooksonline"
});
const kafka = new Kafka({
  clientId: "order-service",
  brokers: [process.env.KAFKA_BROKER ?? "localhost:9092"]
});
const producer = kafka.producer();
const consumer = kafka.consumer({ groupId: "order-service" });

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "order-service" });
});

app.post("/orders", async (req, res, next) => {
  const client = await pool.connect();

  try {
    const { customerId, items, currency = "USD" } = req.body;
    const totalCents = items.reduce((sum: number, item: { quantity: number; unitPriceCents: number }) => {
      return sum + item.quantity * item.unitPriceCents;
    }, 0);

    await client.query("begin");

    const order = await client.query(
      "insert into orders.orders (customer_id, total_cents, currency) values ($1, $2, $3) returning id, customer_id, status, total_cents, currency, created_at",
      [customerId, totalCents, currency]
    );

    const orderId = order.rows[0].id as string;

    for (const item of items) {
      await client.query(
        "insert into orders.order_items (order_id, book_id, quantity, unit_price_cents) values ($1, $2, $3, $4)",
        [orderId, item.bookId, item.quantity, item.unitPriceCents]
      );
    }

    const event: OrderPlacedEvent = {
      eventId: crypto.randomUUID(),
      eventType: "OrderPlaced",
      occurredAt: new Date().toISOString(),
      version: 1,
      payload: {
        orderId,
        customerId,
        totalCents,
        currency,
        items
      }
    };

    await client.query(
      "insert into orders.outbox_events (aggregate_type, aggregate_id, event_type, payload) values ($1, $2, $3, $4)",
      ["Order", orderId, event.eventType, event]
    );

    await client.query("commit");
    res.status(201).json(order.rows[0]);
  } catch (error) {
    await client.query("rollback");
    next(error);
  } finally {
    client.release();
  }
});

const port = Number(process.env.PORT ?? 8083);
app.listen(port, async () => {
  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: topics.payments, fromBeginning: false });
  await consumer.run({
    eachMessage: async ({ message }) => {
      if (!message.value) return;

      const event = JSON.parse(message.value.toString()) as PaymentEvent;
      if (event.eventType === "PaymentAuthorized") {
        await pool.query("update orders.orders set status = $1 where id = $2", ["paid", event.payload.orderId]);
      }

      if (event.eventType === "PaymentFailed") {
        await pool.query("update orders.orders set status = $1 where id = $2", ["payment_failed", event.payload.orderId]);
      }
    }
  });
  setInterval(publishOutboxBatch, 3000);
  console.log(`order-service listening on ${port}`);
});

async function publishOutboxBatch() {
  const client = await pool.connect();

  try {
    const pending = await client.query(
      `select id, aggregate_id, payload
       from orders.outbox_events
       where published_at is null
       order by occurred_at
       limit 25`
    );

    for (const row of pending.rows) {
      await producer.send({
        topic: topics.orders,
        messages: [
          {
            key: row.aggregate_id,
            value: JSON.stringify(row.payload)
          }
        ]
      });

      await client.query("update orders.outbox_events set published_at = now() where id = $1", [row.id]);
    }
  } catch (error) {
    console.error("failed to publish outbox batch", error);
  } finally {
    client.release();
  }
}
