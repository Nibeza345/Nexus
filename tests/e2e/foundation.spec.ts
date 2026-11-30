import { expect, test } from "@playwright/test";

test.describe("foundation", () => {
  test("health endpoint reports a reachable database", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ status: "ok", database: "up" });
    expect(typeof body.latencyMs).toBe("number");
  });

  test("home page renders and shows live database status", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1, name: /everything your organization runs on/i }),
    ).toBeVisible();
    await expect(page.getByTestId("status-database")).toContainText(
      "Connected",
    );
  });

  test("theme choice applies and survives a reload", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const html = page.locator("html");
    await expect(html).not.toHaveClass(/dark/);

    await page.getByRole("button", { name: "Change theme" }).click();
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(html).toHaveClass(/dark/);

    await page.reload();
    await expect(html).toHaveClass(/dark/);
  });

  test("design system page renders its sections", async ({ page }) => {
    await page.goto("/design-system");
    for (const name of ["Colour", "Typography", "Buttons", "States"]) {
      await expect(page.getByRole("heading", { name })).toBeVisible();
    }
    await page.getByRole("button", { name: "Success toast" }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();
  });

  test("unknown routes show the not-found page", async ({ page }) => {
    // Below a known route. (A single unknown segment is an organization
    // address: see organizations.spec.ts for how that behaves.)
    const response = await page.goto("/design-system/this-route-does-not-exist");
    expect(response?.status()).toBe(404);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
  });
});
