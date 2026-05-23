import { Kafka } from "kafkajs";
import pg from "pg";
import { topics, type OrderPlacedEvent } from "@thebooksonline/shared";

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5438/thebooksonline"
});

const kafka = new Kafka({
  clientId: "notification-service",
  brokers: [process.env.KAFKA_BROKER ?? "localhost:9092"]
});

const consumer = kafka.consumer({ groupId: "notification-service" });

await consumer.connect();
await consumer.subscribe({ topic: topics.orders, fromBeginning: false });

await consumer.run({
  eachMessage: async ({ message }) => {
    if (!message.value) return;

    const event = JSON.parse(message.value.toString()) as OrderPlacedEvent;
    if (event.eventType !== "OrderPlaced") return;

    await pool.query(
      "insert into notifications.notification_log (event_id, channel, recipient, status) values ($1, $2, $3, $4) on conflict (event_id) do nothing",
      [event.eventId, "email", event.payload.customerId, "queued"]
    );
  }
});

console.log("notification-service consuming order events");
