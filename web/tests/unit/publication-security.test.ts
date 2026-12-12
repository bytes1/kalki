// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "@/lib/social-signing/canonical";
import {
  delegationClaims, eventEnvelope, socialScopes, walletDelegationMessage, type DelegationClaims,
} from "@/lib/social-signing/contracts";
import { decodeSignedEvent, verifyDelegationCertificate, verifySocialEvent } from "@/lib/social-signing/verify";
import { cidSchema, publicationBody, publicationLimit } from "@/lib/publications/contracts";
import { decodeCursor, encodeCursor } from "@/lib/publications/cursor";
import { socialKeyFixture } from "../fixtures/social";
import { testAuthConfig, walletFixture } from "../fixtures/wallet";

const realCid = "bafkreicvhjv5mipe2mk4uiq77tg5ykl7qevnj43ubonhtfj5jcseflxvsm";
const body = { content: "Kalki post", contentWarning: null, attachments: [] };
const key = socialKeyFixture();
const wallet = walletFixture();
const oldClaims: DelegationClaims = {
  id: randomUUID(), actor: randomUUID(), version: 1, domain: "kalki.social.delegation.v1",
  origin: testAuthConfig.origin, environment: "preprod", address: wallet.address,
  credentialType: "payment", credentialHash: wallet.hash, publicKey: key.publicKey,
  scopes: ["profile.update"], notBefore: "2026-12-12T00:00:00.000Z",
  expiresAt: "2026-12-19T00:00:00.000Z", replaces: null,
};
const header = {
  actor: oldClaims.actor, delegationId: oldClaims.id, version: 1, domain: "kalki.social.v1",
  environment: "preprod", seq: "1", clientCreatedAt: "2026-12-12T00:00:00.000Z",
};

describe("publication contracts and capability verification", () => {
  it("accepts text and image-only bodies while rejecting blank or overlong content and inaccessible images", () => {
    expect(publicationBody.safeParse(body).success).toBe(true);
    expect(publicationBody.safeParse({ ...body, content: " \n " }).success).toBe(false);
    expect(publicationBody.safeParse({ ...body, content: "😀".repeat(publicationLimit) }).success).toBe(true);
    expect(publicationBody.safeParse({ ...body, content: "😀".repeat(publicationLimit + 1) }).success).toBe(false);
    const image = { mediaId: randomUUID(), cid: realCid, position: 0, altText: "A blue circle" };
    expect(publicationBody.safeParse({ ...body, content: "", attachments: [image] }).success).toBe(true);
    for (const attachments of [[{ ...image, altText: "" }], [{ ...image, cid: "https://evil.test/a" }],
      [{ ...image, position: 1 }], [image, { ...image, position: 1 }]]) {
      expect(publicationBody.safeParse({ ...body, attachments }).success).toBe(false);
    }
    expect(cidSchema.safeParse(realCid).success).toBe(true);
    expect(cidSchema.safeParse("bafkfake").success).toBe(false);
  });

  it("uses distinct exact payload schemas for creating, replying, editing and deleting", () => {
    const publicationId = randomUUID();
    expect(eventEnvelope.safeParse({ ...header, type: "publication.create", payload: { ...body, publicationId } }).success).toBe(true);
    expect(eventEnvelope.safeParse({ ...header, type: "publication.create", payload: { ...body, publicationId, visibility: "restricted" } }).success).toBe(false);
    for (const [type, payload] of [
      ["reply.create", { ...body, publicationId, parentPublicationId: randomUUID() }],
      ["publication.edit", { ...body, publicationId, expectedVersion: 1 }],
      ["publication.delete", { publicationId, expectedVersion: 1 }],
    ] as const) {
      expect(eventEnvelope.safeParse({ ...header, type, payload }).success).toBe(true);
      expect(eventEnvelope.safeParse({ ...header, type, payload: { ...payload, rootPublicationId: randomUUID() } }).success).toBe(false);
    }
    expect(eventEnvelope.safeParse({ ...header, type: "publication.delete", payload: { publicationId, expectedVersion: 0 } }).success).toBe(false);
  });

  it("retains the original wallet message and denies publication rights unless signed again", () => {
    const { actor, origin, environment } = oldClaims;
    const proof = wallet.proof(walletDelegationMessage(oldClaims));
    expect(walletDelegationMessage(oldClaims)).toBe("Authorize Kalki social profile updates\n\n" + canonicalJson(oldClaims));
    expect(verifyDelegationCertificate(oldClaims, proof, key.possession(oldClaims))).toEqual(oldClaims);
    const envelope = eventEnvelope.parse({ ...header, type: "publication.create", payload: { ...body, publicationId: randomUUID() } });
    const event = decodeSignedEvent(key.event(envelope))!;
    expect(verifySocialEvent(event, oldClaims, { actor, origin, environment })).toBe(false);
    const fresh = { ...oldClaims, scopes: [...socialScopes] };
    expect(verifyDelegationCertificate(fresh, proof, key.possession(fresh))).toBeNull();
    const newProof = wallet.proof(walletDelegationMessage(fresh));
    expect(verifyDelegationCertificate(fresh, newProof, key.possession(fresh))).toEqual(fresh);
    expect(verifySocialEvent(event, fresh, { actor, origin, environment })).toBe(true);
    expect(verifySocialEvent(event, { ...fresh, scopes: ["publication.edit"] }, { actor, origin, environment })).toBe(false);
    expect(delegationClaims.safeParse({ ...fresh, scopes: ["publication.create", "publication.create"] }).success).toBe(false);
    expect(delegationClaims.safeParse({ ...fresh, scopes: ["*", "trade.execute"] }).success).toBe(false);
  });

  it("rejects non-canonical and malformed cursor keys", () => {
    const key = { at: "2026-12-12T00:00:00.100Z", id: randomUUID() };
    expect(decodeCursor(encodeCursor(key))).toEqual(key);
    for (const invalid of ["", encodeCursor(key) + "=", Buffer.from(JSON.stringify({ ...key, offset: 999 })).toString("base64url"),
      Buffer.from(JSON.stringify({ ...key, at: "2026-02-31T00:00:00.100Z" })).toString("base64url")]) {
      expect(() => decodeCursor(invalid)).toThrow("cursor is invalid");
    }
  });
});
