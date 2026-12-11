import { expect, test, type Page } from "@playwright/test";
import { hex } from "@scure/base";
import { encode } from "cborg";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import type { WalletSession } from "@/lib/auth/contracts";
import type { AuthorizedDevice, DelegationClaims, PublicProfile, SignedEvent } from "@/lib/social-signing/contracts";
import { decodeSignedEvent, verifyDelegationCertificate, verifySocialEvent } from "@/lib/social-signing/verify";
import { initialProfile } from "../fixtures/social";
import { walletFixture } from "../fixtures/wallet";

const payment = walletFixture();
const stake = walletFixture("stake");
const alternate = walletFixture();
const mainnet = walletFixture("payment", 1);
const challengeId = "5ac995f2-3e6d-4f9a-804d-eef51d145124";
const message = "Sign in to Kalki\nBrowser fixture with exact UTF-8 · Kalki";

async function injectWallet(page: Page, options: { network?: number; decline?: boolean; rejectConnection?: boolean } = {}) {
  const network = options.network ?? 0;
  const nativeIdentifier = new Uint8Array(28).fill(17);
  const encoded = hex.encode(encode([5_123_456n, new Map([[nativeIdentifier, new Map([[new Uint8Array([65, 66]), 9007199254740999n]])]])]));
  const signed: string[] = [];
  const transactions: string[] = [];
  await page.exposeFunction("fixtureSignData", (raw: string, payload: string) => {
    const selected = [payment, stake, alternate].find((item) => hex.encode(item.bytes) === raw);
    if (!selected) throw new Error("Unexpected signing address in mock");
    signed.push(raw);
    return selected.proof(Buffer.from(payload, "hex").toString("utf8"));
  });
  await page.exposeFunction("fixtureTransaction", (action: string) => transactions.push(action));
  await page.addInitScript((input) => {
    const controls = { network: input.network, payment: input.payment, rewards: input.rewards, decline: input.decline };
    window.addEventListener("fixture-wallet-change", (event) => {
      Object.assign(controls, (event as CustomEvent).detail);
    });
    const bridge = window as typeof window & {
      fixtureSignData: (address: string, payload: string) => Promise<unknown>;
      fixtureTransaction: (action: string) => Promise<unknown>;
    };
    Object.defineProperty(window, "cardano", {
      value: {
        fixture: {
          name: "Fixture Wallet", icon: "fixture", apiVersion: "1.0.0",
          isEnabled: async () => true,
          enable: async () => {
            if (input.rejectConnection) throw { code: -3, info: "Fixture declines connection" };
            return {
              getNetworkId: async () => controls.network,
              getChangeAddress: async () => controls.payment,
              getRewardAddresses: async () => controls.rewards,
              getBalance: async () => input.encoded,
              signData: async (raw: string, payload: string) => {
                if (controls.decline) throw { code: 3, info: "Fixture declines signature" };
                return bridge.fixtureSignData(raw, payload);
              },
              signTx: async () => bridge.fixtureTransaction("signTx"),
              submitTx: async () => bridge.fixtureTransaction("submitTx"),
            };
          },
        },
      },
    });
  }, {
    network, encoded, decline: !!options.decline, rejectConnection: !!options.rejectConnection,
    payment: hex.encode((network === 0 ? payment : mainnet).bytes),
    rewards: network === 0 ? [hex.encode(stake.bytes)] : [],
  });
  return { signed, transactions };
}

async function mockAuth(page: Page, unavailable = false) {
  let session: WalletSession | null = null;
  let signer = stake.address;
  await page.route("**/api/auth/*", async (route) => {
    const endpoint = new URL(route.request().url()).pathname.split("/").at(-1);
    if (endpoint === "session") {
      await route.fulfill({ json: { session } });
      return;
    }
    if (endpoint === "logout") {
      session = null;
      await route.fulfill({ json: { session } });
      return;
    }
    if (endpoint === "challenge") {
      if (unavailable) {
        await route.fulfill({ status: 503, json: { error: { code: "AUTH_UNAVAILABLE", message: "Wallet sign-in is temporarily unavailable. Try again later." } } });
        return;
      }
      signer = route.request().postDataJSON().address;
      await route.fulfill({ status: 201, json: { challenge: {
        id: challengeId, address: signer, message, expiresAt: new Date(Date.now() + 300_000).toISOString(),
      } } });
      return;
    }
    const body = route.request().postDataJSON();
    const address = parseCardanoAddress(signer)!;
    expect(body.challengeId).toBe(challengeId);
    expect(verifyWalletSignature(body, message, address)).toBe(true);
    session = {
      verifiedAddress: signer, credentialType: address.kind, networkScope: "preprod", walletProvider: "fixture",
      expiresAt: new Date(Date.now() + 604_800_000).toISOString(),
    };
    await route.fulfill({ json: { session } });
  });
}

async function openWalletDialog(page: Page) {
  await page.goto("/wallet");
  await page.getByRole("main").getByRole("button", { name: "Connect wallet" }).click();
  return page.getByRole("dialog", { name: "Connect wallet" });
}

test("the credential-free application fails sign-in safely and keeps public health available", async ({ request }) => {
  test.skip(process.env.KALKI_EXPECT_NO_DB !== "1", "This check requires an intentionally unconfigured application.");
  const challenge = await request.post("/api/auth/challenge", {
    headers: { origin: "http://127.0.0.1:3012" }, data: { address: payment.address },
  });
  expect(challenge.status()).toBe(503);
  expect(await challenge.json()).toMatchObject({ error: { code: "AUTH_UNAVAILABLE" } });
  expect(challenge.headers()["set-cookie"]).toBeUndefined();
  expect((await request.get("/api/health")).ok()).toBe(true);
});

test("wallet discovery shows a useful empty state on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const dialog = await openWalletDialog(page);
  await expect(dialog.getByText("No compatible wallet extensions detected.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("main").getByRole("button", { name: "Connect wallet" })).toBeFocused();
});

test("connecting stays separate from signing in, restores the session, and signs out", async ({ page }) => {
  const { signed, transactions } = await injectWallet(page);
  await mockAuth(page);
  const dialog = await openWalletDialog(page);
  await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
  await expect(dialog.getByText("Testnet wallet connected")).toBeVisible();
  expect(signed).toHaveLength(0);
  await dialog.getByRole("button", { name: "Sign in to Kalki" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("Verified stake address")).toBeVisible();
  await expect(page.getByText("5.123456 ADA")).toBeVisible();
  await expect(page.getByText("9,007,199,254,740,999")).toBeVisible();
  expect(signed).toEqual([hex.encode(stake.bytes)]);
  expect(transactions).toEqual([]);

  const screenshots = process.env.KALKI_SCREENSHOT_DIR;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: path.join(screenshots, "kalki-wallet-part03.png"), animations: "disabled" });
  }

  await page.reload();
  await expect(page.getByText("Verified stake address")).toBeVisible();
  await expect(page.getByText("Disconnected", { exact: true })).toBeVisible();
  expect(signed).toHaveLength(1);
  await page.getByRole("complementary", { name: "Kalki" }).getByRole("button", { name: "Wallet account" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByText("Verified stake address")).not.toBeVisible();
});

test("wrong network and wallet connection rejection are clear", async ({ page, context }) => {
  const declinedPage = await context.newPage();
  await injectWallet(declinedPage, { rejectConnection: true });
  const declined = await openWalletDialog(declinedPage);
  await declined.getByRole("button", { name: "Fixture Wallet" }).click();
  await expect(declined.getByText("Wallet connection was declined.")).toBeVisible();
  await declinedPage.close();

  const { signed } = await injectWallet(page, { network: 1 });
  const dialog = await openWalletDialog(page);
  await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
  await expect(dialog.getByText(/wallet reports Mainnet/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Sign in to Kalki" })).toHaveCount(0);
  expect(signed).toHaveLength(0);
});

test("signature rejection and database unavailability do not create a session", async ({ page, context }) => {
  const unavailable = await context.newPage();
  await injectWallet(unavailable);
  await mockAuth(unavailable, true);
  const unavailableDialog = await openWalletDialog(unavailable);
  await unavailableDialog.getByRole("button", { name: "Fixture Wallet" }).click();
  await unavailableDialog.getByRole("button", { name: "Sign in to Kalki" }).click();
  await expect(unavailableDialog.getByText(/Wallet sign-in is temporarily unavailable/)).toBeVisible();
  await unavailable.close();

  await injectWallet(page, { decline: true });
  await mockAuth(page);
  const dialog = await openWalletDialog(page);
  await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
  await dialog.getByRole("button", { name: "Sign in to Kalki" }).click();
  await expect(dialog.getByText("The wallet signature was declined.")).toBeVisible();
  await expect(page.getByText("Verified stake address")).toHaveCount(0);
});

test("an account change shows an identity mismatch and disconnect preserves authentication", async ({ page }) => {
  await injectWallet(page);
  await mockAuth(page);
  const dialog = await openWalletDialog(page);
  await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
  await dialog.getByRole("button", { name: "Sign in to Kalki" }).click();
  await expect(dialog).not.toBeVisible();
  await page.evaluate((address) => {
    window.dispatchEvent(new CustomEvent("fixture-wallet-change", { detail: { payment: address, rewards: [] } }));
  }, hex.encode(alternate.bytes));
  await page.getByRole("button", { name: "Refresh balance" }).click();
  await expect(page.getByText(/differs from your signed-in account/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with this wallet" })).toBeVisible();
  await page.getByRole("button", { name: "Disconnect wallet" }).click();
  await expect(page.getByText("Disconnected", { exact: true })).toBeVisible();
  await expect(page.getByText("Verified stake address")).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByText("Verified stake address")).not.toBeVisible();
});

test("profile write endpoints enforce origin and require wallet authentication", async ({ request }) => {
  expect((await request.get("/api/v1/me/profile")).status()).toBe(401);
  expect((await request.get("/api/v1/delegations")).status()).toBe(401);
  expect((await request.post("/api/v1/events", {
    headers: { origin: "https://elsewhere.example" }, data: {},
  })).status()).toBe(403);
  expect((await request.post("/api/v1/me/profile", {
    headers: { origin: "http://127.0.0.1:3012" }, data: {},
  })).status()).toBe(401);
});

async function signInToProfile(page: Page) {
  await page.goto("/profile");
  await page.getByRole("main").getByRole("button", { name: "Connect wallet" }).click();
  const dialog = page.getByRole("dialog", { name: "Connect wallet" });
  await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
  await dialog.getByRole("button", { name: "Sign in to Kalki" }).click();
  await expect(dialog).not.toBeVisible();
}

test("onboards, signs profile edits with a non-extractable key, recovers a retry, and rotates and revokes", async ({ page }) => {
  const { signed, transactions } = await injectWallet(page);
  await mockAuth(page);
  const actor = randomUUID();
  const origin = "http://127.0.0.1:3012";
  let profile: PublicProfile | null = null;
  let device: AuthorizedDevice | null = null;
  let claims: DelegationClaims;
  let candidateId: string;
  let label: string;
  const issued: string[] = [];
  const submitted: SignedEvent[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (pathname.endsWith("/me/profile")) {
      if (method === "POST") {
        const fields = route.request().postDataJSON();
        expect(fields.handle).toBe("ada_example");
        profile = { ...fields, id: actor, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      }
      return route.fulfill({ json: { profile } });
    }
    if (pathname.endsWith("/challenge")) {
      const body = route.request().postDataJSON();
      expect(body.replaces).toBe(device?.id ?? null);
      claims = {
        version: 1, domain: "kalki.social.delegation.v1", id: randomUUID(), actor, origin,
        environment: "preprod", address: stake.address, credentialType: "stake", credentialHash: stake.hash,
        publicKey: body.publicKey, scopes: ["profile.update"], notBefore: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 604_800_000).toISOString(), replaces: body.replaces,
      };
      issued.push(claims.id);
      candidateId = body.deviceId;
      label = body.label;
      return route.fulfill({ json: { challenge: { claims, challengeExpiresAt: new Date(Date.now() + 300_000).toISOString() } } });
    }
    if (pathname.endsWith("/delegations") && method === "POST") {
      const body = route.request().postDataJSON();
      expect(body.challengeId).toBe(claims.id);
      expect(verifyDelegationCertificate(claims, body, body.possession)).toEqual(claims);
      device = {
        id: claims.id, deviceId: candidateId, label, publicKey: claims.publicKey, scopes: claims.scopes,
        expiresAt: claims.expiresAt, revokedAt: null, active: true, lastSequence: "0",
      };
      return route.fulfill({ json: { device } });
    }
    if (pathname.endsWith("/delegations")) return route.fulfill({ json: { devices: device ? [device] : [] } });
    if (pathname.endsWith("/revoke")) {
      expect(pathname).toContain(device!.id);
      device = null;
      return route.fulfill({ json: {} });
    }
    expect(pathname.endsWith("/events")).toBe(true);
    const input = route.request().postDataJSON() as SignedEvent;
    const event = decodeSignedEvent(input)!;
    expect(verifySocialEvent(event, claims, { actor, environment: "preprod", origin })).toBe(true);
    expect(event.envelope.seq).toBe("1");
    submitted.push(input);
    profile = { ...profile!, ...event.envelope.payload, updatedAt: new Date().toISOString() };
    device = { ...device!, lastSequence: event.envelope.seq };
    if (submitted.length === 1) return route.abort("connectionreset");
    return route.fulfill({ json: { receipt: { eventId: event.eventId, acceptedAt: profile.updatedAt, duplicate: true } } });
  });

  await signInToProfile(page);
  await page.getByLabel("Username").fill("K4lki");
  await page.getByLabel("Display name").fill("Ada Example");
  await page.getByRole("button", { name: "Create profile" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("This username is reserved.");
  await page.getByLabel("Username").fill("Ada_Example");
  await page.getByRole("button", { name: "Create profile" }).click();
  await expect(page.getByRole("link", { name: "View public profile" })).toHaveAttribute("href", "/u/ada_example");
  const save = page.getByRole("button", { name: "Sign and save profile" });
  await expect(save).toBeDisabled();
  await page.getByLabel("Device name").fill("Travel browser");
  await page.getByRole("button", { name: "Authorize this browser", exact: true }).click();
  await expect(page.getByText("This browser is authorized.", { exact: true })).toBeVisible();
  await expect(save).toBeEnabled();

  const state = await page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("kalki-social-signing");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const key = await new Promise<CryptoKey>((resolve, reject) => {
      const read = db.transaction("keys").objectStore("keys").get(id);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    db.close();
    const exportable = await crypto.subtle.exportKey("pkcs8", key).then(() => true, () => false);
    return { algorithm: key.algorithm.name, type: key.type, extractable: key.extractable, exportable };
  }, issued[0]);
  expect(state).toEqual({ algorithm: "Ed25519", type: "private", extractable: false, exportable: false });

  await page.reload();
  await expect(save).toBeEnabled();
  await page.getByLabel("Bio").fill("Signed profile edit");
  await save.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("could not reach the profile service");
  await save.click();
  await expect(page.getByText("Public profile updated.", { exact: true })).toBeVisible();
  expect(submitted).toHaveLength(2);
  expect(submitted[0]).toEqual(submitted[1]);
  expect(signed).toHaveLength(2);

  await page.getByRole("button", { name: "Connect wallet for authorization" }).click();
  const reconnect = page.getByRole("dialog", { name: "Connect wallet" });
  await reconnect.getByRole("button", { name: "Fixture Wallet" }).click();
  await expect(reconnect.getByText("Testnet wallet connected")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Rotate this browser key" }).click();
  await expect(page.getByText("Device key rotated.", { exact: true })).toBeVisible();
  expect(issued).toHaveLength(2);
  expect(issued[1]).not.toBe(issued[0]);
  await page.getByRole("button", { name: "Revoke Travel browser" }).click();
  await expect(page.getByText("Device authorization revoked.", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  expect(transactions).toEqual([]);
});

test("the browser blocks signing without IndexedDB and still lists remote devices", async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, "indexedDB", { value: undefined }); });
  await injectWallet(page);
  await mockAuth(page);
  await page.route("**/api/v1/me/profile", (route) => route.fulfill({ json: {
    profile: { ...initialProfile, id: randomUUID(), handle: "ada_example", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  } }));
  await page.route("**/api/v1/delegations", (route) => route.fulfill({ json: { devices: [{
    id: randomUUID(), deviceId: randomUUID(), label: "Remote browser", publicKey: "aa".repeat(32),
    scopes: ["profile.update"], expiresAt: new Date(Date.now() + 60_000).toISOString(), revokedAt: null, active: true, lastSequence: "0",
  }] } }));
  await signInToProfile(page);
  await expect(page.getByText(/Social signing requires a secure browser/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Authorize this browser", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign and save profile" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Revoke Remote browser" })).toBeEnabled();
});
