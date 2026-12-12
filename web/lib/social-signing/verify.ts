import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { hex } from "@scure/base";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { verifyWalletSignature, type WalletProof } from "@/lib/cardano/signatures";
import { canonicalJson } from "./canonical";
import {
  delegationClaims, eventEnvelope, maxEventBytes, possessionMessage, signedEventInput, walletDelegationMessage,
  type DelegationClaims,
} from "./contracts";

function verifyEd25519(publicKey: string, bytes: Uint8Array, signature: string) {
  if (!/^[a-f0-9]{64}$/.test(publicKey) || !/^[a-f0-9]{128}$/.test(signature)) return false;
  try {
    return ed25519.verify(hex.decode(signature), bytes, hex.decode(publicKey), { zip215: false });
  } catch {
    return false;
  }
}

export function verifyDelegationCertificate(input: unknown, proof: WalletProof, possession: string) {
  const checked = delegationClaims.safeParse(input);
  if (!checked.success) return null;
  const claims = checked.data;
  const signer = parseCardanoAddress(claims.address);
  if (!signer || signer.address !== claims.address || signer.networkId !== 0 ||
    signer.kind !== claims.credentialType || signer.credentialHash !== claims.credentialHash ||
    !verifyWalletSignature(proof, walletDelegationMessage(claims), signer) ||
    !verifyEd25519(claims.publicKey, possessionMessage(claims), possession)) return null;
  return claims;
}

export function decodeSignedEvent(input: unknown) {
  const checked = signedEventInput.safeParse(input);
  if (!checked.success) return null;
  const { canonical, signature } = checked.data;
  const bytes = new TextEncoder().encode(canonical);
  if (bytes.length > maxEventBytes) return null;
  try {
    const parsed = eventEnvelope.safeParse(JSON.parse(canonical));
    if (!parsed.success || canonicalJson(parsed.data) !== canonical) return null;
    return { envelope: parsed.data, canonical, signature, bytes, eventId: createHash("sha256").update(bytes).digest("hex") };
  } catch {
    return null;
  }
}

type DecodedEvent = NonNullable<ReturnType<typeof decodeSignedEvent>>;

export function verifySocialEvent(event: DecodedEvent, claims: DelegationClaims, context: {
  actor: string;
  origin: string;
  environment: string;
}) {
  const { envelope } = event;
  return envelope.actor === context.actor && claims.actor === context.actor &&
    claims.origin === context.origin && claims.environment === context.environment &&
    envelope.environment === context.environment && envelope.delegationId === claims.id &&
    claims.scopes.includes(envelope.type) && verifyEd25519(claims.publicKey, event.bytes, event.signature);
}

export function delegationIsActive(claims: DelegationClaims, revokedAt: Date | null, now: Date) {
  return !revokedAt && now.getTime() >= Date.parse(claims.notBefore) && now.getTime() < Date.parse(claims.expiresAt);
}
