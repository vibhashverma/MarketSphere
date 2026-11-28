import { test, type Page } from "@playwright/test";

// Demo walkthrough recording (run: npx playwright test --project=demo). Real stack, seeded SYNTHETIC data, sandbox payments.
test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(240_000);

const beat = (p: Page, ms = 1500) => p.waitForTimeout(ms);
async function banner(page: Page, text: string) {
  await page.evaluate((t) => {
    let el = document.getElementById("demo-banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "demo-banner";
      el.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;background:rgba(17,24,39,.92);color:#fff;font:600 18px system-ui;padding:12px 20px;text-align:center";
      document.body.appendChild(el);
    }
    el.textContent = t;
  }, text);
}
async function login(page: Page, who: string) {
  await page.goto("/login");
  await page.getByLabel("Email").pressSequentially(`${who}@marketsphere.test`, { delay: 40 });
  await page.getByLabel("Password").pressSequentially("Passw0rd!demo", { delay: 40 });
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}
const step = async (page: Page, text: string, ms = 1800) => { await banner(page, text); await beat(page, ms); };

test("@demo MarketSphere walkthrough", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("heading", { name: /Discover products/ }).waitFor();
  await step(page, "MarketSphere — multi-vendor marketplace (DEMO: synthetic data, sandbox payments)", 2500);

  await page.goto("/products?sort=price_asc");
  await page.getByRole("heading", { name: "Desk Lamp" }).waitFor();
  await step(page, "Customer: search, filter and sort the catalog");
  await page.getByRole("heading", { name: "Desk Lamp" }).click();
  await page.getByTestId("add-to-cart").waitFor();
  await step(page, "Product detail with variants and live availability");

  await login(page, "customer");
  await page.goto("/products?q=lamp");
  await page.getByRole("heading", { name: "Desk Lamp" }).click();
  await page.getByTestId("add-to-cart").click();
  await page.getByText("Added to cart").waitFor();
  await page.goto("/cart");
  await page.getByText("Order summary").waitFor();
  await step(page, "Cart with server-side pricing from the FastAPI engine");
  await page.getByRole("link", { name: "Proceed to checkout" }).click();
  await page.getByLabel("Full name").pressSequentially("Cora Customer", { delay: 40 });
  await page.getByLabel("Address line 1").pressSequentially("1 Test Street", { delay: 40 });
  await page.getByLabel("City").pressSequentially("Testville", { delay: 40 });
  await page.getByLabel("Postal code").pressSequentially("12345", { delay: 40 });
  await step(page, "Checkout: stock is reserved atomically (no overselling), idempotent submit");
  await page.getByTestId("place-order").click();
  await page.getByText(/Order placed!/).waitFor();
  await step(page, "Order placed — inventory reserved, awaiting payment");
  await page.getByTestId("pay-now").click();
  await page.getByText("Payment received (sandbox)").waitFor();
  await step(page, "Sandbox payment confirmed via signed, de-duplicated webhook path", 2500);

  await page.getByRole("button", { name: "Sign out" }).click();
  await login(page, "seller2");
  for (const [url, wait, text] of [["/seller", "Gross sales", "Seller portal: sales dashboard"], ["/seller/products", "Your products", "Seller: product catalog"], ["/seller/inventory", "Stock levels", "Seller: inventory"], ["/seller/settlements", "Commissions", "Seller: commissions & settlements"]] as const) {
    await page.goto(url);
    await page.getByText(wait).first().waitFor();
    await step(page, text);
  }
  await page.getByRole("button", { name: "Sign out" }).click();

  await login(page, "warehouse");
  await page.goto("/warehouse");
  await page.getByText("Pick, pack and ship").waitFor();
  await step(page, "Warehouse operator: pick / pack / ship queue");
  await page.getByRole("tab", { name: "Stock & movements" }).click();
  await step(page, "Stock levels and active reservations");
  await page.getByRole("tab", { name: "Movement ledger" }).click();
  await step(page, "Append-only stock movement ledger");
  await page.getByRole("button", { name: "Sign out" }).click();

  await login(page, "admin");
  await page.goto("/admin");
  await page.getByText("GMV (30d)").waitFor();
  await step(page, "Administrator: platform overview");
  for (const [tab, text] of [["Orders", "Admin: all orders"], ["Audit log", "Admin: immutable audit log"], ["System", "Admin: system health, job queue"]] as const) {
    await page.getByRole("tab", { name: tab }).click();
    await step(page, text);
  }
  await page.getByRole("button", { name: "Sign out" }).click();

  await login(page, "customer");
  await page.goto("/admin");
  await page.getByText("You don't have access to this area").waitFor();
  await step(page, "RBAC: a customer is denied the admin area");
  await page.goto("http://localhost:4410/api/docs/");
  await page.getByText("MarketSphere API").first().waitFor();
  await step(page, "OpenAPI / Swagger UI generated from a drift-tested endpoint table", 3000);
});
