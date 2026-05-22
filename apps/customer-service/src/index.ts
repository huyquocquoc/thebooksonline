import express from "express";
import pg from "pg";

const app = express();
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5432/thebooksonline"
});

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "customer-service" });
});

app.post("/customers", async (req, res, next) => {
  try {
    const { email, fullName } = req.body;
    const result = await pool.query(
      "insert into customers.customers (email, full_name) values ($1, $2) returning id, email, full_name, status",
      [email, fullName]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

const port = Number(process.env.PORT ?? 8082);
app.listen(port, () => {
  console.log(`customer-service listening on ${port}`);
});
