/** Generates docs/api/openapi.json and the Postman collection from the same endpoint table the API serves. */
import fs from "node:fs";
import path from "node:path";
import { buildSpec, endpoints } from "../apps/api/src/docs/spec.js";

const out = path.resolve(import.meta.dirname, "../docs/api");
fs.mkdirSync(out, { recursive: true });
const spec = buildSpec();
fs.writeFileSync(path.join(out, "openapi.json"), JSON.stringify(spec, null, 2));

const SAVE_TOKENS = [
  "const r = pm.response.json();",
  "if (r && r.data && r.data.accessToken) {",
  "  pm.collectionVariables.set('accessToken', r.data.accessToken);",
  "  pm.collectionVariables.set('refreshToken', r.data.refreshToken);",
  "}",
];
const folders = new Map<string, unknown[]>();
for (const e of endpoints) {
  const url = e.path.replace(/\{(\w+)\}/g, "{{$1}}");
  const headers: { key: string; value: string }[] = [];
  if (e.body !== undefined) headers.push({ key: "Content-Type", value: "application/json" });
  for (const h of e.headers ?? []) if (h.startsWith("Idempotency-Key")) headers.push({ key: "Idempotency-Key", value: "{{$guid}}" });
  if (e.auth === "signature") headers.push({ key: "X-Signature", value: "t=<unix>,v1=<hmac-sha256 of '<t>.<raw body>' with WEBHOOK_SECRET>" });
  const item: Record<string, unknown> = {
    name: `${e.method.toUpperCase()} ${e.path} — ${e.summary.slice(0, 60)}`,
    request: {
      method: e.method.toUpperCase(),
      header: headers,
      ...(e.auth === "bearer" ? { auth: { type: "bearer", bearer: [{ key: "token", value: "{{accessToken}}", type: "string" }] } } : { auth: { type: "noauth" } }),
      url: { raw: `{{baseUrl}}${url}`, host: ["{{baseUrl}}"], path: url.split("/").filter(Boolean), query: (e.query ?? []).map((q) => ({ key: q.split(" ")[0], value: "", disabled: true })) },
      description: `${e.summary}\n\nAuth: ${e.auth}${e.roles ? `\nRoles: ${e.roles}` : ""}`,
      ...(e.body !== undefined ? { body: { mode: "raw", raw: JSON.stringify(e.body, null, 2), options: { raw: { language: "json" } } } } : {}),
    },
    response: e.res === undefined ? [] : [{ name: `${e.status ?? 200} example`, originalRequest: {}, status: "OK", code: e.status ?? 200, header: [{ key: "Content-Type", value: "application/json" }], body: JSON.stringify(e.res, null, 2) }],
    event: [] as unknown[],
  };
  if (["/auth/login", "/auth/register", "/auth/refresh"].includes(e.path)) (item.event as unknown[]).push({ listen: "test", script: { type: "text/javascript", exec: SAVE_TOKENS } });
  (item.event as unknown[]).push({ listen: "test", script: { type: "text/javascript", exec: [`pm.test('status is ${e.status ?? 200}${e.errors?.length ? " (or a documented error)" : ""}', () => pm.expect([${[e.status ?? 200, ...(e.errors ?? [])].join(",")}]).to.include(pm.response.code));`] } });
  (folders.get(e.tag) ?? folders.set(e.tag, []).get(e.tag)!).push(item);
}
const collection = {
  info: { name: "MarketSphere API", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json", description: "Generated from the OpenAPI endpoint table. Run Auth → Login first; it stores {{accessToken}}. Payments/shipping are sandbox mocks." },
  variable: [
    { key: "baseUrl", value: "http://localhost:4410/api/v1" }, { key: "accessToken", value: "" }, { key: "refreshToken", value: "" },
    ...["id", "itemId", "slug", "key"].map((k) => ({ key: k, value: "11111111-1111-4111-8111-111111111111" })),
  ],
  item: [...folders].map(([name, items]) => ({ name, item: items })),
};
fs.writeFileSync(path.join(out, "marketsphere.postman_collection.json"), JSON.stringify(collection, null, 2));
console.log(`openapi.json: ${Object.keys(spec.paths).length} paths; postman: ${endpoints.length} requests in ${folders.size} folders`);
