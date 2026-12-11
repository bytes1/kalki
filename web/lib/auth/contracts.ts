import { z } from "zod";
import type { NetworkScope } from "@/lib/cardano/network";
import type { CredentialType } from "@/lib/cardano/address";

export type WalletSession = {
  verifiedAddress: string;
  credentialType: CredentialType;
  networkScope: NetworkScope;
  walletProvider: string | null;
  expiresAt: string;
};

export type AuthErrorCode =
  | "BAD_REQUEST" | "BODY_TOO_LARGE" | "ORIGIN_REJECTED" | "INVALID_ADDRESS"
  | "CHALLENGE_INVALID" | "SIGNATURE_INVALID" | "ACCOUNT_UNAVAILABLE"
  | "AUTH_REQUIRED" | "RATE_LIMITED" | "AUTH_UNAVAILABLE";

const hex = (max: number) => z.string().max(max).regex(/^(?:[0-9a-f]{2})+$/i);

export const challengeRequest = z.strictObject({ address: z.string().min(1).max(160) });
export const verificationRequest = z.strictObject({
  challengeId: z.uuid(),
  signature: hex(8192),
  key: hex(2048),
  walletProvider: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/i).optional(),
});
export const logoutRequest = z.strictObject({});

export type Challenge = { id: string; message: string; address: string; expiresAt: string };
