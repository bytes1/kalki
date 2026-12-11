import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { parseCardanoAddress } from "@/lib/cardano/address";
import type { authChallenges } from "@/db/schema";
import type { readAuthEnvironment } from "@/lib/env/server";
import { AuthFailure } from "./errors";

export type AuthEnvironment = ReturnType<typeof readAuthEnvironment>;
type StoredChallenge = typeof authChallenges.$inferSelect;

export const opaqueToken = () => randomBytes(32).toString("base64url");
export const isOpaqueToken = (token: string | undefined): token is string =>
  typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

export function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function bindingMatches(binding: string | undefined, expected: string) {
  return isOpaqueToken(binding) && /^[0-9a-f]{64}$/.test(expected) &&
    timingSafeEqual(Buffer.from(digest(binding), "hex"), Buffer.from(expected, "hex"));
}

function formatMessage(fields: {
  id: string;
  address: string;
  nonce: string;
  issuedAt: Date;
  expiresAt: Date;
}, config: AuthEnvironment) {
  return [
    "Sign in to Kalki", "",
    "Version: kalki.login.v1",
    "Domain: " + config.domain,
    "URI: " + config.origin,
    "Purpose: Authenticate to Kalki",
    "Address: " + fields.address,
    "Network scope: " + config.scope,
    "Challenge ID: " + fields.id,
    "Nonce: " + fields.nonce,
    "Issued At: " + fields.issuedAt.toISOString(),
    "Expiration Time: " + fields.expiresAt.toISOString(),
    "",
    "This signature does not initiate a blockchain transaction or authorize spending.",
  ].join("\n");
}

export function prepareChallenge(address: string, binding: string, config: AuthEnvironment, issuedAt = new Date()) {
  const signer = parseCardanoAddress(address);
  if (signer?.networkId !== 0 || !signer.credentialHash) {
    throw new AuthFailure(422, "INVALID_ADDRESS", "Choose a supported Cardano testnet key address.");
  }
  const id = randomUUID();
  const nonce = randomBytes(32).toString("hex");
  const expiresAt = new Date(issuedAt.getTime() + config.challengeTtl * 1000);
  return {
    id,
    nonceHash: digest(nonce),
    message: formatMessage({ id, address: signer.address, nonce, issuedAt, expiresAt }, config),
    expectedAddress: signer.address,
    expectedCredentialHash: signer.credentialHash,
    expectedCredentialType: signer.kind,
    networkScope: config.scope,
    browserBindingHash: digest(binding),
    createdAt: issuedAt,
    expiresAt,
  } satisfies typeof authChallenges.$inferInsert;
}

export const invalidChallenge = () =>
  new AuthFailure(401, "CHALLENGE_INVALID", "This sign-in request is invalid or expired. Start a new sign-in.");

export function validateChallenge(row: StoredChallenge | undefined, binding: string | undefined, config: AuthEnvironment, now = new Date()) {
  if (!row || row.consumedAt || row.expiresAt <= now || row.networkScope !== config.scope ||
      !bindingMatches(binding, row.browserBindingHash)) throw invalidChallenge();
  const nonce = /^Nonce: ([0-9a-f]{64})$/m.exec(row.message)?.[1];
  const address = parseCardanoAddress(row.expectedAddress);
  if (!nonce || digest(nonce) !== row.nonceHash || address?.networkId !== 0 ||
      address.kind !== row.expectedCredentialType || address.credentialHash !== row.expectedCredentialHash ||
      row.message !== formatMessage({
        id: row.id, address: address.address, nonce,
        issuedAt: row.createdAt, expiresAt: row.expiresAt,
      }, config)) throw invalidChallenge();
  return { row, address };
}
