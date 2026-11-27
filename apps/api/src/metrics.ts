import client from "prom-client";
import type { RequestHandler } from "express";

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const httpRequests = new client.Counter({ name: "http_requests_total", help: "HTTP requests", labelNames: ["method", "route", "status"], registers: [registry] });
export const httpDuration = new client.Histogram({
  name: "http_request_duration_seconds", help: "HTTP request latency", labelNames: ["method", "route"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5], registers: [registry],
});
export const businessEvents = new client.Counter({ name: "business_events_total", help: "Business events (orders, payments, refunds...)", labelNames: ["event"], registers: [registry] });

/** Records request count + latency by route template (never by raw URL: bounded label cardinality). */
export const metricsMiddleware: RequestHandler = (req, res, next) => {
  const end = httpDuration.startTimer();
  res.on("finish", () => {
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : "unmatched";
    httpRequests.inc({ method: req.method, route, status: String(res.statusCode) });
    end({ method: req.method, route });
  });
  next();
};
