import { sql } from "drizzle-orm";
import {
  bigint, boolean, check, foreignKey, index, integer, jsonb, numeric, pgEnum, pgTable, primaryKey,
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

export const paymentStatus = pgEnum("payment_status", [
  "created", "awaiting_approval", "submission_uncertain", "submitted", "included", "confirmed",
  "cancelled", "expired", "failed", "reconciliation_required",
]);
export const paymentType = pgEnum("payment_type", ["transfer", "publication_tip", "creator_tip", "payment_request"]);

export const paymentDestinations = pgTable("payment_destinations", {
  id: uuid().primaryKey().defaultRandom(),
  profileId: uuid("profile_id").notNull().references(() => profiles.id),
  network: text().notNull().default("preprod"),
  address: text().notNull(),
  credentialHash: text("credential_hash").notNull(),
  evidence: jsonb().notNull(),
  version: integer().notNull(),
  verifiedAt: time("verified_at").notNull().defaultNow(),
  disabledAt: time("disabled_at"),
}, (t) => [
  unique("payment_destination_version_unique").on(t.profileId, t.network, t.version),
  uniqueIndex("payment_destination_active_unique").on(t.profileId, t.network).where(sql`${t.disabledAt} is null`),
  check("payment_destination_network", sql`${t.network} = 'preprod'`),
]);

export const paymentChallenges = pgTable("payment_challenges", {
  id: uuid().primaryKey(),
  sessionId: uuid("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
  profileId: uuid("profile_id").notNull().references(() => profiles.id),
  identityAddress: text("identity_address").notNull(),
  address: text().notNull(),
  action: text().$type<"set" | "disable">().notNull(),
  revision: text().notNull(),
  message: text().notNull(),
  expiresAt: time("expires_at").notNull(),
  consumedAt: time("consumed_at"),
}, (t) => [index("payment_challenge_expiry_idx").on(t.expiresAt)]);

export const paymentRequests = pgTable("payment_requests", {
  id: uuid().primaryKey().defaultRandom(),
  token: text().notNull().unique(),
  creatorProfileId: uuid("creator_profile_id").notNull().references(() => profiles.id),
  destinationId: uuid("destination_id").notNull().references(() => paymentDestinations.id),
  asset: text().notNull(),
  amount: numeric({ precision: 20, scale: 0 }).notNull(),
  description: text().notNull(),
  expiresAt: time("expires_at").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
  fulfilledAt: time("fulfilled_at"),
  cancelledAt: time("cancelled_at"),
}, (t) => [check("payment_request_amount", sql`${t.amount} > 0`), index("payment_request_owner_idx").on(t.creatorProfileId, t.createdAt)]);

export const paymentIntents = pgTable("payment_intents", {
  id: uuid().primaryKey(),
  senderUserId: uuid("sender_user_id").notNull().references(() => users.id),
  senderProfileId: uuid("sender_profile_id").notNull().references(() => profiles.id),
  senderAddress: text("sender_address").notNull(),
  senderCredential: text("sender_credential").notNull(),
  senderMessage: text("sender_message").notNull(),
  senderProof: jsonb("sender_proof"),
  recipientProfileId: uuid("recipient_profile_id").notNull().references(() => profiles.id),
  destinationId: uuid("destination_id").notNull().references(() => paymentDestinations.id),
  recipientAddress: text("recipient_address").notNull(),
  type: paymentType().notNull(),
  publicationId: uuid("publication_id").references(() => publications.id),
  requestId: uuid("request_id").references(() => paymentRequests.id),
  network: text().notNull().default("preprod"),
  asset: text().notNull(),
  amount: numeric({ precision: 20, scale: 0 }).notNull(),
  minimumLovelace: numeric("minimum_lovelace", { precision: 20, scale: 0 }),
  outputLovelace: numeric("output_lovelace", { precision: 20, scale: 0 }),
  fee: numeric({ precision: 20, scale: 0 }),
  txHash: text("tx_hash").unique(),
  unsigned: text(),
  expiresSlot: integer("expires_slot"),
  status: paymentStatus().notNull().default("created"),
  confirmations: integer().notNull().default(0),
  reconcileVersion: integer("reconcile_version").notNull().default(0),
  createdAt: time("created_at").notNull().defaultNow(),
  expiresAt: time("expires_at").notNull(),
  submittedAt: time("submitted_at"),
  confirmedAt: time("confirmed_at"),
}, (t) => [
  check("payment_intent_scope", sql`${t.network} = 'preprod' and ${t.amount} > 0 and ${t.senderProfileId} <> ${t.recipientProfileId}`),
  index("payment_sender_history_idx").on(t.senderUserId, t.createdAt.desc(), t.id.desc()),
  index("payment_recipient_history_idx").on(t.recipientProfileId, t.createdAt.desc(), t.id.desc()),
  index("payment_confirmed_tips_idx").on(t.publicationId, t.asset).where(sql`${t.status} = 'confirmed'`),
  uniqueIndex("payment_request_open_intent_unique").on(t.requestId).where(sql`${t.requestId} is not null and ${t.status} not in ('failed', 'cancelled', 'expired')`),
]);

export const paymentReceipts = pgTable("payment_receipts", {
  intentId: uuid("intent_id").primaryKey().references(() => paymentIntents.id),
  network: text().notNull(),
  txHash: text("tx_hash").notNull(),
  outputIndex: integer("output_index").notNull(),
  asset: text().notNull(),
  amount: numeric({ precision: 20, scale: 0 }).notNull(),
  recipientAddress: text("recipient_address").notNull(),
  blockHash: text("block_hash").notNull(),
  blockHeight: integer("block_height").notNull(),
  confirmedAt: time("confirmed_at").notNull(),
}, (t) => [unique("payment_receipts_output_unique").on(t.network, t.txHash, t.outputIndex)]);

export const onchainProfileStatus = pgEnum("onchain_profile_status", [
  "awaiting_approval", "submission_uncertain", "pending", "confirmed", "ownership_unverified", "failed",
]);
export const onchainUpdateStatus = pgEnum("onchain_update_status", [
  "awaiting_approval", "submission_uncertain", "pending", "confirmed", "failed",
]);

export const onchainProfileChallenges = pgTable("onchain_profile_challenges", {
  id: uuid().primaryKey(),
  sessionId: uuid("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
  profileId: uuid("profile_id").notNull().references(() => profiles.id, { onDelete: "restrict" }),
  action: text().$type<"mint" | "update">().notNull(),
  identityAddress: text("identity_address").notNull(),
  ownerAddress: text("owner_address").notNull(),
  ownerPaymentCredential: text("owner_payment_credential").notNull(),
  message: text().notNull(),
  expiresAt: time("expires_at").notNull(),
  consumedAt: time("consumed_at"),
}, (t) => [
  index("onchain_profile_challenges_expiry_idx").on(t.expiresAt),
  check("onchain_profile_challenges_action", sql`${t.action} in ('mint', 'update')`),
  check("onchain_profile_challenges_cred_format", sql`${t.ownerPaymentCredential} ~ '^[a-f0-9]{56}$'`),
]);

export const onchainProfiles = pgTable("onchain_profiles", {
  id: uuid().primaryKey().defaultRandom(),
  profileId: uuid("profile_id").notNull().references(() => profiles.id, { onDelete: "restrict" }),
  networkScope: text("network_scope").$type<NetworkScope>().notNull().default("preprod"),
  policyId: text("policy_id").notNull(),
  referenceAssetUnit: text("reference_asset_unit").notNull(),
  userAssetUnit: text("user_asset_unit").notNull(),
  metadataScriptHash: text("metadata_script_hash").notNull(),
  metadataScriptAddress: text("metadata_script_address").notNull(),
  seedTransactionHash: text("seed_transaction_hash").notNull(),
  seedOutputIndex: integer("seed_output_index").notNull(),
  ownerAddress: text("owner_address").notNull(),
  ownerPaymentCredential: text("owner_payment_credential").notNull(),
  ownerProof: jsonb("owner_proof").notNull(),
  mintTransactionHash: text("mint_transaction_hash").notNull(),
  unsignedTx: text("unsigned_tx"),
  mintFee: numeric("mint_fee", { precision: 20, scale: 0 }).notNull(),
  lockedLovelace: numeric("locked_lovelace", { precision: 20, scale: 0 }).notNull(),
  userOutputLovelace: numeric("user_output_lovelace", { precision: 20, scale: 0 }).notNull(),
  expiresSlot: integer("expires_slot").notNull(),
  expiresAt: time("expires_at").notNull(),
  metadataVersion: integer("metadata_version").notNull().default(1),
  onchainMetadata: jsonb("onchain_metadata").notNull(),
  referenceTxHash: text("reference_tx_hash"),
  referenceOutputIndex: integer("reference_output_index"),
  status: onchainProfileStatus("status").notNull().default("awaiting_approval"),
  ownershipState: text("ownership_state").$type<"pending" | "verified" | "transferred" | "unverified">().notNull().default("pending"),
  confirmations: integer().notNull().default(0),
  blockHash: text("block_hash"),
  blockHeight: integer("block_height"),
  submittedAt: time("submitted_at"),
  verifiedAt: time("verified_at"),
  ownershipCheckedAt: time("ownership_checked_at"),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("onchain_profiles_active_unique").on(t.profileId, t.networkScope).where(sql`${t.status} <> 'failed'`),
  unique("onchain_profiles_policy_unique").on(t.networkScope, t.policyId),
  unique("onchain_profiles_mint_tx_unique").on(t.networkScope, t.mintTransactionHash),
  index("onchain_profiles_profile_idx").on(t.profileId, t.networkScope),
  check("onchain_profiles_network", sql`${t.networkScope} = 'preprod'`),
  check("onchain_profiles_hashes", sql`${t.policyId} ~ '^[a-f0-9]{56}$' and ${t.metadataScriptHash} ~ '^[a-f0-9]{56}$' and ${t.ownerPaymentCredential} ~ '^[a-f0-9]{56}$' and ${t.seedTransactionHash} ~ '^[a-f0-9]{64}$' and ${t.mintTransactionHash} ~ '^[a-f0-9]{64}$'`),
  check("onchain_profiles_units", sql`${t.referenceAssetUnit} ~ '^[a-f0-9]{120}$' and ${t.userAssetUnit} ~ '^[a-f0-9]{120}$'`),
  check("onchain_profiles_version_positive", sql`${t.metadataVersion} >= 1 and ${t.seedOutputIndex} >= 0`),
  check("onchain_profiles_ownership_state", sql`${t.ownershipState} in ('pending', 'verified', 'transferred', 'unverified')`),
]);

export const onchainProfileUpdates = pgTable("onchain_profile_updates", {
  id: uuid().primaryKey().defaultRandom(),
  onchainProfileId: uuid("onchain_profile_id").notNull().references(() => onchainProfiles.id, { onDelete: "restrict" }),
  targetVersion: integer("target_version").notNull(),
  ownerAddress: text("owner_address").notNull(),
  txHash: text("tx_hash").notNull().unique(),
  unsignedTx: text("unsigned_tx").notNull(),
  fee: numeric({ precision: 20, scale: 0 }).notNull(),
  lockedLovelace: numeric("locked_lovelace", { precision: 20, scale: 0 }).notNull(),
  expiresSlot: integer("expires_slot").notNull(),
  expiresAt: time("expires_at").notNull(),
  metadataSnapshot: jsonb("metadata_snapshot").notNull(),
  status: onchainUpdateStatus("status").notNull().default("awaiting_approval"),
  confirmations: integer().notNull().default(0),
  createdAt: time("created_at").notNull().defaultNow(),
  submittedAt: time("submitted_at"),
  confirmedAt: time("confirmed_at"),
}, (t) => [
  uniqueIndex("onchain_profile_updates_active_unique")
    .on(t.onchainProfileId)
    .where(sql`${t.status} not in ('confirmed', 'failed')`),
  index("onchain_profile_updates_profile_idx").on(t.onchainProfileId, t.createdAt.desc()),
  check("onchain_profile_updates_version", sql`${t.targetVersion} >= 2`),
  check("onchain_profile_updates_tx_hash", sql`${t.txHash} ~ '^[a-f0-9]{64}$'`),
]);

export const anchorBatchStatus = pgEnum("anchor_batch_status", [
  "prepared", "awaiting_approval", "submission_uncertain", "submitted",
  "included", "confirmed", "failed", "reconciliation_required",
]);

export const anchorBatches = pgTable("anchor_batches", {
  id: uuid().primaryKey().defaultRandom(),
  protocolVersion: integer("protocol_version").notNull().default(1),
  networkScope: text("network_scope").$type<NetworkScope>().notNull().default("preprod"),
  merkleRoot: text("merkle_root").notNull(),
  eventCount: integer("event_count").notNull(),
  manifestDigest: text("manifest_digest").notNull(),
  previousBatchId: uuid("previous_batch_id"),
  previousBatchRoot: text("previous_batch_root"),
  metadataLabel: integer("metadata_label").notNull().default(4219707),
  operatorUserId: uuid("operator_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  anchorSignerAddress: text("anchor_signer_address"),
  anchorSignerCredential: text("anchor_signer_credential"),
  signerMessage: text("signer_message"),
  signerProof: jsonb("signer_proof"),
  anchorTransactionHash: text("anchor_transaction_hash").unique(),
  unsignedTx: text("unsigned_tx"),
  fee: numeric({ precision: 20, scale: 0 }),
  outputLovelace: numeric("output_lovelace", { precision: 20, scale: 0 }),
  expiresSlot: integer("expires_slot"),
  expiresAt: time("expires_at"),
  status: anchorBatchStatus("status").notNull().default("prepared"),
  confirmations: integer().notNull().default(0),
  reconcileVersion: integer("reconcile_version").notNull().default(0),
  createdAt: time("created_at").notNull().defaultNow(),
  submittedAt: time("submitted_at"),
  confirmedAt: time("confirmed_at"),
  blockHeight: integer("block_height"),
  blockHash: text("block_hash"),
}, (t) => [
  foreignKey({
    name: "anchor_batches_prev_fk",
    columns: [t.previousBatchId],
    foreignColumns: [t.id],
  }).onDelete("restrict"),
  uniqueIndex("anchor_batches_inflight_unique")
    .on(t.networkScope)
    .where(sql`${t.status} not in ('confirmed', 'failed')`),
  index("anchor_batches_list_idx").on(t.networkScope, t.createdAt.desc(), t.id.desc()),
  check("anchor_batches_scope", sql`${t.networkScope} = 'preprod' and ${t.protocolVersion} = 1 and ${t.eventCount} between 1 and 100`),
  check("anchor_batches_hashes", sql`${t.merkleRoot} ~ '^[a-f0-9]{64}$' and ${t.manifestDigest} ~ '^[a-f0-9]{64}$' and (${t.previousBatchRoot} is null or ${t.previousBatchRoot} ~ '^[a-f0-9]{64}$')`),
  check("anchor_batches_signer_hash", sql`${t.anchorSignerCredential} is null or ${t.anchorSignerCredential} ~ '^[a-f0-9]{56}$'`),
  check("anchor_batches_tx_hash", sql`${t.anchorTransactionHash} is null or ${t.anchorTransactionHash} ~ '^[a-f0-9]{64}$'`),
]);

export const anchorBatchEvents = pgTable("anchor_batch_events", {
  batchId: uuid("batch_id").notNull().references(() => anchorBatches.id, { onDelete: "restrict" }),
  eventId: text("event_id").notNull().references(() => socialEvents.id, { onDelete: "restrict" }),
  leafIndex: integer("leaf_index").notNull(),
  leafHash: text("leaf_hash").notNull(),
  active: boolean().notNull().default(true),
}, (t) => [
  primaryKey({ columns: [t.batchId, t.leafIndex] }),
  unique("anchor_batch_events_batch_event_unique").on(t.batchId, t.eventId),
  uniqueIndex("anchor_batch_events_canonical_event_unique").on(t.eventId).where(sql`${t.active}`),
  index("anchor_batch_events_event_idx").on(t.eventId),
  check("anchor_batch_events_leaf_index", sql`${t.leafIndex} >= 0 and ${t.leafIndex} < 100`),
  check("anchor_batch_events_leaf_hash", sql`${t.leafHash} ~ '^[a-f0-9]{64}$'`),
]);
