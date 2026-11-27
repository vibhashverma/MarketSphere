import { test, expect, type Page } from "@playwright/test";

const PW = "Passw0rd!demo";
async function login(page: Page, who: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(`${who}@marketsphere.test`);
  await page.getByLabel("Password").fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}
const uniqueEmail = () => `e2e${Date.now()}${Math.floor(Math.random() * 1000)}@marketsphere.test`;

test.describe.configure({ mode: "serial" });

test("storefront is browsable anonymously: search, filter and product detail", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Discover products/ })).toBeVisible();
  await page.getByPlaceholder(/Search for/).fill("lamp");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=lamp/);
  await expect(page.getByRole("heading", { name: "Desk Lamp" })).toBeVisible();
  await page.getByRole("heading", { name: "Desk Lamp" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Desk Lamp" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in to buy" })).toBeVisible();
  // empty state
  await page.goto("/products?q=zzzzzz-nothing");
  await expect(page.getByText("No products match your filters")).toBeVisible();
});

test("validation + failure paths: bad login, short password registration", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("customer@marketsphere.test");
  await page.getByLabel("Password").fill("WrongPassword1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Invalid email or password" })).toBeVisible();
  await page.goto("/register");
  await page.getByLabel("Full name").fill("X");
  await page.getByLabel("Email").fill("not-an-email");
  await page.getByLabel("Password").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Enter your name")).toBeVisible();
  await expect(page.getByText("Enter a valid email")).toBeVisible();
  await expect(page.getByText("At least 8 characters").first()).toBeVisible();
});

test("authorization: customers cannot see staff areas; anonymous users are redirected to login", async ({ page }) => {
  await page.goto("/cart");
  await expect(page).toHaveURL(/\/login\?next=%2Fcart/);
  await login(page, "customer");
  await expect(page.getByRole("link", { name: /^Cart/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
  await page.goto("/admin");
  await expect(page.getByText("You don't have access to this area")).toBeVisible();
  await page.goto("/seller");
  await expect(page.getByText("You don't have access to this area")).toBeVisible();
});

test("customer journey: register -> add to cart -> checkout -> pay (sandbox) -> order paid", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Full name").fill("Eddie E2E");
  await page.getByLabel("Email").fill(uniqueEmail());
  await page.getByLabel("Password").fill("E2e-Passw0rd!");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("link", { name: /^Cart/ })).toBeVisible();

  await page.goto("/products?q=lamp");
  await page.getByRole("heading", { name: "Desk Lamp" }).click();
  await page.getByTestId("add-to-cart").click();
  await expect(page.getByText("Added to cart")).toBeVisible();

  await page.goto("/cart");
  await expect(page.getByText("Desk Lamp", { exact: true })).toBeVisible();
  await page.getByLabel("Discount code").fill("WELCOME10");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("Discount (WELCOME10)")).toBeVisible();
  await page.getByRole("link", { name: "Proceed to checkout" }).click();

  // client-side validation first
  await page.getByTestId("place-order").click();
  await expect(page.getByText("Enter the recipient name")).toBeVisible();
  await page.getByLabel("Full name").fill("Eddie E2E");
  await page.getByLabel("Address line 1").fill("1 Test Street");
  await page.getByLabel("City").fill("Testville");
  await page.getByLabel("Postal code").fill("12345");
  await page.getByTestId("place-order").click();

  await expect(page.getByText(/Order placed!/)).toBeVisible();
  await expect(page.getByText("Pending Payment").first()).toBeVisible();
  await page.getByTestId("pay-now").click();
  await expect(page.getByText("Payment received (sandbox)")).toBeVisible();
  await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Not shipped yet.")).toBeVisible();
});

test("seller fulfils the order; admin sees it in the dashboard", async ({ page }) => {
  await login(page, "seller2"); // Cozy Living sells the Desk Lamp
  await expect(page).toHaveURL(/\/seller/);
  await page.goto("/seller/orders");
  const first = page.getByRole("button", { name: /MS-/ }).first();
  await expect(first).toBeVisible();
  await first.click();
  await page.getByRole("button", { name: "Pack" }).first().click();
  await expect(page.getByText("Marked as packed")).toBeVisible();
  await page.getByRole("spinbutton", { name: /Quantity to ship/ }).first().fill("1");
  await page.getByRole("button", { name: "Create shipment" }).click();
  await expect(page.getByText("Shipment created (sandbox label)")).toBeVisible();
  await expect(page.getByText(/SBX/)).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await login(page, "admin");
  await page.goto("/admin");
  await expect(page.getByText("GMV (30d)")).toBeVisible();
  await page.getByRole("tab", { name: "Audit log" }).click();
  await expect(page.getByText("shipment.created").first()).toBeVisible();
});

test("catalog stays usable on a phone viewport @mobile", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Toggle menu" })).toBeVisible();
  await page.getByRole("button", { name: "Toggle menu" }).click();
  await expect(page.getByRole("link", { name: "Shop" })).toBeVisible();
  await page.goto("/products");
  await expect(page.getByRole("heading", { name: "Desk Lamp" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});
