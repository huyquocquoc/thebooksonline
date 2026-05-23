import express from "express";
import pg from "pg";

const app = express();
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5438/thebooksonline"
});

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "catalog-service" });
});

app.get("/books", async (_req, res, next) => {
  try {
    const result = await pool.query("select id, isbn, title, price_cents, currency, stock_quantity from catalog.books order by title");
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

const port = Number(process.env.PORT ?? 8081);
app.listen(port, () => {
  console.log(`catalog-service listening on ${port}`);
});
