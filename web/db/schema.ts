import { sql } from "drizzle-orm";
import {
  bigint, boolean, check, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey,
  text, timestamp, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import type { NetworkScope } from "@/lib/cardano/network";
import type { DelegationClaims } from "@/lib/social-signing/contracts";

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

export const profiles = pgTable("profiles", {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "restrict" }),
  handle: text().notNull().unique(),
  displayName: text("display_name").notNull(),
  bio: text().notNull(),
  website: text().notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [
  check("profiles_normalized_handle", sql`${t.handle} COLLATE "C" ~ '^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$'`),
]);

export const delegationChallenges = pgTable("delegation_challenges", {
  id: uuid().primaryKey(),
  sessionId: uuid("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
  profileId: uuid("profile_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  deviceId: uuid("device_id").notNull(),
  label: text().notNull(),
  claims: jsonb().$type<DelegationClaims>().notNull(),
  expiresAt: time("expires_at").notNull(),
  consumedAt: time("consumed_at"),
}, (t) => [
  index("delegation_challenges_expiry_idx").on(t.expiresAt),
  index("delegation_challenges_session_idx").on(t.sessionId),
]);

export const delegations = pgTable("delegations", {
  id: uuid().primaryKey(),
  profileId: uuid("profile_id").notNull().references(() => profiles.id, { onDelete: "restrict" }),
  deviceId: uuid("device_id").notNull(),
  label: text().notNull(),
  publicKey: text("public_key").notNull().unique(),
  claims: jsonb().$type<DelegationClaims>().notNull(),
  walletSignature: text("wallet_signature").notNull(),
  walletKey: text("wallet_key").notNull(),
  possession: text().notNull(),
  expiresAt: time("expires_at").notNull(),
  revokedAt: time("revoked_at"),
  lastSequence: bigint("last_sequence", { mode: "bigint" }).notNull().default(sql`0`),
}, (t) => [
  uniqueIndex("delegations_current_device_unique").on(t.profileId, t.deviceId).where(sql`${t.revokedAt} is null`),
  index("delegations_profile_idx").on(t.profileId),
  check("delegations_key_format", sql`${t.publicKey} ~ '^[a-f0-9]{64}$'`),
  check("delegations_last_sequence_nonnegative", sql`${t.lastSequence} >= 0`),
]);

export const socialEvents = pgTable("social_events", {
  id: text().primaryKey(),
  delegationId: uuid("delegation_id").notNull().references(() => delegations.id, { onDelete: "restrict" }),
  sequence: bigint({ mode: "bigint" }).notNull(),
  canonical: text().notNull(),
  signature: text().notNull(),
  acceptedAt: time("accepted_at").notNull(),
  projectionChanged: boolean("projection_changed").notNull().default(true),
}, (t) => [
  unique("social_events_delegation_sequence_unique").on(t.delegationId, t.sequence),
  check("social_events_sequence_positive", sql`${t.sequence} > 0`),
  check("social_events_hash_format", sql`${t.id} ~ '^[a-f0-9]{64}$'`),
]);

export const socialOutbox = pgTable("social_outbox", {
  eventId: text("event_id").primaryKey().references(() => socialEvents.id, { onDelete: "restrict" }),
  createdAt: time("created_at").notNull(),
});

export const publicationStatus = pgEnum("publication_status", ["active", "tombstoned"]);
export const publicationVisibility = pgEnum("publication_visibility", ["public", "hidden", "restricted"]);
export const mediaStatus = pgEnum("media_status", ["validating", "ready", "failed", "expired"]);

export const publications = pgTable("publications", {
  id: uuid().primaryKey(),
  authorProfileId: uuid("author_profile_id").notNull().references(() => profiles.id, { onDelete: "restrict" }),
  parentId: uuid("parent_publication_id"),
  rootId: uuid("root_publication_id"),
  quotedPublicationId: uuid("quoted_publication_id"),
  depth: integer().notNull(),
  status: publicationStatus().notNull().default("active"),
  visibility: publicationVisibility().notNull().default("public"),
  currentVersion: integer("current_version").notNull(),
  createdEventId: text("created_event_id").notNull().references(() => socialEvents.id, { onDelete: "restrict" }),
  latestEventId: text("latest_event_id").notNull().references(() => socialEvents.id, { onDelete: "restrict" }),
  createdAt: time("created_at").notNull(),
  updatedAt: time("updated_at").notNull(),
  deletedAt: time("deleted_at"),
}, (t) => [
  foreignKey({ name: "publications_parent_fk", columns: [t.parentId], foreignColumns: [t.id] }),
  foreignKey({ name: "publications_root_fk", columns: [t.rootId], foreignColumns: [t.id] }),
  foreignKey({ name: "publications_quote_fk", columns: [t.quotedPublicationId], foreignColumns: [t.id] }),
  check("publications_quote_shape", sql`${t.quotedPublicationId} is null or (${t.quotedPublicationId} <> ${t.id} and ${t.parentId} is null)`),
  index("publications_quote_active_idx").on(t.quotedPublicationId)
    .where(sql`${t.visibility} = 'public' and ${t.status} = 'active' and ${t.quotedPublicationId} is not null`),
  index("publications_feed_idx").on(t.createdAt.desc(), t.id.desc())
    .where(sql`${t.parentId} is null and ${t.visibility} = 'public' and ${t.status} = 'active'`),
  index("publications_author_idx").on(t.authorProfileId, t.createdAt.desc(), t.id.desc()),
  index("publications_parent_idx").on(t.parentId, t.createdAt, t.id),
  index("publications_root_idx").on(t.rootId),
  check("publications_thread_shape", sql`(${t.parentId} is null and ${t.rootId} is null and ${t.depth} = 0) or
    (${t.parentId} is not null and ${t.rootId} is not null and ${t.id} <> ${t.parentId} and ${t.id} <> ${t.rootId} and ${t.depth} between 1 and 10)`),
  check("publications_version_positive", sql`${t.currentVersion} >= 1`),
  check("publications_tombstone_time", sql`(${t.status} = 'tombstoned') = (${t.deletedAt} is not null)`),
]);

export const publicationVersions = pgTable("publication_versions", {
  publicationId: uuid("publication_id").notNull().references(() => publications.id, { onDelete: "restrict" }),
  version: integer().notNull(),
  content: text(),
  contentWarning: text("content_warning"),
  eventId: text("event_id").notNull().unique().references(() => socialEvents.id, { onDelete: "restrict" }),
  createdAt: time("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.publicationId, t.version] }),
  check("publication_versions_positive", sql`${t.version} >= 1`),
]);

export const media = pgTable("media", {
  id: uuid().primaryKey().defaultRandom(),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  provider: text().notNull(),
  providerFileId: text("provider_file_id"),
  cid: text(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  width: integer().notNull(),
  height: integer().notNull(),
  contentSha256: text("content_sha256").notNull(),
  status: mediaStatus().notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
  verifiedAt: time("verified_at"),
  expiresAt: time("expires_at").notNull(),
}, (t) => [
  index("media_owner_expiry_idx").on(t.ownerUserId, t.expiresAt),
  index("media_provider_file_idx").on(t.provider, t.providerFileId),
  check("media_safe_dimensions", sql`${t.width} between 1 and 4096 and ${t.height} between 1 and 4096 and
    ${t.width} * ${t.height} <= 12000000 and ${t.sizeBytes} between 1 and 4194304`),
  check("media_ready_fields", sql`${t.status} <> 'ready' or
    (${t.cid} is not null and ${t.verifiedAt} is not null and ${t.providerFileId} is not null)`),
]);

export const publicationMedia = pgTable("publication_media", {
  publicationId: uuid("publication_id").notNull(),
  version: integer().notNull(),
  mediaId: uuid("media_id").notNull().references(() => media.id, { onDelete: "restrict" }),
  position: integer().notNull(),
  altText: text("alt_text").notNull(),
}, (t) => [
  primaryKey({ columns: [t.publicationId, t.version, t.position] }),
  unique("publication_media_version_media_unique").on(t.publicationId, t.version, t.mediaId),
  index("publication_media_media_idx").on(t.mediaId),
  foreignKey({
    name: "publication_media_version_fk", columns: [t.publicationId, t.version],
    foreignColumns: [publicationVersions.publicationId, publicationVersions.version],
  }),
  check("publication_media_position", sql`${t.position} between 0 and 3`),
]);

export const publicationReactions = pgTable("publication_reactions", {
  publicationId: uuid("publication_id").notNull().references(() => publications.id),
  actorProfileId: uuid("actor_profile_id").notNull().references(() => profiles.id),
  reactionType: text("reaction_type").notNull().default("like"),
  eventId: text("event_id").notNull().references(() => socialEvents.id),
  createdAt: time("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.publicationId, t.actorProfileId, t.reactionType] }),
  check("publication_reactions_supported_type", sql`${t.reactionType} = 'like'`),
]);

export const follows = pgTable("follows", {
  followerProfileId: uuid("follower_profile_id").notNull().references(() => profiles.id),
  followingProfileId: uuid("following_profile_id").notNull().references(() => profiles.id),
  eventId: text("event_id").notNull().references(() => socialEvents.id),
  createdAt: time("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.followerProfileId, t.followingProfileId] }),
  check("follows_no_self", sql`${t.followerProfileId} <> ${t.followingProfileId}`),
  index("follows_incoming_page_idx").on(t.followingProfileId, t.createdAt.desc(), t.followerProfileId.desc()),
  index("follows_outgoing_page_idx").on(t.followerProfileId, t.createdAt.desc(), t.followingProfileId.desc()),
]);

export const reposts = pgTable("reposts", {
  id: uuid().primaryKey().defaultRandom(),
  actorProfileId: uuid("actor_profile_id").notNull().references(() => profiles.id),
  publicationId: uuid("publication_id").notNull().references(() => publications.id),
  createdEventId: text("created_event_id").notNull().references(() => socialEvents.id),
  latestEventId: text("latest_event_id").notNull().references(() => socialEvents.id),
  createdAt: time("created_at").notNull(),
  active: boolean().notNull().default(true),
}, (t) => [
  unique("reposts_actor_publication_unique").on(t.actorProfileId, t.publicationId),
  index("reposts_actor_activity_idx").on(t.actorProfileId, t.createdAt.desc(), t.id.desc()).where(sql`${t.active}`),
  index("reposts_publication_active_idx").on(t.publicationId).where(sql`${t.active}`),
]);

export const bookmarks = pgTable("bookmarks", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  publicationId: uuid("publication_id").notNull().references(() => publications.id),
  createdAt: time("created_at").notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.publicationId] }),
  index("bookmarks_page_idx").on(t.userId, t.createdAt.desc(), t.publicationId.desc()),
]);

export const profileBlocks = pgTable("profile_blocks", {
  ownerId: uuid("blocker_profile_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  targetId: uuid("blocked_profile_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  createdAt: time("created_at").notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.ownerId, t.targetId] }),
  check("profile_blocks_no_self", sql`${t.ownerId} <> ${t.targetId}`),
  index("profile_blocks_incoming_idx").on(t.targetId, t.ownerId),
  index("profile_blocks_page_idx").on(t.ownerId, t.createdAt.desc(), t.targetId.desc()),
]);

export const profileMutes = pgTable("profile_mutes", {
  ownerId: uuid("muting_profile_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  targetId: uuid("muted_profile_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  createdAt: time("created_at").notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.ownerId, t.targetId] }),
  check("profile_mutes_no_self", sql`${t.ownerId} <> ${t.targetId}`),
  index("profile_mutes_page_idx").on(t.ownerId, t.createdAt.desc(), t.targetId.desc()),
]);
