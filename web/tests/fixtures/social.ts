import { generateKeyPairSync, sign } from "node:crypto";
import { canonicalJson } from "@/lib/social-signing/canonical";
import { possessionMessage, type DelegationClaims, type SocialEvent } from "@/lib/social-signing/contracts";

export const initialProfile = { displayName: "Ada Example", bio: "Hello, Kalki!", website: "" };

export function socialKeyFixture() {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex");
  return {
    publicKey,
    possession: (claims: DelegationClaims) => sign(null, possessionMessage(claims), pair.privateKey).toString("hex"),
    event(envelope: SocialEvent) {
      const canonical = canonicalJson(envelope);
      return { canonical, signature: sign(null, Buffer.from(canonical), pair.privateKey).toString("hex") };
    },
  };
}

export function profileUpdate(claims: DelegationClaims, seq = "1", payload = initialProfile): SocialEvent {
  return {
    version: 1, domain: "kalki.social.v1", environment: claims.environment, actor: claims.actor,
    delegationId: claims.id, seq, type: "profile.update", payload, clientCreatedAt: "2026-12-12T00:00:00.000Z",
  };
}
