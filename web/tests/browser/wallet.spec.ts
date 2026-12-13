import { expect, test, type Page } from "@playwright/test";
import { hex } from "@scure/base";
import { encode } from "cborg";
import { blake2b } from "@noble/hashes/blake2.js";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import { publishingScopes, socialScopes } from "@/lib/social-signing/contracts";
import type { WalletSession } from "@/lib/auth/contracts";
import type { AuthorizedDevice, DelegationClaims, PublicProfile, SignedEvent } from "@/lib/social-signing/contracts";
import { decodeSignedEvent, verifyDelegationCertificate, verifySocialEvent } from "@/lib/social-signing/verify";
import { initialProfile } from "../fixtures/social";
import type { PublicPublication } from "@/lib/publications/contracts";
import { buildMerkleTree, generateMerkleProof } from "@/lib/anchors/merkle";
import { canonicalJson } from "@/lib/social-signing/canonical";
import { walletFixture } from "../fixtures/wallet";

const payment = walletFixture();
const stake = walletFixture("stake");
const alternate = walletFixture();
const mainnet = walletFixture("payment", 1);
const challengeId = "5ac995f2-3e6d-4f9a-804d-eef51d145124";
const message = "Sign in to Kalki\nBrowser fixture with exact UTF-8 · Kalki";
const inputHash = "c2".repeat(32);

async function injectWallet(page: Page, options: {
  network?: number; decline?: boolean; rejectConnection?: boolean; rejectPayment?: boolean;
  utxos?: string[]; signTx?: (tx: string) => string; submitTx?: (tx: string) => string;
} = {}) {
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
  await page.exposeFunction("fixtureTransaction", (action: string, payload?: string) => {
    transactions.push(action);
    if (action === "signTx" && options.signTx) return options.signTx(payload ?? "");
    if (action === "submitTx" && options.submitTx) return options.submitTx(payload ?? "");
    return "";
  });
  await page.addInitScript((input) => {
    const controls = { network: input.network, payment: input.payment, rewards: input.rewards, decline: input.decline };
    window.addEventListener("fixture-wallet-change", (event) => {
      Object.assign(controls, (event as CustomEvent).detail);
    });
    const bridge = window as typeof window & {
      fixtureSignData: (address: string, payload: string) => Promise<unknown>;
      fixtureTransaction: (action: string, payload?: string) => Promise<string>;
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
              getUtxos: async () => input.utxos,
              signTx: async (tx: string) => {
                const res = await bridge.fixtureTransaction("signTx", tx);
                if (input.rejectPayment) throw { code: 2, info: "Fixture declines payment" };
                return res;
              },
              submitTx: async (tx: string) => bridge.fixtureTransaction("submitTx", tx),
            };
          },
        },
      },
    });
  }, {
    network, encoded, decline: !!options.decline, rejectConnection: !!options.rejectConnection,
    rejectPayment: !!options.rejectPayment,
    utxos: options.utxos ?? [hex.encode(encode([[hex.decode(inputHash), 0], [payment.bytes, 5_123_456]]))],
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
    if (/\/(media|payments|onchain-profile)\/config$/.test(pathname)) return route.fulfill({ json: { enabled: false, blueprintReady: false, providerReady: false, confirmations: null, metadataScriptAddress: null, metadataScriptHash: null } });
    if (pathname === "/api/v1/onchain-profile") return route.fulfill({ json: { registration: null } });
    if (pathname === "/api/v1/profiles") return route.fulfill({ json: { items: [] } });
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

test("upgrades a profile key, safely retries a signed publication, and edits and tombstones it", async ({ page }) => {
  const { signed, transactions } = await injectWallet(page);
  await mockAuth(page);
  const now = new Date().toISOString();
  const profile: PublicProfile = { ...initialProfile, id: randomUUID(), handle: "ada_example", createdAt: now, updatedAt: now };
  const origin = "http://127.0.0.1:3012";
  let device: AuthorizedDevice | null = null;
  let claims: DelegationClaims;
  let challengeDevice = "";
  let publication: PublicPublication | null = null;
  let allowMedia = false;
  let createRequest: SignedEvent | undefined;
  let retries = 0;
  let uploads = 0;
  await page.route("**/api/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (pathname.endsWith("/me/profile")) return route.fulfill({ json: { profile } });
    if (pathname.endsWith("/media/config")) return route.fulfill({ json: { enabled: allowMedia } });
    if (pathname.endsWith("/payments/config")) return route.fulfill({ json: { enabled: false } });
    if (pathname.endsWith("/onchain-profile/config")) return route.fulfill({ json: { enabled: false, blueprintReady: false, providerReady: false, confirmations: null, metadataScriptAddress: null, metadataScriptHash: null } });
    if (pathname.endsWith("/onchain-profile")) return route.fulfill({ json: { registration: null } });
    if (pathname === "/api/v1/profiles") return route.fulfill({ json: { items: [] } });
    if (pathname.endsWith("/media/upload")) {
      uploads++;
      expect(route.request().headers()["x-kalki-public-ipfs"]).toBe("confirmed");
      expect(route.request().headers()["x-kalki-actor"]).toBe(profile.id);
      return route.fulfill({ status: 502, json: { error: { message: "The test provider could not pin this image." } } });
    }
    if (pathname.endsWith("/feed") || pathname.endsWith("/publications")) {
      return route.fulfill({ json: { items: publication && !publication.deleted ? [publication] : [], nextCursor: null } });
    }
    if (pathname.endsWith("/challenge")) {
      const body = route.request().postDataJSON();
      challengeDevice = body.deviceId;
      expect(body.replaces).toBe(device?.id ?? null);
      claims = {
        ...body, version: 1, domain: "kalki.social.delegation.v1", id: randomUUID(), actor: profile.id,
        address: stake.address, credentialType: "stake", credentialHash: stake.hash, origin,
        environment: "preprod", notBefore: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 604_800_000).toISOString(), scopes: body.scopes ?? ["profile.update"],
      };
      // The persisted certificate contains only protocol fields.
      delete (claims as DelegationClaims & { deviceId?: string }).deviceId;
      delete (claims as DelegationClaims & { label?: string }).label;
      return route.fulfill({ json: { challenge: { claims, challengeExpiresAt: new Date(Date.now() + 300_000).toISOString() } } });
    }
    if (pathname.endsWith("/delegations") && method === "POST") {
      const body = route.request().postDataJSON();
      expect(body.challengeId).toBe(claims.id);
      expect(verifyDelegationCertificate(claims, body, body.possession)).toEqual(claims);
      device = {
        id: claims.id, deviceId: challengeDevice, label: "This browser", publicKey: claims.publicKey,
        scopes: claims.scopes, expiresAt: claims.expiresAt, revokedAt: null, active: true, lastSequence: "0",
      };
      return route.fulfill({ json: { device } });
    }
    if (pathname.endsWith("/delegations")) return route.fulfill({ json: { devices: device ? [device] : [] } });
    expect(pathname).toBe("/api/v1/events");
    const input: SignedEvent = route.request().postDataJSON();
    const event = decodeSignedEvent(input)!;
    expect(verifySocialEvent(event, claims, { actor: profile.id, origin, environment: "preprod" })).toBe(true);
    expect(device?.scopes).toEqual([...publishingScopes]);
    const { envelope } = event;
    if (envelope.type === "publication.create") {
      if (createRequest) {
        expect(input).toEqual(createRequest);
        retries++;
      } else {
        createRequest = input;
        publication = {
          id: envelope.payload.publicationId, author: profile, parentId: null, rootId: null, depth: 0,
          version: 1, createdAt: now, updatedAt: now, deleted: false, text: envelope.payload.content,
          contentWarning: envelope.payload.contentWarning, media: [], replies: 0,
        };
        device = { ...device!, lastSequence: envelope.seq };
        return route.abort("connectionreset");
      }
    } else if (envelope.type === "publication.edit") {
      expect(envelope.payload.expectedVersion).toBe(publication?.version);
      publication = { ...publication!, version: 2, text: envelope.payload.content, contentWarning: envelope.payload.contentWarning };
    } else if (envelope.type === "publication.delete") {
      expect(envelope.payload.expectedVersion).toBe(publication?.version);
      publication = { ...publication!, deleted: true, text: null, media: [] };
    } else {
      throw new Error("Unexpected fixture publication event");
    }
    device = { ...device!, lastSequence: envelope.seq };
    return route.fulfill({ json: { receipt: { eventId: event.eventId, acceptedAt: now, duplicate: retries > 0 } } });
  });

  await signInToProfile(page);
  await page.getByRole("button", { name: "Authorize this browser", exact: true }).click();
  await expect(page.getByText("This browser is authorized.", { exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Home", exact: true }).click();
  const textbox = page.getByRole("textbox", { name: "Create a post" });
  await textbox.fill("A signed Kalki publication");
  await page.getByLabel("Content warning (optional)").fill("Discussion of spoilers");
  await expect(page.getByRole("button", { name: "Image uploads unavailable" })).toBeDisabled();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const approval = page.getByRole("alertdialog", { name: "Authorize publishing on this browser" });
  await expect(approval.getByText(/seven days of permission/)).toBeVisible();
  await approval.getByRole("button", { name: "Approve in wallet" }).click();
  const main = page.getByRole("main");
  await expect(main.getByRole("alert")).toContainText("could not reach");
  await expect(textbox).toHaveValue("A signed Kalki publication");
  await page.reload();
  await expect(textbox).toHaveValue("A signed Kalki publication");
  await page.getByRole("button", { name: "Retry signed publication" }).click();
  const card = main.getByRole("article");
  await expect(card.getByText("Discussion of spoilers")).toBeVisible();
  await expect(card.getByText("A signed Kalki publication")).toHaveCount(0);
  await card.getByRole("button", { name: "Reveal publication" }).click();
  await expect(card.getByText("A signed Kalki publication")).toBeVisible();
  expect(retries).toBe(1);

  allowMedia = true;
  await card.getByRole("button", { name: "More publication actions" }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit publication" });
  await edit.getByRole("textbox", { name: "Edit publication" }).fill("Updated signed publication");
  await edit.getByLabel("Content warning (optional)").fill("");
  await edit.getByRole("button", { name: "Sign and save edit" }).click();
  await expect(card.getByText("Updated signed publication")).toBeVisible();
  await expect(card.getByText("Edited", { exact: true })).toBeVisible();

  const screenshots = process.env.KALKI_SCREENSHOT_DIR;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: path.join(screenshots, "kalki-part05-publication-fixture.png"), animations: "disabled" });
  }

  await expect(page.getByRole("button", { name: "Add images" })).toBeEnabled();
  await textbox.fill("Draft retained after upload failure");
  await main.locator('input[type="file"]').setInputFiles({
    name: "fixture.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]),
  });
  await page.getByLabel("Image 1 description").fill("Synthetic image");
  await page.getByRole("checkbox", { name: /Pin these images publicly/ }).check();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(main.getByRole("alert")).toHaveText("The test provider could not pin this image.");
  await expect(textbox).toHaveValue("Draft retained after upload failure");
  expect(uploads).toBe(1);

  await card.getByRole("button", { name: "More publication actions" }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete publication" }).getByRole("button", { name: "Sign and delete" }).click();
  await expect(card).toHaveCount(0);
  await expect(textbox).toHaveValue("Draft retained after upload failure");
  expect(signed).toHaveLength(3);
  expect(transactions).toEqual([]);
});

test("the credential-free publication APIs report the unavailable database and media capability", async ({ request }) => {
  test.skip(process.env.KALKI_EXPECT_NO_DB !== "1", "This check requires an intentionally unconfigured application.");
  expect((await request.get("/api/v1/feed")).status()).toBe(503);
  expect((await request.get("/api/v1/posts/" + randomUUID())).status()).toBe(503);
  expect(await (await request.get("/api/v1/media/config")).json()).toEqual({ enabled: false });
});

test("payments and request links fail closed when Preprod is unconfigured", async ({ request, page }) => {
  test.skip(process.env.KALKI_EXPECT_NO_DB !== "1", "This check requires an intentionally unconfigured application.");
  expect(await (await request.get("/api/v1/payments/config")).json()).toEqual({ enabled: false, confirmations: null });
  expect((await request.get("/api/v1/payments/history")).status()).toBe(401);
  expect((await request.post("/api/v1/payments/intents", { headers: { origin: "https://untrusted.example" }, data: {} })).status()).toBe(403);
  expect((await request.get("/api/v1/payment-requests/" + "a".repeat(43))).status()).toBe(503);
  await page.goto("/pay/" + "a".repeat(43));
  await expect(page.getByRole("heading", { name: "Payment request unavailable" })).toBeVisible();
});

test("reviews an ADA payment and reports an explicit CIP-30 rejection without broadcasting", async ({ page }) => {
  const { transactions } = await injectWallet(page, { rejectPayment: true });
  await mockAuth(page);
  const profile = { ...initialProfile, id: randomUUID() };
  const recipient = { profileId: randomUUID(), destinationId: randomUUID(), handle: "receiver", displayName: "Receiver", address: alternate.address, version: 1 };
  const funding = "Prove control of these fixture inputs";
  const fee = 175_000;
  const body = new Map<number, unknown>([[0, [[hex.decode(inputHash), 0]]],
    [1, [[alternate.bytes, 2_000_000], [payment.bytes, 5_123_456 - fee - 2_000_000]]], [2, fee], [3, 110_000_000], [15, 0]]);
  const unsigned = hex.encode(encode([body, new Map(), true, null]));
  const hash = hex.encode(blake2b(encode(body), { dkLen: 32 }));
  const endpoints: string[] = [];
  const view = { type: "transfer", status: "awaiting_approval", sender: payment.address, recipient, asset: "lovelace", amount: "2000000",
    expiresAt: new Date(Date.now() + 600_000).toISOString(), hash, fee: String(fee), outputLovelace: "2000000", minLovelace: "850000",
    confirmations: 0, requiredConfirmations: 3 };
  let id: string;
  await page.route("**/api/v1/**", async (route) => {
    const action = new URL(route.request().url()).pathname.replace("/api/v1/", "");
    if (action === "me/profile") return route.fulfill({ json: { profile } });
    if (action === "media/config") return route.fulfill({ json: { enabled: false } });
    if (action === "payments/config") return route.fulfill({ json: { enabled: true } });
    if (action === "onchain-profile/config") return route.fulfill({ json: { enabled: false, blueprintReady: false, providerReady: false, confirmations: null, metadataScriptAddress: null, metadataScriptHash: null } });
    if (action === "onchain-profile") return route.fulfill({ json: { registration: null } });
    if (action === "payments/history") return route.fulfill({ json: { items: [], requests: [] } });
    if (action === "payments/destination") return route.fulfill({ json: { destination: null } });
    if (action === "payments/destinations/receiver") return route.fulfill({ json: { recipient } });
    endpoints.push(action);
    if (action === "payments/intents") {
      const data = route.request().postDataJSON();
      expect(data).toMatchObject({ amount: "2000000", sender: payment.address, destinationId: recipient.destinationId });
      id = data.id;
      return route.fulfill({ json: { intent: { ...view, id, status: "created" }, message: funding } });
    }
    if (action.endsWith("/bind")) {
      const payer = parseCardanoAddress(payment.address)!;
      expect(verifyWalletSignature(route.request().postDataJSON().proof, funding, payer)).toBe(true);
    }
    if (action === `payments/intents/${id}` || /\/(approval|bind)$/.test(action)) return route.fulfill({ json: { intent: { ...view, id }, unsigned } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/wallet");
  await page.getByRole("main").getByRole("button", { name: "Connect wallet" }).click();
  const connect = page.getByRole("dialog");
  await connect.getByRole("button", { name: "Fixture Wallet" }).click();
  await connect.getByRole("button", { name: "Sign in to Kalki" }).click();
  await expect(connect).toBeHidden();
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  const dialog = page.getByRole("dialog", { name: "Send" });
  await dialog.getByLabel("Recipient username").fill("receiver");
  await dialog.getByRole("button", { name: "Verify recipient" }).click();
  await dialog.getByLabel("Amount in ADA").fill("2");
  await dialog.getByRole("button", { name: "Review payment" }).click();
  await expect(dialog.getByText("0.175 ADA", { exact: true })).toBeVisible();
  await expect(dialog.getByText(alternate.address, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm in wallet" }).click();
  await expect(dialog.getByRole("alert")).toContainText("wallet declined");
  expect(transactions).toEqual(["signTx"]);
  expect(endpoints.some((path) => /\/(reserve|submitted)$/.test(path))).toBe(false);
});

test("upgrades a device and reconciles signed engagement and private preferences", async ({ page }) => {
  const { transactions } = await injectWallet(page);
  await mockAuth(page);
  const now = new Date().toISOString();
  const actor = { ...initialProfile, id: randomUUID(), handle: "graph_reader", createdAt: now, updatedAt: now };
  const author = { ...initialProfile, id: randomUUID(), handle: "graph_author", displayName: "Graph Author" };
  const original: PublicPublication = {
    id: randomUUID(), author, parentId: null, rootId: null, depth: 0, createdAt: now, updatedAt: now,
    version: 1, deleted: false, text: "Original graph fixture", contentWarning: null, media: [], replies: 0,
  };
  let claims: DelegationClaims;
  let device: AuthorizedDevice | null = null;
  let candidateId = "";
  let quote: PublicPublication | null = null;
  const state = { liked: false, follows: false, reposted: false, bookmarked: false, blocked: false, muted: false };
  let refuse = false;
  const events: string[] = [];
  const accepted = new Set<string>();
  const origin = "http://127.0.0.1:3012";
  const post = () => ({
    ...original,
    engagement: { likes: Number(state.liked), reposts: Number(state.reposted), quotes: quote ? 1 : 0, viewer: {
      liked: state.liked, reposted: state.reposted, bookmarked: state.bookmarked, followsAuthor: state.follows,
    } },
  });
  await page.route("**/api/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname.slice("/api/v1/".length);
    const method = route.request().method();
    if (pathname === "me/profile") return route.fulfill({ json: { profile: actor } });
    if (pathname === "media/config" || pathname === "payments/config") return route.fulfill({ json: { enabled: false } });
    if (pathname === "onchain-profile/config") return route.fulfill({ json: { enabled: false, blueprintReady: false, providerReady: false, confirmations: null, metadataScriptAddress: null, metadataScriptHash: null } });
    if (pathname === "onchain-profile") return route.fulfill({ json: { registration: null } });
    if (pathname === "profiles") return route.fulfill({ json: { items: [] } });
    if (pathname === "feed" || pathname === "feed/following") {
      const visible = !state.muted && !state.blocked && (pathname === "feed" || state.follows);
      return route.fulfill({ json: { items: [...(pathname === "feed" && quote ? [quote] : []), ...(visible ? [post()] : [])], nextCursor: null } });
    }
    if (pathname.endsWith("/graph")) return route.fulfill({ json: {
      graph: { followers: Number(state.follows), following: 0, viewer: {
        following: state.follows, followsViewer: false, blocked: state.blocked, muted: state.muted,
      } },
    } });
    if (pathname.endsWith("/followers") || pathname.endsWith("/following")) {
      const person = pathname.endsWith("/followers") ? actor : author;
      return route.fulfill({ json: { items: state.follows ? [{ ...person, at: now, following: person.id === author.id, mutual: false }] : [], nextCursor: null } });
    }
    if (pathname === "bookmarks") return route.fulfill({ json: {
      items: state.bookmarked ? [{ id: original.id, at: now, publication: post() }] : [], nextCursor: null,
    } });
    if (pathname === "bookmarks/" + original.id) {
      state.bookmarked = method === "PUT";
      return route.fulfill({ json: { active: state.bookmarked } });
    }
    if (pathname.startsWith("privacy/")) {
      const key = pathname.includes("/blocks") ? "blocked" : "muted";
      if (method === "GET") return route.fulfill({ json: {
        items: state[key] ? [{ ...author, at: now }] : [], nextCursor: null,
      } });
      expect(pathname.endsWith(author.id)).toBe(true);
      state[key] = method === "PUT";
      return route.fulfill({ json: { active: state[key] } });
    }
    if (pathname === "delegations/challenge") {
      const body = route.request().postDataJSON();
      candidateId = body.deviceId;
      expect(body.replaces).toBe(device?.id ?? null);
      claims = {
        version: 1, domain: "kalki.social.delegation.v1", id: randomUUID(), actor: actor.id, origin,
        environment: "preprod", address: stake.address, credentialType: "stake", credentialHash: stake.hash,
        publicKey: body.publicKey, scopes: body.scopes ?? ["profile.update"], notBefore: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 604_800_000).toISOString(), replaces: body.replaces,
      };
      return route.fulfill({ json: { challenge: { claims, challengeExpiresAt: new Date(Date.now() + 300_000).toISOString() } } });
    }
    if (pathname === "delegations" && method === "GET") return route.fulfill({ json: { devices: device ? [device] : [] } });
    if (pathname === "delegations" && method === "POST") {
      const input = route.request().postDataJSON();
      expect(verifyDelegationCertificate(claims, input, input.possession)).toEqual(claims);
      device = { id: claims.id, deviceId: candidateId, label: "This browser", publicKey: claims.publicKey,
        scopes: claims.scopes, expiresAt: claims.expiresAt, revokedAt: null, active: true, lastSequence: "0" };
      return route.fulfill({ json: { device } });
    }
    expect(pathname).toBe("events");
    const input: SignedEvent = route.request().postDataJSON();
    const event = decodeSignedEvent(input)!;
    expect(verifySocialEvent(event, claims!, { actor: actor.id, origin, environment: "preprod" })).toBe(true);
    expect(device?.scopes).toEqual([...socialScopes]);
    if (accepted.has(event.eventId)) return route.fulfill({ json: { receipt: {
      eventId: event.eventId, acceptedAt: now, changed: true, duplicate: true,
    } } });
    const { type, seq, payload } = event.envelope;
    expect(BigInt(seq)).toBe(BigInt(device!.lastSequence) + 1n);
    if (refuse) {
      refuse = false;
      return route.fulfill({ status: 403, json: { error: { code: "INTERACTION_UNAVAILABLE", message: "Interaction is unavailable." } } });
    }
    events.push(type);
    accepted.add(event.eventId);
    if (type === "reaction.like" || type === "reaction.unlike") state.liked = type === "reaction.like";
    if (type === "repost.create" || type === "repost.delete") state.reposted = type === "repost.create";
    if (type === "follow.create" || type === "follow.delete") state.follows = type === "follow.create";
    if (type === "publication.quote" && "quotedPublicationId" in payload) {
      expect(payload.quotedPublicationId).toBe(original.id);
      quote = { ...original, id: payload.publicationId, author: actor, text: payload.content,
        quote: { id: original.id, author, text: original.text, contentWarning: null } };
    }
    device = { ...device!, lastSequence: seq };
    return route.fulfill({ json: { receipt: { eventId: event.eventId, acceptedAt: now, changed: true } } });
  });
  await signInToProfile(page);
  await page.getByRole("button", { name: "Authorize this browser", exact: true }).click();
  await expect(page.getByText("This browser is authorized.", { exact: true })).toBeVisible();
  const main = page.getByRole("main");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Home", exact: true }).click();
  const originalCard = main.getByRole("article").filter({ has: page.getByRole("link", { name: "Graph Author profile", exact: true }) });
  const like = originalCard.getByRole("button", { name: "Like", exact: true });
  const unlike = originalCard.getByRole("button", { name: "Unlike", exact: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(like).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 720 });
  await like.click();
  const approval = page.getByRole("alertdialog", { name: "Authorize social engagement on this browser" });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("fixture-wallet-change", { detail: { decline: true } })));
  await approval.getByRole("button", { name: "Approve in wallet" }).click();
  await expect(approval.getByRole("alert")).toContainText("did not approve");
  await approval.getByRole("button", { name: "Cancel" }).click();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("fixture-wallet-change", { detail: { decline: false } })));
  refuse = true;
  await like.click();
  await approval.getByRole("button", { name: "Approve in wallet" }).click();
  await expect(originalCard.getByRole("alert")).toContainText("Interaction is unavailable");
  await expect(like).toHaveAttribute("aria-pressed", "false");
  const likeRefresh = page.waitForResponse((response) => response.url().endsWith("/api/v1/feed") && events.includes("reaction.like"));
  await like.click();
  await likeRefresh;
  await expect(unlike).toBeEnabled();
  await page.reload();
  await expect(unlike).toHaveAttribute("aria-pressed", "true");
  await unlike.click();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await originalCard.getByRole("button", { name: "Repost", exact: true }).click();
  await originalCard.getByRole("button", { name: "Undo repost" }).click();
  await expect(originalCard.getByRole("button", { name: "Repost", exact: true })).toBeVisible();
  await originalCard.getByRole("button", { name: "Quote publication" }).click();
  const quoteDialog = page.getByRole("dialog", { name: "Quote publication" });
  await quoteDialog.getByRole("textbox", { name: "Quote publication" }).fill("My quote commentary");
  await quoteDialog.getByRole("button", { name: "Publish quote" }).click();
  await expect(main.getByText("My quote commentary")).toBeVisible();
  const screenshots = process.env.KALKI_SCREENSHOT_DIR;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: path.join(screenshots, "kalki-part06-graph-fixture.png"), animations: "disabled" });
  }
  await originalCard.getByRole("button", { name: "Save bookmark" }).click();
  await expect(originalCard.getByRole("button", { name: "Remove bookmark" })).toBeVisible();
  await nav.getByRole("link", { name: "Bookmarks", exact: true }).click();
  await expect(main.getByRole("heading", { name: "Bookmarks", exact: true })).toBeVisible();
  await expect(main.getByText("Original graph fixture")).toBeVisible();
  await main.getByRole("button", { name: "Remove bookmark" }).click();
  await expect(main.getByRole("heading", { name: "No saved posts" })).toBeVisible();

  await nav.getByRole("link", { name: "Home", exact: true }).click();
  async function authorOptions() {
    await originalCard.getByRole("button", { name: "More publication actions" }).click();
    await page.getByRole("menuitem", { name: "Follow options for @graph_author" }).click();
    return page.getByRole("dialog", { name: "Follow options" });
  }
  const options = await authorOptions();
  await options.getByRole("button", { name: "Follow", exact: true }).click();
  await expect.poll(() => state.follows).toBe(true);
  await page.goto("/u/graph_author/followers");
  await expect(main.getByText("@graph_reader", { exact: false })).toBeVisible();
  await page.goto("/u/graph_reader/following");
  await expect(main.getByRole("link", { name: /Graph Author/ })).toBeVisible();
  await nav.getByRole("link", { name: "Home", exact: true }).click();
  await page.getByRole("tab", { name: "Following", exact: true }).click();
  await expect(originalCard).toBeVisible();
  const mute = await authorOptions();
  await mute.getByRole("button", { name: "Profile actions" }).click();
  await mute.getByRole("button", { name: "Mute", exact: true }).click();
  await expect(main.getByRole("heading", { name: "No posts from people you follow" })).toBeVisible();
  await nav.getByRole("link", { name: "Settings", exact: true }).click();
  await main.getByRole("button", { name: "Unmute", exact: true }).click();
  await expect(main.getByRole("heading", { name: "No muted profiles" })).toBeVisible();
  await nav.getByRole("link", { name: "Home", exact: true }).click();
  const block = await authorOptions();
  await block.getByRole("button", { name: "Profile actions" }).click();
  await block.getByRole("button", { name: "Block", exact: true }).click();
  await block.getByRole("button", { name: "Confirm block" }).click();
  await expect(originalCard).toHaveCount(0);
  await nav.getByRole("link", { name: "Settings", exact: true }).click();
  await main.getByRole("button", { name: "Unblock", exact: true }).click();
  await expect(main.getByRole("heading", { name: "No blocked profiles" })).toBeVisible();
  await page.goto("/u/graph_reader/following");
  await main.getByRole("button", { name: "Unfollow", exact: true }).click();
  await expect(main.getByRole("heading", { name: "No followed profiles yet" })).toBeVisible();
  expect(events).toEqual(["reaction.like", "reaction.unlike", "repost.create", "repost.delete", "publication.quote", "follow.create", "follow.delete"]);
  expect(transactions).toEqual([]);
});

test("private graph endpoints require a session and reject cross-origin writes", async ({ request }) => {
  const id = randomUUID();
  for (const route of ["bookmarks", "privacy/blocks", "privacy/mutes", "feed/following"]) {
    expect((await request.get("/api/v1/" + route)).status()).toBe(401);
  }
  for (const path of ["bookmarks/" + id, "privacy/blocks/" + id, "privacy/mutes/" + id]) {
    expect((await request.put("/api/v1/" + path, { headers: { origin: "https://elsewhere.example" } })).status()).toBe(403);
    expect((await request.delete("/api/v1/" + path, { headers: { origin: "http://127.0.0.1:3012" } })).status()).toBe(401);
  }
});

test("on-chain CIP-68 profile endpoints enforce authentication, origin, and fail closed without Preprod provider", async ({ request }) => {
  const cfg = await request.get("/api/v1/onchain-profile/config");
  expect(cfg.status()).toBe(200);
  expect(await cfg.json()).toMatchObject({ enabled: false, providerReady: false });
  expect((await request.get("/api/v1/onchain-profile")).status()).toBe(401);
  expect((await request.post("/api/v1/onchain-profile/challenge", {
    headers: { origin: "https://elsewhere.example" },
    data: { action: "mint", ownerAddress: payment.address },
  })).status()).toBe(403);
  expect((await request.post("/api/v1/onchain-profile/mint", {
    headers: { origin: "http://127.0.0.1:3012" },
    data: {},
  })).status()).toBe(401);
  expect((await request.post("/api/v1/profiles/missing_user/identity", {
    headers: { origin: "https://elsewhere.example" },
    data: {},
  })).status()).toBe(403);
  const verifyRes = await request.post("/api/v1/profiles/missing_user/identity", {
    headers: { origin: "http://127.0.0.1:3012" },
    data: {},
  });
  expect(process.env.KALKI_EXPECT_NO_DB === "1" ? verifyRes.status() === 503 : [404, 503].includes(verifyRes.status())).toBe(true);
});

test("mints a CIP-68 profile NFT, reconciles confirmation, syncs on-chain metadata, and shows it on Wallet", async ({ page }) => {
  const policyId = "aa".repeat(28);
  const suffix = "11".repeat(28);
  const refUnit = policyId + "000643b0" + suffix;
  const userUnit = policyId + "000de140" + suffix;
  const mintTxHash = "99".repeat(32);
  const updateTxHash = "88".repeat(32);
  const seedCoin = hex.encode(encode([[hex.decode("11".repeat(32)), 0], [payment.bytes, 20_000_000]]));
  const collCoin = hex.encode(encode([[hex.decode("22".repeat(32)), 0], [payment.bytes, 5_000_000]]));
  const nftCoin = hex.encode(encode([[hex.decode(mintTxHash), 1], [payment.bytes, [2_000_000,
    new Map([[hex.decode(policyId), new Map([[hex.decode("000de140" + suffix), 1]])]])]]]));

  const { transactions } = await injectWallet(page, {
    utxos: [seedCoin, collCoin, nftCoin],
    signTx: (tx) => payment.witness(tx.includes("aa") ? updateTxHash : mintTxHash),
    submitTx: (tx) => (tx.includes("aa") ? updateTxHash : mintTxHash),
  });
  await mockAuth(page);
  const now = new Date().toISOString();
  const profile = { ...initialProfile, id: randomUUID(), handle: "cip68_builder", displayName: "CIP68 Builder", createdAt: now, updatedAt: now };
  const challengeId = randomUUID();
  const updateId = randomUUID();
  let registration: Record<string, unknown> | null = null;
  let updateState: Record<string, unknown> | null = null;

  await page.route("**/api/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname.slice("/api/v1/".length);
    if (pathname === "me/profile") return route.fulfill({ json: { profile } });
    if (pathname === "delegations") return route.fulfill({ json: { devices: [] } });
    if (pathname === "media/config" || pathname === "payments/config") return route.fulfill({ json: { enabled: false } });
    if (pathname === "profiles") return route.fulfill({ json: { items: [] } });
    if (pathname === "onchain-profile/config") {
      return route.fulfill({ json: {
        enabled: true, blueprintReady: true, providerReady: true, confirmations: 3,
        metadataScriptHash: "5eccd3805d883e678df10077067979507064412550691a2d453d4a45",
        metadataScriptAddress: "addr_test1wp0ve5uqtkyrueud7yq8wpne09g8qezpy4gxjx3dg57553gvl32kr",
      } });
    }
    if (pathname === "onchain-profile") return route.fulfill({ json: { registration } });
    if (pathname === "onchain-profile/challenge") {
      const { action } = route.request().postDataJSON();
      return route.fulfill({ json: {
        challenge: {
          id: challengeId, action, message: `Authorize CIP-68 ${action} fixture`,
          identityAddress: stake.address, ownerAddress: payment.address, expiresAt: new Date(Date.now() + 300_000).toISOString(),
        },
      } });
    }
    if (pathname === "onchain-profile/mint") {
      registration = {
        id: randomUUID(), profileId: profile.id, networkScope: "preprod", policyId,
        referenceAssetUnit: refUnit, userAssetUnit: userUnit,
        metadataScriptHash: "5eccd3805d883e678df10077067979507064412550691a2d453d4a45",
        metadataScriptAddress: "addr_test1wp0ve5uqtkyrueud7yq8wpne09g8qezpy4gxjx3dg57553gvl32kr",
        seedTransactionHash: "11".repeat(32), seedOutputIndex: 0,
        ownerAddress: payment.address, ownerPaymentCredential: payment.hash,
        mintTransactionHash: mintTxHash, mintFee: "346103", lockedLovelace: "2732540", userOutputLovelace: "1142150",
        expiresAt: new Date(Date.now() + 600_000).toISOString(), metadataVersion: 1,
        onchainMetadata: { name: profile.displayName, profileId: profile.id, username: profile.handle, url: "http://127.0.0.1:3012/u/" + profile.handle, metadataVersion: 1 },
        status: "awaiting_approval", ownershipState: "pending", badgeVerified: false, stale: false, needsSync: false,
        confirmations: 0, requiredConfirmations: 3, blockHeight: null, blockHash: null, verifiedAt: null, ownershipCheckedAt: null,
        createdAt: now, pendingUpdate: null,
      };
      return route.fulfill({ json: { registration, unsigned: "8400" } });
    }
    if (pathname === "onchain-profile/mint/approval") return route.fulfill({ json: { registration, unsigned: "8400" } });
    if (pathname === "onchain-profile/mint/reserve") {
      registration = { ...registration!, status: "submission_uncertain" };
      return route.fulfill({ json: { registration, signed: "8400" } });
    }
    if (pathname === "onchain-profile/mint/submitted") {
      registration = { ...registration!, status: "pending" };
      return route.fulfill({ json: { registration } });
    }
    if (pathname === "onchain-profile/reconcile") {
      if (updateState) {
        updateState = null;
        registration = { ...registration!, metadataVersion: 2, needsSync: false, pendingUpdate: null, verifiedAt: now, ownershipCheckedAt: now };
      } else {
        registration = {
          ...registration!, status: "confirmed", ownershipState: "verified", badgeVerified: true,
          needsSync: true, confirmations: 3, blockHeight: 12345, verifiedAt: now, ownershipCheckedAt: now,
        };
      }
      return route.fulfill({ json: { registration } });
    }
    if (pathname === "onchain-profile/updates") {
      updateState = {
        id: updateId, targetVersion: 2, ownerAddress: payment.address, txHash: updateTxHash,
        fee: "373713", lockedLovelace: "2732540", expiresAt: new Date(Date.now() + 600_000).toISOString(),
        status: "awaiting_approval", confirmations: 0, requiredConfirmations: 3,
        metadataSnapshot: { name: profile.displayName, profileId: profile.id, username: profile.handle, url: "http://127.0.0.1:3012/u/" + profile.handle, metadataVersion: 2 },
      };
      registration = { ...registration!, pendingUpdate: updateState };
      return route.fulfill({ json: { registration, update: updateState, unsigned: "84aa" } });
    }
    if (pathname === `onchain-profile/updates/${updateId}/reserve`) {
      updateState = { ...updateState!, status: "submission_uncertain" };
      registration = { ...registration!, pendingUpdate: updateState };
      return route.fulfill({ json: { registration, update: updateState, signed: "84aa" } });
    }
    if (pathname === `onchain-profile/updates/${updateId}/submitted`) {
      updateState = { ...updateState!, status: "pending" };
      registration = { ...registration!, pendingUpdate: updateState };
      return route.fulfill({ json: { registration, update: updateState } });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await signInToProfile(page);
  const section = page.getByRole("region", { name: "On-Chain Profile Identity (CIP-68)" });
  await expect(section).toBeVisible();
  await section.getByRole("button", { name: "Mint On-Chain Profile" }).click();
  await expect(section.getByText("0.346103 ADA (346103 lovelace)")).toBeVisible();
  await expect(section.getByText("2.73254 ADA (2732540 lovelace)")).toBeVisible();
  await section.getByRole("button", { name: "Confirm mint in wallet" }).click();
  await expect(section.getByText("Pending Preprod confirmation")).toBeVisible();
  await section.getByRole("button", { name: "Refresh verification" }).click();
  await expect(section.getByText("Verified on Cardano Preprod")).toBeVisible();

  // Explicit Sync On-Chain Metadata flow
  await section.getByRole("button", { name: /Sync On-Chain Metadata/ }).click();
  await expect(section.getByText("On-chain metadata update · v2")).toBeVisible();
  await section.getByRole("button", { name: "Confirm metadata update in wallet" }).click();
  await section.getByRole("button", { name: "Refresh verification" }).click();
  await expect(section.getByText(/Metadata v2/)).toBeVisible();

  // Navigate to Wallet and verify Identity & Collectibles section displays the verified NFT pair
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Wallet", exact: true }).click();
  const walletIdentity = page.getByRole("region", { name: "Identity & Collectibles" });
  await expect(walletIdentity.getByText("Verified CIP-68 Identity")).toBeVisible();
  await expect(walletIdentity.getByRole("link", { name: policyId, exact: true })).toBeVisible();
  await expect(walletIdentity.getByRole("link", { name: userUnit, exact: true })).toBeVisible();
  expect(transactions).toEqual(["signTx", "submitTx", "signTx", "submitTx"]);
});

test("verifies Cardano-anchored publication proofs, leaves edits unanchored, and enforces admin anchor auth", async ({ page, request }) => {
  // Unauthenticated / cross-origin admin anchor checks
  expect((await request.get("/api/v1/admin/anchors/status")).status()).toBe(200);
  expect(await (await request.get("/api/v1/admin/anchors/status")).json()).toMatchObject({ authorized: false });
  expect((await request.post("/api/v1/admin/anchors/prepare", {
    headers: { origin: "https://elsewhere.example" },
    data: { signerAddress: payment.address },
  })).status()).toBe(403);
  expect((await request.post("/api/v1/admin/anchors/prepare", {
    headers: { origin: "http://127.0.0.1:3012" },
    data: { signerAddress: payment.address },
  })).status()).toBe(401);

  const now = new Date().toISOString();
  const author = { id: randomUUID(), handle: "anchor_author", displayName: "Anchor Author" };
  const pubId = randomUUID();
  const editedPubId = randomUUID();
  const batchId = randomUUID();
  const txHash = "ab".repeat(32);
  const canonical1 = canonicalJson({
    actor: author.id,
    clientCreatedAt: now,
    delegationId: randomUUID(),
    domain: "kalki.social.v1",
    environment: "preprod",
    payload: { attachments: [], content: "Anchored post v1", contentWarning: null, publicationId: pubId },
    seq: "1",
    type: "publication.create",
    version: 1,
  });
  const eventId1 = hex.encode(blake2b(new TextEncoder().encode(canonical1), { dkLen: 32 }));
  // Use SHA-256 eventId matching Merkletree
  const { createHash } = await import("node:crypto");
  const shaEvent1 = createHash("sha256").update(canonical1).digest("hex");
  const shaEvent2 = createHash("sha256").update("edited-v2-event").digest("hex");
  expect(eventId1).not.toBe(shaEvent1);
  const tree = buildMerkleTree([shaEvent1]);
  const proof1 = generateMerkleProof(tree, 0, { batchId, transactionHash: txHash });

  const batchSummary = {
    id: batchId,
    protocolVersion: 1,
    networkScope: "preprod",
    merkleRoot: tree.root,
    eventCount: 1,
    manifestDigest: "cd".repeat(32),
    previousBatchRoot: null,
    metadataLabel: 4219707,
    anchorSignerAddress: payment.address,
    anchorSignerCredential: payment.hash,
    anchorTransactionHash: txHash,
    fee: "177381",
    outputLovelace: "849070",
    status: "confirmed",
    confirmations: 3,
    requiredConfirmations: 3,
    blockHeight: 500,
    blockHash: "ef".repeat(32),
    createdAt: now,
    submittedAt: now,
    confirmedAt: now,
  };

  const anchoredPost: PublicPublication = {
    id: pubId, author, parentId: null, rootId: null, depth: 0, version: 1,
    createdAt: now, updatedAt: now, deleted: false, text: "Anchored post v1", contentWarning: null, media: [], replies: 0,
    anchor: { eventId: shaEvent1, status: "anchored", batchId, transactionHash: txHash },
  };
  const editedPost: PublicPublication = {
    id: editedPubId, author, parentId: null, rootId: null, depth: 0, version: 2,
    createdAt: now, updatedAt: now, deleted: false, text: "Edited post v2", contentWarning: null, media: [], replies: 0,
    anchor: { eventId: shaEvent2, status: "awaiting_anchor", batchId: null, transactionHash: null },
  };

  await page.route("**/api/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname.slice("/api/v1/".length);
    if (pathname === "feed") return route.fulfill({ json: { items: [anchoredPost, editedPost], nextCursor: null } });
    if (pathname === "profiles") return route.fulfill({ json: { items: [] } });
    if (pathname === `posts/${pubId}/verification`) {
      return route.fulfill({ json: {
        eventId: shaEvent1,
        publicationId: pubId,
        publicationVersion: 1,
        isLatestVisibleVersion: true,
        contentDisclosed: true,
        commitmentOnly: false,
        overallStatus: "anchored",
        checks: {
          eventSignatureValid: true,
          delegationCertificateValid: true,
          delegationCurrentlyActive: true,
          delegationRevokedAt: null,
          merkleInclusionValid: true,
          anchorConfirmedOnchain: true,
          onchainMetadataVerified: true,
        },
        limitations: ["A Merkle proof confirms commitment membership in an anchored batch, not that an event is the latest publication version."],
        proof: proof1,
        batch: batchSummary,
        publicEvent: { canonical: canonical1, signature: "aa".repeat(64), publicKey: "bb".repeat(32), delegationId: randomUUID(), acceptedAt: now },
      } });
    }
    if (pathname === `posts/${editedPubId}/verification`) {
      return route.fulfill({ json: {
        eventId: shaEvent2,
        publicationId: editedPubId,
        publicationVersion: 2,
        isLatestVisibleVersion: true,
        contentDisclosed: true,
        commitmentOnly: false,
        overallStatus: "awaiting_anchor",
        checks: {
          eventSignatureValid: true,
          delegationCertificateValid: true,
          delegationCurrentlyActive: true,
          delegationRevokedAt: null,
          merkleInclusionValid: null,
          anchorConfirmedOnchain: null,
          onchainMetadataVerified: null,
        },
        limitations: ["A Merkle proof confirms commitment membership in an anchored batch, not that an event is the latest publication version."],
        proof: null,
        batch: null,
      } });
    }
    if (pathname === "anchors") return route.fulfill({ json: { batches: [batchSummary] } });
    if (pathname === "admin/anchors/status") {
      return route.fulfill({ json: { authorized: false, providerReady: false, operatorConfigured: false, maxBatchSize: 100, metadataLabel: 4219707, unanchoredCount: null, activeBatch: null } });
    }
    if (pathname === "anchors/verify-proof") {
      return route.fulfill({ json: {
        mathValid: true, canonicalMatchesEventId: null, computedLeafHash: proof1.leafHash, computedRoot: tree.root,
        onchainVerified: true, batchStatus: "confirmed", transactionHash: txHash, error: null,
      } });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto("/");
  const anchoredCard = page.getByRole("article").filter({ hasText: "Anchored post v1" });
  const editedCard = page.getByRole("article").filter({ hasText: "Edited post v2" });
  await expect(anchoredCard.getByRole("button", { name: "Verify publication · Cardano-anchored" })).toBeVisible();
  await expect(editedCard.getByRole("button", { name: "Verify publication · Awaiting blockchain anchor" })).toBeVisible();

  await anchoredCard.getByRole("button", { name: "Verify publication · Cardano-anchored" }).click();
  const dialog = page.getByRole("dialog", { name: "Verify publication authenticity" });
  await expect(dialog.getByText("Browser Merkle check: Valid")).toBeVisible();
  await expect(dialog.getByText(tree.root)).toBeVisible();
  await expect(dialog.getByRole("link", { name: txHash })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  await editedCard.getByRole("button", { name: "Verify publication · Awaiting blockchain anchor" }).click();
  await expect(dialog.getByText("Not yet included in an anchor batch")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  await page.goto("/proofs");
  await expect(page.getByText(tree.root)).toBeVisible();
  await page.getByLabel("Merkle proof JSON").fill(JSON.stringify(proof1));
  await page.getByRole("button", { name: "Verify proof" }).click();
  await expect(page.getByText("Local browser SHA-256 verification: Valid")).toBeVisible();
  await expect(page.getByText("Confirmed on Cardano Preprod")).toBeVisible();
});
