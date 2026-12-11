import { describe, expect, it } from "vitest";
import { canonicalBytes, canonicalJson } from "@/lib/social-signing/canonical";
import { eventEnvelope, registrationInput, walletDelegationMessage, type DelegationClaims } from "@/lib/social-signing/contracts";
import {
  decodeSignedEvent, delegationIsActive, verifyDelegationCertificate, verifySocialEvent,
} from "@/lib/social-signing/verify";
import { initialProfile, profileUpdate, socialKeyFixture } from "../fixtures/social";
import { testAuthConfig, walletFixture } from "../fixtures/wallet";

const signer = walletFixture("stake");
const key = socialKeyFixture();
const claims: DelegationClaims = {
  version: 1, domain: "kalki.social.delegation.v1", actor: "6e689c27-7c0f-4fb8-8e32-2724bda94a10",
  id: "e54ab7a3-351e-40c7-b5af-25d3d4fc785a", publicKey: key.publicKey, address: signer.address,
  credentialType: "stake", credentialHash: signer.hash, origin: testAuthConfig.origin, environment: "preprod",
  scopes: ["profile.update"], notBefore: "2026-12-12T00:00:00.000Z", expiresAt: "2026-12-19T00:00:00.000Z", replaces: null,
};
const context = { actor: claims.actor, origin: claims.origin, environment: claims.environment };

describe("profile identity and canonical social signing", () => {
  it("normalizes case and rejects reserved handles, impersonations and unsafe profile data", () => {
    expect(registrationInput.parse({ ...initialProfile, handle: "Ada_Example" }).handle).toBe("ada_example");
    for (const handle of ["Kalki", "K4lki", "AD_M1N", "KalkiHelp", "_alice", "alice_", "u", "Αlice", "a/b"]) {
      expect(registrationInput.safeParse({ ...initialProfile, handle }).success, handle).toBe(false);
    }
    for (const displayName of ["Official Kalki", "Кalki Support", "Ådmin", "Name\u202e"]) {
      expect(registrationInput.safeParse({ ...initialProfile, handle: "alice", displayName }).success, displayName).toBe(false);
    }
    for (const website of ["javascript:alert(1)", "https://user:secret@example.test", "https:example.test"]) {
      expect(registrationInput.safeParse({ ...initialProfile, handle: "alice", website }).success).toBe(false);
    }
    expect(registrationInput.safeParse({ ...initialProfile, displayName: "அருள்", handle: "arul" }).success).toBe(true);
  });

  it("canonicalizes UTF-16 property order and rejects ambiguous values and unpaired surrogates", () => {
    const value = { "€": "Euro Sign", "\r": "CR", "דּ": "Hebrew Letter", "1": "One", "😀": "Emoji", "\u0080": "Control", "ö": "Latin Letter" };
    const expected = '{"\\r":"CR","1":"One","\u0080":"Control","ö":"Latin Letter","€":"Euro Sign","😀":"Emoji","דּ":"Hebrew Letter"}';
    expect(Buffer.from(canonicalBytes(value)).toString("utf8")).toBe(expected);
    for (const unsupported of [NaN, Infinity, 1.5, 2 ** 53, { missing: undefined }, Array(1), "\ud800", { "\udfff": true }]) {
      expect(() => canonicalJson(unsupported)).toThrow(TypeError);
    }
  });

  it("matches a fixed full-envelope SHA-256 and Ed25519 signature vector", () => {
    const expected = '{"actor":"6e689c27-7c0f-4fb8-8e32-2724bda94a10","clientCreatedAt":"2026-12-12T00:00:00.000Z","delegationId":"e54ab7a3-351e-40c7-b5af-25d3d4fc785a","domain":"kalki.social.v1","environment":"preprod","payload":{"bio":"Hello, Kalki!","displayName":"Ada Example","website":""},"seq":"1","type":"profile.update","version":1}';
    expect(canonicalJson(profileUpdate(claims))).toBe(expected);
    const decoded = decodeSignedEvent({
      canonical: expected,
      signature: "8d12a31be97f00354720733e8c913c64444c89fe6c9cec906036a8e22aa7f419a5c49c0314796e75b6b500d3f2f6ff666b748967402bc02f77ac261da875b606",
    });
    expect(decoded?.eventId).toBe("a096b2cb885a5b6f5d4d55d96ba053382c6803972d150d192a7efcc931efead3");
    expect(verifySocialEvent(decoded!, {
      ...claims, publicKey: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    }, context)).toBe(true);
  });

  it("checks the distinct CIP-8 wallet certificate and device proof of possession", () => {
    const proof = signer.proof(walletDelegationMessage(claims));
    const possession = key.possession(claims);
    expect(verifyDelegationCertificate(claims, proof, possession)).toEqual(claims);
    expect(verifyDelegationCertificate(claims, signer.proof("sign in"), possession)).toBeNull();
    expect(verifyDelegationCertificate(claims, walletFixture("stake").proof(walletDelegationMessage(claims)), possession)).toBeNull();
    expect(verifyDelegationCertificate(claims, proof, socialKeyFixture().possession(claims))).toBeNull();
    expect(verifyDelegationCertificate({ ...claims, origin: "https://other.example" }, proof, possession)).toBeNull();
    expect(verifyDelegationCertificate({ ...claims, scopes: ["token.transfer"] }, proof, possession)).toBeNull();
  });

  it("rejects tampering, wrong keys, forged actors and cross-origin or cross-environment signatures", () => {
    const event = profileUpdate(claims);
    const stored = key.event(event);
    expect(verifySocialEvent(decodeSignedEvent(stored)!, claims, context)).toBe(true);
    const forgedActor = { ...event, actor: claims.id };
    const test = (signed: ReturnType<typeof key.event>) => verifySocialEvent(decodeSignedEvent(signed)!, claims, context);
    expect(test({ ...stored, canonical: stored.canonical.replace("Hello", "Goodbye") })).toBe(false);
    expect(test(socialKeyFixture().event(event))).toBe(false);
    expect(test(key.event(forgedActor))).toBe(false);
    expect(test(key.event({ ...event, environment: "yaci:other" }))).toBe(false);
    expect(verifySocialEvent(decodeSignedEvent(stored)!, claims, { ...context, origin: "https://other.example" })).toBe(false);
  });

  it("rejects non-canonical input, unknown versions and financial action types", () => {
    const event = profileUpdate(claims);
    const signed = key.event(event);
    const ignored = signed.canonical.replace('"seq":"1"', '"seq":"9","seq":"1"');
    expect(decodeSignedEvent({ ...signed, canonical: ignored })).toBeNull();
    expect(decodeSignedEvent({ ...signed, canonical: signed.canonical + " " })).toBeNull();
    expect(decodeSignedEvent({ ...signed, canonical: canonicalJson({ ...event, version: 2 }) })).toBeNull();
    for (const type of ["payment.send", "token.transfer", "trade.execute", "publication.create"]) {
      expect(decodeSignedEvent({ ...signed, canonical: canonicalJson({ ...event, type }) })).toBeNull();
    }
    for (const seq of [0, "0", "-1", "01", "9223372036854775808"]) {
      expect(eventEnvelope.safeParse({ ...event, seq }).success).toBe(false);
    }
    expect(eventEnvelope.safeParse({ ...event, seq: "9223372036854775807" }).success).toBe(true);
  });

  it("rejects weak keys even if signed by the correct wallet", () => {
    const identityPoint = "01" + "00".repeat(31);
    const weakClaims = { ...claims, publicKey: identityPoint };
    const weakSignature = identityPoint + "00".repeat(32);
    const proof = signer.proof(walletDelegationMessage(weakClaims));
    expect(verifyDelegationCertificate(weakClaims, proof, weakSignature)).toBeNull();
    const event = decodeSignedEvent({ canonical: canonicalJson(profileUpdate(weakClaims)), signature: weakSignature });
    expect(verifySocialEvent(event!, weakClaims, context)).toBe(false);
  });

  it("uses the server time and exclusive expiration boundary, including revocation", () => {
    expect(delegationIsActive(claims, null, new Date("2026-12-11T23:59:59.999Z"))).toBe(false);
    expect(delegationIsActive(claims, null, new Date(claims.notBefore))).toBe(true);
    expect(delegationIsActive(claims, null, new Date("2026-12-18T23:59:59.999Z"))).toBe(true);
    expect(delegationIsActive(claims, new Date(claims.notBefore), new Date("2026-12-18T23:59:59.999Z"))).toBe(false);
    expect(delegationIsActive(claims, null, new Date(claims.expiresAt))).toBe(false);
  });
});
