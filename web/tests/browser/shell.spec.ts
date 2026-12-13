import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

const routes = [
  ["/", "Home"], ["/explore", "Explore"], ["/communities", "Communities"],
  ["/notifications", "Notifications"], ["/messages", "Messages"],
  ["/bookmarks", "Bookmarks"], ["/profile", "Profile"], ["/wallet", "Wallet"],
  ["/proofs", "Event Anchors & Proofs"],
  ["/settings", "Settings"], ["/trade", "Trade"], ["/perpetuals", "Perpetuals"],
  ["/predict", "Predict"], ["/leaderboard", "Leaderboard"],
] as const;

test("serves all shell routes, health, and honest missing data responses", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (process.env.KALKI_EXPECT_NO_DB === "1" && message.location().url.endsWith("/api/v1/feed") &&
      message.text().includes("503")) return;
    if (message.type() === "error") errors.push(message.text());
  });

  for (const [href, title] of routes) {
    await page.goto(href);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  }
  expect(errors).toEqual([]);

  for (const href of ["/u/unknown-profile", "/post/missing-publication"]) {
    const response = await page.goto(href);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "We couldn’t find that page" })).toBeVisible();
  }
  const health = await request.get("/api/health");
  expect(health.ok()).toBeTruthy();
  expect(await health.json()).toEqual({ status: "ok", service: "kalki-web" });
});

for (const width of [360, 390, 768, 1024, 1280, 1440, 1920]) {
  test("fits Home, Profile, and Wallet at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 960 });
    const screenshotPath = process.env.KALKI_SCREENSHOT_DIR;
    for (const [href, title] of [["/","Home"], ["/profile","Profile"], ["/wallet","Wallet"]]) {
      await page.goto(href);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (href === "/" && screenshotPath && (width === 390 || width === 1440)) {
        await mkdir(screenshotPath, { recursive: true });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(screenshotPath, width === 390 ? "kalki-mobile.png" : "kalki-desktop.png"), animations: "disabled" });
      }
    }
  });
}

test("supports keyboard navigation, feed tabs, and a persistent desktop theme", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  await page.getByRole("tab", { name: "Following" }).click();
  await expect(page.getByRole("heading", { name: "No posts from people you follow" })).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: "Trade Upcoming" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await nav.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("radio", { name: "Light" }).check();
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  await page.reload();
  await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("radio", { name: "System" }).check();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
});

test("opens and closes mobile navigation and keeps composer actions local", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const menu = page.getByRole("button", { name: "Open navigation" });
  await menu.click();
  await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Menu" })).not.toBeVisible();
  await expect(menu).toBeFocused();
  await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Create post" }).click();
  const textbox = page.getByRole("textbox", { name: "Create a post" });
  await expect(textbox).toBeFocused();
  await textbox.fill("A local draft");
  await page.getByRole("button", { name: "Insert emoji" }).click();
  await page.getByRole("button", { name: "👋" }).click();
  await expect(textbox).toHaveValue("A local draft👋");
  await page.locator('input[type="file"]').setInputFiles({
    name: "preview.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR7kAAAAASUVORK5CYII=", "base64"),
  });
  await expect(page.getByRole("img", { name: "Local preview of preview.png" })).toBeVisible();
  await page.reload();
  await expect(textbox).toHaveValue("A local draft👋");
  await expect(page.getByRole("img", { name: "Local preview of preview.png" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard draft" }).click();
  await expect(textbox).toHaveValue("");
});
