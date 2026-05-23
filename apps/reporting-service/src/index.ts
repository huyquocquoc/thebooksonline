import express from "express";
import { Kafka } from "kafkajs";
import pg from "pg";
import { topics, type OrderPlacedEvent } from "@thebooksonline/shared";

const app = express();
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5438/thebooksonline"
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "reporting-service" });
});

app.get("/daily-orders", async (_req, res, next) => {
  try {
    const result = await pool.query("select summary_date, order_count, revenue_cents from reporting.daily_order_summary order by summary_date desc");
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

const kafka = new Kafka({
  clientId: "reporting-service",
  brokers: [process.env.KAFKA_BROKER ?? "localhost:9092"]
});

const consumer = kafka.consumer({ groupId: "reporting-service" });

await consumer.connect();
await consumer.subscribe({ topic: topics.orders, fromBeginning: false });
await consumer.run({
  eachMessage: async ({ message }) => {
    if (!message.value) return;

    const event = JSON.parse(message.value.toString()) as OrderPlacedEvent;
    if (event.eventType !== "OrderPlaced") return;

    await pool.query(
      `insert into reporting.daily_order_summary (summary_date, order_count, revenue_cents)
       values (current_date, 1, $1)
       on conflict (summary_date)
       do update set order_count = reporting.daily_order_summary.order_count + 1,
                     revenue_cents = reporting.daily_order_summary.revenue_cents + excluded.revenue_cents`,
      [event.payload.totalCents]
    );
  }
});

const port = Number(process.env.PORT ?? 8085);
app.listen(port, () => {
  console.log(`reporting-service listening on ${port}`);
});
