import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { bpsOf, shippingFor } from "../src/lib/money.js";

// Golden vectors are shared with apps/recommendation/tests/test_pricing.py: both engines must agree.
const vectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../docs/testing/pricing-vectors.json"), "utf8"));

describe("TS/Python money parity (shared golden vectors)", () => {
  for (const v of vectors.bps) it(`bps ${v.cents}@${v.bps} -> ${v.expect}`, () => expect(bpsOf(v.cents, v.bps)).toBe(v.expect));
  for (const v of vectors.quote.filter((q: { input: { promotions?: unknown[] } }) => !q.input.promotions)) {
    it(`shipping rule: ${v.name}`, () => expect(shippingFor(v.expect.subtotal_cents - v.expect.discount_cents)).toBe(v.expect.shipping_cents));
  }
});
