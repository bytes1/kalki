import { z } from "zod";
import { isNetworkScope, type NetworkScope } from "@/lib/cardano/network";
import { canonicalJson } from "./canonical";

const reserved = new Set([
  "admin", "administrator", "api", "app", "assets", "auth", "billing", "bookmarks",
  "cardano", "communities", "contact", "developer", "devnet", "docs", "explore", "favicon",
  "finance", "help", "home", "kalki", "leaderboard", "login", "logout", "market", "messages",
  "moderator", "next", "notifications", "official", "perpetuals", "post", "predict", "profile",
  "public", "root", "security", "settings", "signup", "staff", "support", "system", "trade",
  "session", "testnet", "user", "users", "verified", "wallet", "wallets",
]);

const confusables: Record<string, string> = {
  а: "a", с: "c", ԁ: "d", е: "e", і: "i", ј: "j", к: "k", ӏ: "l", м: "m",
  о: "o", р: "p", ѕ: "s", т: "t", х: "x", у: "y", α: "a", ε: "e", ι: "i",
  κ: "k", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x",
};
const lookalikeDigits: Record<string, string> = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t" };

function protectedIdentity(value: string) {
  const compact = Array.from(value.normalize("NFKD").toLowerCase(), (glyph) => confusables[glyph] ?? glyph)
    .join("").replace(/[^a-z0-9]/g, "");
  const letters = compact.replace(/[013457]/g, (digit) => lookalikeDigits[digit]);
  return reserved.has(compact) || reserved.has(letters) || /^(?:officialkalki|kalki|cardano)/.test(letters) ||
    /^(?:official|support|admin|moderator|security)(?:team|help|desk|staff|[0-9]+)$/.test(compact);
}

const safeText = (value: string) => value.isWellFormed() && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}]/u.test(value);
export const handleFormat = z.string().regex(/^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/, "Use 3–24 letters, digits or interior underscores.");
export function normalizeHandle(value: string) {
  return /^[A-Za-z0-9_]+$/.test(value) ? value.toLowerCase() : value;
}
const availableHandle = handleFormat.refine((value) => !protectedIdentity(value), "This username is reserved.");
const website = z.string().max(300).refine((value) => {
  if (!value) return true;
  if (!safeText(value) || !/^https?:\/\//i.test(value) || /\s/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
}, "Enter a valid http or https URL.");

export const profileFields = z.strictObject({
  displayName: z.string().min(1).max(60).refine((value) =>
    safeText(value) && !/[\r\n\t]/.test(value) && value === value.trim() && !protectedIdentity(value),
  "Use a display name that does not imitate an official account."),
  bio: z.string().max(280).refine(safeText),
  website,
});
export const registrationInput = profileFields.extend({
  handle: z.string().max(24).transform(normalizeHandle).pipe(availableHandle),
});
export type ProfileFields = z.infer<typeof profileFields>;
export type PublicProfile = ProfileFields & { id: string; handle: string; createdAt: string; updatedAt: string };

export const publicId = z.uuid().regex(/^[0-9a-f-]+$/);
const publicKey = z.string().regex(/^[0-9a-f]{64}$/);
const signature = z.string().regex(/^[0-9a-f]{128}$/);
const network = z.custom<NetworkScope>((value) => typeof value === "string" && isNetworkScope(value));
const date = z.iso.datetime({ precision: 3 }).refine((value) =>
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value,
);
const sequence = z.string().regex(/^[1-9][0-9]{0,18}$/).refine((value) =>
  value.length < 19 || value <= "9223372036854775807",
);

export const profileUpdateScope = "profile.update";
export const socialVersion = 1;

export const delegationClaims = z.strictObject({
  version: z.literal(socialVersion),
  domain: z.literal("kalki.social.delegation.v1"),
  id: publicId,
  actor: publicId,
  origin: z.string().max(300).refine((value) => URL.canParse(value) && new URL(value).origin === value),
  environment: network,
  address: z.string().min(1).max(160),
  credentialType: z.enum(["payment", "stake"]),
  credentialHash: z.string().regex(/^[0-9a-f]{56}$/),
  publicKey,
  scopes: z.tuple([z.literal(profileUpdateScope)]),
  notBefore: date,
  expiresAt: date,
  replaces: publicId.nullable(),
}).refine(({ expiresAt, notBefore }) => Date.parse(expiresAt) > Date.parse(notBefore));

export const issueDelegationInput = z.strictObject({
  deviceId: publicId,
  label: z.string().trim().min(1).max(60).refine((value) => safeText(value) && !/[\r\n\t]/.test(value)),
  publicKey,
  replaces: publicId.nullable(),
});

const hexProof = (max: number) => z.string().max(max).regex(/^(?:[a-f0-9]{2})+$/i);
export const completeDelegationInput = z.strictObject({
  challengeId: publicId,
  signature: hexProof(8192),
  key: hexProof(2048),
  possession: signature,
});

export type DelegationClaims = z.infer<typeof delegationClaims>;
export type DelegationChallenge = {
  claims: DelegationClaims;
  challengeExpiresAt: string;
};

export type AuthorizedDevice = {
  id: string;
  deviceId: string;
  label: string;
  publicKey: string;
  scopes: [typeof profileUpdateScope];
  expiresAt: string;
  revokedAt: string | null;
  active: boolean;
  lastSequence: string;
};

export const eventEnvelope = z.strictObject({
  version: z.literal(socialVersion),
  domain: z.literal("kalki.social.v1"),
  environment: network,
  actor: publicId,
  delegationId: publicId,
  seq: sequence,
  type: z.literal(profileUpdateScope),
  payload: profileFields,
  clientCreatedAt: date,
});

export const signedEventInput = z.strictObject({
  canonical: z.string().max(4_096),
  signature,
});

export type SocialEvent = z.infer<typeof eventEnvelope>;
export type SignedEvent = z.infer<typeof signedEventInput>;
export type EventReceipt = { eventId: string; acceptedAt: string };

export function walletDelegationMessage(claims: DelegationClaims) {
  return "Authorize Kalki social profile updates\n\n" + canonicalJson(claims);
}

export function possessionMessage(claims: DelegationClaims) {
  return new TextEncoder().encode("kalki.social.possession.v1\n" + canonicalJson(claims));
}
