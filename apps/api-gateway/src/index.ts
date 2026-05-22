import express from "express";
import { createProxyMiddleware } from "http-proxy-middleware";

const app = express();

const services = {
  catalog: process.env.CATALOG_URL ?? "http://localhost:8081",
  customers: process.env.CUSTOMER_URL ?? "http://localhost:8082",
  orders: process.env.ORDER_URL ?? "http://localhost:8083",
  payments: process.env.PAYMENT_URL ?? "http://localhost:8084",
  reporting: process.env.REPORTING_URL ?? "http://localhost:8085"
};

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "api-gateway" });
});

app.use("/catalog", createProxyMiddleware({ target: services.catalog, changeOrigin: true, pathRewrite: { "^/catalog": "" } }));
app.use("/customers", createProxyMiddleware({ target: services.customers, changeOrigin: true, pathRewrite: { "^/customers": "" } }));
app.use("/orders", createProxyMiddleware({ target: services.orders, changeOrigin: true, pathRewrite: { "^/orders": "" } }));
app.use("/payments", createProxyMiddleware({ target: services.payments, changeOrigin: true, pathRewrite: { "^/payments": "" } }));
app.use("/reports", createProxyMiddleware({ target: services.reporting, changeOrigin: true, pathRewrite: { "^/reports": "" } }));

const port = Number(process.env.PORT ?? 8080);
app.listen(port, () => {
  console.log(`api-gateway listening on ${port}`);
});
