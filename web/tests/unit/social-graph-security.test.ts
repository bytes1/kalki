// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "@/lib/social-signing/canonical";
import { delegationClaims, eventEnvelope, publishingScopes, socialScopes, walletDelegationMessage, type DelegationClaims } from "@/lib/social-signing/contracts";
import { decodeSignedEvent, verifyDelegationCertificate, verifySocialEvent } from "@/lib/social-signing/verify";
import { socialKeyFixture } from "../fixtures/social";
import { testAuthConfig, walletFixture } from "../fixtures/wallet";

const wallet = walletFixture();
const signer = socialKeyFixture();
const claims: DelegationClaims = {
  version: 1, domain: "kalki.social.delegation.v1", origin: testAuthConfig.origin, environment: "preprod",
  id: randomUUID(), actor: randomUUID(), address: wallet.address, credentialType: "payment", credentialHash: wallet.hash,
  publicKey: signer.publicKey, scopes: [...publishingScopes], replaces: null,
  notBefore: "2026-12-10T00:00:00.000Z", expiresAt: "2026-12-17T00:00:00.000Z",
};
const header = {
  version: 1, domain: "kalki.social.v1", clientCreatedAt: "2026-12-12T00:00:00.000Z",
  environment: claims.environment, actor: claims.actor, delegationId: claims.id, seq: "1",
};

describe("signed social graph protocol", () => {
  it("accepts explicit edge state events and rejects other payloads and all private actions", () => {
    const publicationId = randomUUID();
    for (const type of ["reaction.like", "reaction.unlike", "repost.create", "repost.delete"]) {
      expect(eventEnvelope.safeParse({ ...header, type, payload: { publicationId } }).success).toBe(true);
      expect(eventEnvelope.safeParse({ ...header, type, payload: { publicationId, active: true } }).success).toBe(false);
    }
    for (const type of ["follow.create", "follow.delete"]) {
      expect(eventEnvelope.safeParse({ ...header, type, payload: { targetProfileId: randomUUID() } }).success).toBe(true);
      expect(eventEnvelope.safeParse({ ...header, type, payload: { publicationId } }).success).toBe(false);
    }
    for (const type of ["reaction.toggle", "block.create", "mute.create", "bookmark.create", "payment.send"]) {
      expect(eventEnvelope.safeParse({ ...header, type, payload: { publicationId } }).success).toBe(false);
      expect(delegationClaims.safeParse({ ...claims, scopes: [type] }).success).toBe(false);
    }
  });

  it("preserves publishing certificate bytes and requires a valid fresh signature for expanded scopes", () => {
    expect(walletDelegationMessage(claims)).toBe("Authorize Kalki social publishing\n\n" + canonicalJson(claims));
    const oldProof = wallet.proof(walletDelegationMessage(claims));
    const next = { ...claims, scopes: [...socialScopes] };
    const payload = { publicationId: randomUUID() };
    const event = decodeSignedEvent(signer.event(eventEnvelope.parse({ ...header, type: "reaction.like", payload })))!;
    const context = { actor: claims.actor, origin: claims.origin, environment: claims.environment };
    expect(verifySocialEvent(event, claims, context)).toBe(false);
    expect(verifyDelegationCertificate(next, oldProof, signer.possession(next))).toBeNull();
    const proof = wallet.proof(walletDelegationMessage(next));
    expect(verifyDelegationCertificate(next, proof, signer.possession(next))).toEqual(next);
    expect(verifySocialEvent(event, next, context)).toBe(true);
    expect(verifySocialEvent(event, { ...next, scopes: ["reaction.unlike"] }, context)).toBe(false);
    expect(verifySocialEvent(event, next, { ...context, actor: randomUUID() })).toBe(false);
    expect(verifySocialEvent({ ...event, signature: "0".repeat(128) }, next, context)).toBe(false);
  });

  it("binds quote targets to creation and rejects attempts to replace the reference in an edit", () => {
    const payload = { publicationId: randomUUID(), quotedPublicationId: randomUUID(), content: "Commentary", attachments: [], contentWarning: null };
    expect(eventEnvelope.safeParse({ ...header, type: "publication.quote", payload }).success).toBe(true);
    expect(eventEnvelope.safeParse({ ...header, type: "publication.edit", payload: { ...payload, expectedVersion: 1 } }).success).toBe(false);
    const signed = signer.event(eventEnvelope.parse({ ...header, type: "publication.quote", payload }));
    const changed = decodeSignedEvent({ ...signed, canonical: signed.canonical.replace(payload.quotedPublicationId, randomUUID()) })!;
    expect(verifySocialEvent(changed, { ...claims, scopes: ["publication.quote"] }, claims)).toBe(false);
  });
});
