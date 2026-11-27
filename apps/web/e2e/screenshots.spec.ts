import { test, type Page } from "@playwright/test";
import path from "node:path";

// Evidence capture (run with: npx playwright test --project=screens). Screenshots land in /evidence.
const EV = path.resolve(__dirname, "../../../evidence");
const shot = (page: Page, folder: string, name: string) => page.screenshot({ path: path.join(EV, folder, `${name}.png`), fullPage: true });

async function login(page: Page, who: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(`${who}@marketsphere.test`);
  await page.getByLabel("Password").fill("Passw0rd!demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}
test.use({ viewport: { width: 1280, height: 900 } });
test.describe.configure({ mode: "serial" });

test("@screens storefront + customer journey", async ({ page }) => {
  const f = "assessment-01-storefront";
  await page.goto("/");
  await page.getByRole("heading", { name: /Discover products/ }).waitFor();
  await page.waitForTimeout(800);
  await shot(page, f, "01-home");
  await page.goto("/products?sort=price_asc");
  await page.getByRole("heading", { name: "Desk Lamp" }).waitFor();
  await shot(page, f, "02-search-filter-results");
  await page.getByRole("heading", { name: "Desk Lamp" }).click();
  await page.getByTestId("add-to-cart").waitFor();
  await shot(page, f, "03-product-detail");
  await login(page, "customer");
  await page.goto("/products?q=lamp");
  await page.getByRole("heading", { name: "Desk Lamp" }).click();
  await page.getByTestId("add-to-cart").click();
  await page.getByText("Added to cart").waitFor();
  await page.goto("/cart");
  await page.getByText("Order summary").waitFor();
  await shot(page, f, "04-cart");
  await page.getByRole("link", { name: "Proceed to checkout" }).click();
  await page.getByLabel("Full name").fill("Cora Customer");
  await page.getByLabel("Address line 1").fill("1 Test Street");
  await page.getByLabel("City").fill("Testville");
  await page.getByLabel("Postal code").fill("12345");
  await shot(page, f, "05-checkout");
  await page.getByTestId("place-order").click();
  await page.getByText(/Order placed!/).waitFor();
  await shot(page, f, "06-order-pending-payment");
  await page.getByTestId("pay-now").click();
  await page.getByText("Payment received (sandbox)").waitFor();
  await shot(page, f, "07-order-paid-tracking");
  await page.goto("/orders");
  await page.getByRole("heading", { name: "My orders" }).waitFor();
  await shot(page, f, "08-order-history");
  await page.goto("/account");
  await page.getByText("Notifications").first().waitFor();
  await shot(page, f, "09-account-notifications");
});

test("@screens seller portal", async ({ page }) => {
  const f = "assessment-01-storefront";
  await login(page, "seller2");
  for (const [url, name, wait] of [["/seller", "10-seller-dashboard", "Gross sales"], ["/seller/products", "11-seller-products", "Your products"], ["/seller/inventory", "12-seller-inventory", "Stock levels"], ["/seller/orders", "13-seller-orders", "Orders"], ["/seller/settlements", "14-seller-settlements", "Commissions"]] as const) {
    await page.goto(url);
    await page.getByText(wait).first().waitFor();
    await page.waitForTimeout(400);
    await shot(page, f, name);
  }
  await page.goto("/seller/products");
  await page.getByRole("link", { name: "Desk Lamp" }).first().click();
  await page.getByText("Variants / SKUs").waitFor();
  await shot(page, f, "15-seller-product-editor");
});

test("@screens warehouse, support, admin", async ({ page }) => {
  await login(page, "warehouse");
  await page.goto("/warehouse");
  await page.getByText("Pick, pack and ship").waitFor();
  await shot(page, "assessment-07-inventory-reservation", "01-warehouse-fulfillment-queue");
  await page.getByRole("tab", { name: "Stock & movements" }).click();
  await page.getByRole("tab", { name: "Active reservations" }).waitFor();
  await shot(page, "assessment-07-inventory-reservation", "02-warehouse-stock-levels");
  await page.getByRole("tab", { name: "Movement ledger" }).click();
  await page.waitForTimeout(600);
  await shot(page, "assessment-07-inventory-reservation", "03-stock-movement-ledger");
  await page.getByRole("button", { name: "Sign out" }).click();

  await login(page, "support");
  await page.goto("/support");
  await page.getByText("Support desk").waitFor();
  await shot(page, "assessment-01-storefront", "16-support-desk");
  await page.getByRole("button", { name: "Sign out" }).click();

  await login(page, "admin");
  await page.goto("/admin");
  await page.getByText("GMV (30d)").waitFor();
  await page.waitForTimeout(500);
  await shot(page, "assessment-01-storefront", "17-admin-overview");
  for (const [tab, name, folder] of [["Sellers", "18-admin-sellers", "assessment-01-storefront"], ["Orders", "19-admin-orders", "assessment-01-storefront"], ["Commissions & settlements", "20-admin-settlements", "assessment-01-storefront"], ["Audit log", "01-audit-log", "assessment-04-security"], ["System", "21-admin-system", "assessment-01-storefront"]] as const) {
    await page.getByRole("tab", { name: tab }).click();
    await page.waitForTimeout(700);
    await shot(page, folder, name);
  }
});

test("@screens authorization denial + API docs", async ({ page }) => {
  await login(page, "customer");
  await page.goto("/admin");
  await page.getByText("You don't have access to this area").waitFor();
  await shot(page, "assessment-04-security", "02-customer-denied-admin-area");
  await page.goto("http://localhost:4410/api/docs/");
  await page.getByText("MarketSphere API").first().waitFor();
  await page.waitForTimeout(800);
  await shot(page, "assessment-13-api-documentation", "01-swagger-ui");
});
