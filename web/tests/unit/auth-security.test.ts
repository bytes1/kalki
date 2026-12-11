// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bech32, hex } from "@scure/base";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import { bindingMatches, digest, opaqueToken, prepareChallenge, validateChallenge } from "@/lib/auth/challenge";
import { authError, readJson, setAuthCookie, authJson, cookieNames } from "@/lib/auth/http";
import { challengeRequest } from "@/lib/auth/contracts";
import { walletFixture, testAuthConfig } from "../fixtures/wallet";

vi.mock("@/db", () => ({ getDatabase: () => { throw new Error("Sensitive database failure fixture"); } }));

function POST(payload: string, origin = testAuthConfig.origin) {
  return new NextRequest("http://localhost:3000/api/auth/challenge", {
    method: "POST", headers: { "content-type": "application/json", origin }, body: payload,
  });
}

afterEach(() => vi.unstubAllEnvs());

describe("Cardano credentials and CIP-8", () => {
  it.each(["payment", "stake"] as const)("verifies real %s-key signatures in both Sign1 envelopes", (kind) => {
    const wallet = walletFixture(kind);
    const signer = parseCardanoAddress(wallet.address)!;
    expect(signer.kind).toBe(kind);
    expect(signer.credentialHash).toBe(wallet.hash);
    expect(parseCardanoAddress(hex.encode(wallet.bytes))?.address).toBe(wallet.address);
    const message = "Sign with exact UTF-8 bytes · Καρδάνο";
    expect(verifyWalletSignature(wallet.proof(message), message, signer)).toBe(true);
    expect(verifyWalletSignature(wallet.proof(message, { tag: true }), message, signer)).toBe(true);
  });

  it("fails closed for payload, key, address, algorithm, and format changes", () => {
    const wallet = walletFixture();
    const other = walletFixture("payment", 1);
    const address = parseCardanoAddress(wallet.address)!;
    const message = "Sign in to Kalki";
    const proof = wallet.proof(message);
    const last = proof.signature.at(-1);
    const damaged = proof.signature.slice(0, -1) + (last === "0" ? "1" : "0");
    const kid = new Uint8Array([1]);
    const pairs = [
      { ...proof, signature: damaged },
      other.proof(message, { address: wallet.bytes }),
      wallet.proof(message, { address: other.bytes }),
      wallet.proof(message, { key: other.key }),
      wallet.proof(message, { alg: -7 }),
      wallet.proof(message, { crv: 4 }),
      wallet.proof(message, { hashFlag: true }),
      wallet.proof(message, { kid, keyId: new Uint8Array([2]) }),
      wallet.proof(message, { kid }),
      wallet.proof(message, { duplicateHeaders: true }),
      { ...proof, signature: "00" + proof.signature },
      { ...proof, key: "ffff" },
      { ...proof, signature: "f".repeat(8194) },
    ];
    for (const invalid of pairs) expect(verifyWalletSignature(invalid, message, address)).toBe(false);
    expect(verifyWalletSignature(proof, message + " ", address)).toBe(false);
    expect(verifyWalletSignature(wallet.proof(message, { kid, keyId: kid }), message, address)).toBe(true);
  });

  it("rejects malformed bech32, mismatched address prefixes, mainnet, and script signing keys", () => {
    const wallet = walletFixture();
    const forgedPrefix = bech32.encode("addr", bech32.toWords(wallet.bytes), 160);
    expect(parseCardanoAddress(forgedPrefix)).toBeNull();
    expect(parseCardanoAddress(wallet.address.slice(0, -2))).toBeNull();
    expect(() => prepareChallenge(walletFixture("stake", 1).address, opaqueToken(), testAuthConfig)).toThrow();
    const script = new Uint8Array([0x70, ...wallet.bytes.subarray(1)]);
    expect(parseCardanoAddress(hex.encode(script))?.credentialHash).toBeNull();
    expect(() => prepareChallenge(hex.encode(script), opaqueToken(), testAuthConfig)).toThrow();
  });
});

describe("challenge and cookie policy", () => {
  it("generates unique bound nonces and validates only the original browser, scope, origin and time", () => {
    const wallet = walletFixture("stake");
    const binding = opaqueToken();
    expect(Buffer.from(binding, "base64url")).toHaveLength(32);
    const issued = prepareChallenge(wallet.address, binding, testAuthConfig);
    const other = prepareChallenge(wallet.address, binding, testAuthConfig);
    const row = { ...issued, consumedAt: null };
    expect(issued.nonceHash).not.toBe(other.nonceHash);
    expect(issued.browserBindingHash).toEqual(digest(binding));
    expect(bindingMatches(undefined, issued.browserBindingHash)).toBe(false);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(300_000);
    expect(validateChallenge(row, binding, testAuthConfig).address.kind).toBe("stake");
    expect(() => validateChallenge(row, opaqueToken(), testAuthConfig)).toThrow();
    expect(() => validateChallenge(row, binding, { ...testAuthConfig, scope: "yaci:test" })).toThrow();
    expect(() => validateChallenge(row, binding, { ...testAuthConfig, origin: "https://wrong.example" })).toThrow();
    expect(() => validateChallenge(row, binding, testAuthConfig, row.expiresAt)).toThrow();
    expect(() => validateChallenge({ ...row, consumedAt: new Date() }, binding, testAuthConfig)).toThrow();
    expect(() => validateChallenge({ ...row, message: row.message.replace("Authenticate to Kalki", "Authorize payments") }, binding, testAuthConfig)).toThrow();
  });

  it("uses HTTPS host cookies, opaque values, and no-store auth responses", () => {
    const walletSession = authJson({ session: null });
    setAuthCookie(walletSession, cookieNames({ ...testAuthConfig, secure: true }).session, opaqueToken(), 604800, true);
    expect(walletSession.headers.get("cache-control")).toBe("no-store");
    expect(walletSession.headers.get("set-cookie")).toMatch(/^__Host-kalki-session=.+Path=\/.*Max-Age=604800.*Secure.*HttpOnly.*SameSite=lax/i);
    expect(walletSession.headers.get("set-cookie")).not.toMatch(/Domain=/i);
    expect(cookieNames(testAuthConfig).binding).toBe("kalki-bind");
  });

  it("rejects wrong Origin, malformed/oversized requests, and masks unavailable database errors", async () => {
    const { POST: issue } = await import("@/app/api/auth/challenge/route");
    vi.stubEnv("APP_ORIGIN", testAuthConfig.origin);
    vi.stubEnv("CARDANO_NETWORK", "preprod");
    const address = walletFixture().address;
    expect((await issue(POST(JSON.stringify({ address }), "https://other.example"))).status).toBe(403);
    expect((await issue(POST("{"))).status).toBe(400);
    expect((await issue(POST(JSON.stringify({ address, userId: "injected" })))).status).toBe(400);
    expect((await issue(POST(JSON.stringify({ address: "x".repeat(2000) })))).status).toBe(413);
    await expect(readJson(POST(JSON.stringify({ address })), challengeRequest, 10)).rejects.toMatchObject({ status: 413 });
    const unavailable = await issue(POST(JSON.stringify({ address })));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain("Sensitive database");
    expect(authError(new Error("private config")).status).toBe(503);
  });
});
