CREATE TYPE "public"."onchain_profile_status" AS ENUM('awaiting_approval', 'submission_uncertain', 'pending', 'confirmed', 'ownership_unverified', 'failed');--> statement-breakpoint
CREATE TYPE "public"."onchain_update_status" AS ENUM('awaiting_approval', 'submission_uncertain', 'pending', 'confirmed', 'failed');--> statement-breakpoint
CREATE TABLE "onchain_profile_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"action" text NOT NULL,
	"identity_address" text NOT NULL,
	"owner_address" text NOT NULL,
	"owner_payment_credential" text NOT NULL,
	"message" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"consumed_at" timestamp (3) with time zone,
	CONSTRAINT "onchain_profile_challenges_action" CHECK ("onchain_profile_challenges"."action" in ('mint', 'update')),
	CONSTRAINT "onchain_profile_challenges_cred_format" CHECK ("onchain_profile_challenges"."owner_payment_credential" ~ '^[a-f0-9]{56}$')
);
--> statement-breakpoint
CREATE TABLE "onchain_profile_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"onchain_profile_id" uuid NOT NULL,
	"target_version" integer NOT NULL,
	"owner_address" text NOT NULL,
	"tx_hash" text NOT NULL,
	"unsigned_tx" text NOT NULL,
	"fee" numeric(20, 0) NOT NULL,
	"locked_lovelace" numeric(20, 0) NOT NULL,
	"expires_slot" integer NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"metadata_snapshot" jsonb NOT NULL,
	"status" "onchain_update_status" DEFAULT 'awaiting_approval' NOT NULL,
	"confirmations" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp (3) with time zone,
	"confirmed_at" timestamp (3) with time zone,
	CONSTRAINT "onchain_profile_updates_tx_hash_unique" UNIQUE("tx_hash"),
	CONSTRAINT "onchain_profile_updates_version" CHECK ("onchain_profile_updates"."target_version" >= 2),
	CONSTRAINT "onchain_profile_updates_tx_hash" CHECK ("onchain_profile_updates"."tx_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "onchain_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"network_scope" text DEFAULT 'preprod' NOT NULL,
	"policy_id" text NOT NULL,
	"reference_asset_unit" text NOT NULL,
	"user_asset_unit" text NOT NULL,
	"metadata_script_hash" text NOT NULL,
	"metadata_script_address" text NOT NULL,
	"seed_transaction_hash" text NOT NULL,
	"seed_output_index" integer NOT NULL,
	"owner_address" text NOT NULL,
	"owner_payment_credential" text NOT NULL,
	"owner_proof" jsonb NOT NULL,
	"mint_transaction_hash" text NOT NULL,
	"unsigned_tx" text,
	"mint_fee" numeric(20, 0) NOT NULL,
	"locked_lovelace" numeric(20, 0) NOT NULL,
	"user_output_lovelace" numeric(20, 0) NOT NULL,
	"expires_slot" integer NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"metadata_version" integer DEFAULT 1 NOT NULL,
	"onchain_metadata" jsonb NOT NULL,
	"reference_tx_hash" text,
	"reference_output_index" integer,
	"status" "onchain_profile_status" DEFAULT 'awaiting_approval' NOT NULL,
	"ownership_state" text DEFAULT 'pending' NOT NULL,
	"confirmations" integer DEFAULT 0 NOT NULL,
	"block_hash" text,
	"block_height" integer,
	"submitted_at" timestamp (3) with time zone,
	"verified_at" timestamp (3) with time zone,
	"ownership_checked_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onchain_profiles_policy_unique" UNIQUE("network_scope","policy_id"),
	CONSTRAINT "onchain_profiles_mint_tx_unique" UNIQUE("network_scope","mint_transaction_hash"),
	CONSTRAINT "onchain_profiles_network" CHECK ("onchain_profiles"."network_scope" = 'preprod'),
	CONSTRAINT "onchain_profiles_hashes" CHECK ("onchain_profiles"."policy_id" ~ '^[a-f0-9]{56}$' and "onchain_profiles"."metadata_script_hash" ~ '^[a-f0-9]{56}$' and "onchain_profiles"."owner_payment_credential" ~ '^[a-f0-9]{56}$' and "onchain_profiles"."seed_transaction_hash" ~ '^[a-f0-9]{64}$' and "onchain_profiles"."mint_transaction_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "onchain_profiles_units" CHECK ("onchain_profiles"."reference_asset_unit" ~ '^[a-f0-9]{120}$' and "onchain_profiles"."user_asset_unit" ~ '^[a-f0-9]{120}$'),
	CONSTRAINT "onchain_profiles_version_positive" CHECK ("onchain_profiles"."metadata_version" >= 1 and "onchain_profiles"."seed_output_index" >= 0),
	CONSTRAINT "onchain_profiles_ownership_state" CHECK ("onchain_profiles"."ownership_state" in ('pending', 'verified', 'transferred', 'unverified'))
);
--> statement-breakpoint
ALTER TABLE "onchain_profile_challenges" ADD CONSTRAINT "onchain_profile_challenges_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onchain_profile_challenges" ADD CONSTRAINT "onchain_profile_challenges_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onchain_profile_updates" ADD CONSTRAINT "onchain_profile_updates_onchain_profile_id_onchain_profiles_id_fk" FOREIGN KEY ("onchain_profile_id") REFERENCES "public"."onchain_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onchain_profiles" ADD CONSTRAINT "onchain_profiles_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "onchain_profile_challenges_expiry_idx" ON "onchain_profile_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "onchain_profile_updates_active_unique" ON "onchain_profile_updates" USING btree ("onchain_profile_id") WHERE "onchain_profile_updates"."status" not in ('confirmed', 'failed');--> statement-breakpoint
CREATE INDEX "onchain_profile_updates_profile_idx" ON "onchain_profile_updates" USING btree ("onchain_profile_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "onchain_profiles_active_unique" ON "onchain_profiles" USING btree ("profile_id","network_scope") WHERE "onchain_profiles"."status" <> 'failed';--> statement-breakpoint
CREATE INDEX "onchain_profiles_profile_idx" ON "onchain_profiles" USING btree ("profile_id","network_scope");