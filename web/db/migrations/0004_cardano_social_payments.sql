CREATE TYPE "public"."payment_status" AS ENUM('created', 'awaiting_approval', 'submission_uncertain', 'submitted', 'included', 'confirmed', 'cancelled', 'expired', 'failed', 'reconciliation_required');--> statement-breakpoint
CREATE TYPE "public"."payment_type" AS ENUM('transfer', 'publication_tip', 'creator_tip', 'payment_request');--> statement-breakpoint
CREATE TABLE "payment_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"identity_address" text NOT NULL,
	"address" text NOT NULL,
	"action" text NOT NULL,
	"revision" text NOT NULL,
	"message" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"consumed_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "payment_destinations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"network" text DEFAULT 'preprod' NOT NULL,
	"address" text NOT NULL,
	"credential_hash" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"version" integer NOT NULL,
	"verified_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp (3) with time zone,
	CONSTRAINT "payment_destination_version_unique" UNIQUE("profile_id","network","version"),
	CONSTRAINT "payment_destination_network" CHECK ("payment_destinations"."network" = 'preprod')
);
--> statement-breakpoint
CREATE TABLE "payment_intents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"sender_user_id" uuid NOT NULL,
	"sender_profile_id" uuid NOT NULL,
	"sender_address" text NOT NULL,
	"sender_credential" text NOT NULL,
	"sender_message" text NOT NULL,
	"sender_proof" jsonb,
	"recipient_profile_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"recipient_address" text NOT NULL,
	"type" "payment_type" NOT NULL,
	"publication_id" uuid,
	"request_id" uuid,
	"network" text DEFAULT 'preprod' NOT NULL,
	"asset" text NOT NULL,
	"amount" numeric(20, 0) NOT NULL,
	"minimum_lovelace" numeric(20, 0),
	"output_lovelace" numeric(20, 0),
	"fee" numeric(20, 0),
	"tx_hash" text,
	"unsigned" text,
	"expires_slot" integer,
	"status" "payment_status" DEFAULT 'created' NOT NULL,
	"confirmations" integer DEFAULT 0 NOT NULL,
	"reconcile_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"submitted_at" timestamp (3) with time zone,
	"confirmed_at" timestamp (3) with time zone,
	CONSTRAINT "payment_intents_tx_hash_unique" UNIQUE("tx_hash"),
	CONSTRAINT "payment_intent_scope" CHECK ("payment_intents"."network" = 'preprod' and "payment_intents"."amount" > 0 and "payment_intents"."sender_profile_id" <> "payment_intents"."recipient_profile_id")
);
--> statement-breakpoint
CREATE TABLE "payment_receipts" (
	"intent_id" uuid PRIMARY KEY NOT NULL,
	"network" text NOT NULL,
	"tx_hash" text NOT NULL,
	"output_index" integer NOT NULL,
	"asset" text NOT NULL,
	"amount" numeric(20, 0) NOT NULL,
	"recipient_address" text NOT NULL,
	"block_hash" text NOT NULL,
	"block_height" integer NOT NULL,
	"confirmed_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "payment_receipts_output_unique" UNIQUE("network","tx_hash","output_index")
);
--> statement-breakpoint
CREATE TABLE "payment_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token" text NOT NULL,
	"creator_profile_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"asset" text NOT NULL,
	"amount" numeric(20, 0) NOT NULL,
	"description" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"fulfilled_at" timestamp (3) with time zone,
	"cancelled_at" timestamp (3) with time zone,
	CONSTRAINT "payment_requests_token_unique" UNIQUE("token"),
	CONSTRAINT "payment_request_amount" CHECK ("payment_requests"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment_challenges" ADD CONSTRAINT "payment_challenges_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_challenges" ADD CONSTRAINT "payment_challenges_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_destinations" ADD CONSTRAINT "payment_destinations_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_sender_user_id_users_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_sender_profile_id_profiles_id_fk" FOREIGN KEY ("sender_profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_recipient_profile_id_profiles_id_fk" FOREIGN KEY ("recipient_profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_destination_id_payment_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."payment_destinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_request_id_payment_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."payment_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_intent_id_payment_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."payment_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_creator_profile_id_profiles_id_fk" FOREIGN KEY ("creator_profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_destination_id_payment_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."payment_destinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_challenge_expiry_idx" ON "payment_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_destination_active_unique" ON "payment_destinations" USING btree ("profile_id","network") WHERE "payment_destinations"."disabled_at" is null;--> statement-breakpoint
CREATE INDEX "payment_sender_history_idx" ON "payment_intents" USING btree ("sender_user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payment_recipient_history_idx" ON "payment_intents" USING btree ("recipient_profile_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payment_confirmed_tips_idx" ON "payment_intents" USING btree ("publication_id","asset") WHERE "payment_intents"."status" = 'confirmed';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_request_open_intent_unique" ON "payment_intents" USING btree ("request_id") WHERE "payment_intents"."request_id" is not null and "payment_intents"."status" not in ('failed', 'cancelled', 'expired');--> statement-breakpoint
CREATE INDEX "payment_request_owner_idx" ON "payment_requests" USING btree ("creator_profile_id","created_at");