import { sql } from "drizzle-orm";
import {
  boolean, check, foreignKey, index, integer, pgEnum, pgTable, primaryKey,
  text, timestamp, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import type { NetworkScope } from "@/lib/cardano/network";

const time = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
export const userStatus = pgEnum("user_status", ["active", "suspended", "disabled"]);
export const walletCredential = pgEnum("wallet_credential", ["payment", "stake"]);

export const users = pgTable("users", {
  id: uuid().primaryKey().defaultRandom(),
  status: userStatus().notNull().default("active"),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
  lastLoginAt: time("last_login_at"),
});

export const wallets = pgTable("wallets", {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  networkScope: text("network_scope").$type<NetworkScope>().notNull(),
  credentialType: walletCredential("credential_type").notNull(),
  credentialHash: text("credential_hash").notNull(),
  verifiedAddress: text("verified_address").notNull(),
  paymentAddress: text("payment_address"),
  stakeAddress: text("stake_address"),
  walletProvider: text("wallet_provider"),
  isPrimary: boolean("is_primary").notNull().default(true),
  verifiedAt: time("verified_at").notNull().defaultNow(),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [
  unique("wallets_identity_unique").on(t.networkScope, t.credentialType, t.credentialHash),
  unique("wallets_id_user_unique").on(t.id, t.userId),
  uniqueIndex("wallets_one_primary_per_user").on(t.userId).where(sql`${t.isPrimary}`),
  index("wallets_user_idx").on(t.userId),
  check("wallets_hash_format", sql`${t.credentialHash} ~ '^[a-f0-9]{56}$'`),
]);

export const authChallenges = pgTable("auth_challenges", {
  id: uuid().primaryKey(),
  nonceHash: text("nonce_hash").notNull().unique(),
  message: text().notNull(),
  expectedAddress: text("expected_address").notNull(),
  expectedCredentialType: walletCredential("expected_credential_type").notNull(),
  expectedCredentialHash: text("expected_credential_hash").notNull(),
  networkScope: text("network_scope").$type<NetworkScope>().notNull(),
  browserBindingHash: text("browser_binding_hash").notNull(),
  createdAt: time("created_at").notNull(),
  expiresAt: time("expires_at").notNull(),
  consumedAt: time("consumed_at"),
}, (t) => [
  index("auth_challenges_expiry_idx").on(t.expiresAt),
  check("auth_challenges_expiry_order", sql`${t.expiresAt} > ${t.createdAt}`),
  check("auth_challenges_hash_format", sql`${t.nonceHash} ~ '^[a-f0-9]{64}$' and ${t.browserBindingHash} ~ '^[a-f0-9]{64}$' and ${t.expectedCredentialHash} ~ '^[a-f0-9]{56}$'`),
]);

export const sessions = pgTable("sessions", {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  walletId: uuid("wallet_id").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: time("created_at").notNull(),
  expiresAt: time("expires_at").notNull(),
  lastSeenAt: time("last_seen_at").notNull(),
  revokedAt: time("revoked_at"),
}, (t) => [
  foreignKey({
    columns: [t.walletId, t.userId], foreignColumns: [wallets.id, wallets.userId],
    name: "sessions_wallet_owner_fk",
  }).onDelete("cascade"),
  index("sessions_user_idx").on(t.userId),
  index("sessions_expiry_idx").on(t.expiresAt),
  check("sessions_hash_format", sql`${t.tokenHash} ~ '^[a-f0-9]{64}$'`),
  check("sessions_expiry_order", sql`${t.expiresAt} > ${t.createdAt}`),
]);

export const authRateLimits = pgTable("auth_rate_limits", {
  key: text().notNull(),
  windowStart: time("window_start").notNull(),
  expiresAt: time("expires_at").notNull(),
  count: integer().notNull().default(1),
}, (t) => [
  primaryKey({ columns: [t.key, t.windowStart] }),
  index("auth_rate_limits_expiry_idx").on(t.expiresAt),
]);
