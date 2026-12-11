CREATE TABLE "delegation_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"label" text NOT NULL,
	"claims" jsonb NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"consumed_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "delegations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"profile_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"label" text NOT NULL,
	"public_key" text NOT NULL,
	"claims" jsonb NOT NULL,
	"wallet_signature" text NOT NULL,
	"wallet_key" text NOT NULL,
	"possession" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	"last_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "delegations_public_key_unique" UNIQUE("public_key"),
	CONSTRAINT "delegations_key_format" CHECK ("delegations"."public_key" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "delegations_last_sequence_nonnegative" CHECK ("delegations"."last_sequence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"bio" text NOT NULL,
	"website" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "profiles_handle_unique" UNIQUE("handle"),
	CONSTRAINT "profiles_normalized_handle" CHECK ("profiles"."handle" COLLATE "C" ~ '^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$')
);
--> statement-breakpoint
CREATE TABLE "social_events" (
	"id" text PRIMARY KEY NOT NULL,
	"delegation_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"canonical" text NOT NULL,
	"signature" text NOT NULL,
	"accepted_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "social_events_delegation_sequence_unique" UNIQUE("delegation_id","sequence"),
	CONSTRAINT "social_events_sequence_positive" CHECK ("social_events"."sequence" > 0),
	CONSTRAINT "social_events_hash_format" CHECK ("social_events"."id" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "social_outbox" (
	"event_id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "delegation_challenges" ADD CONSTRAINT "delegation_challenges_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegation_challenges" ADD CONSTRAINT "delegation_challenges_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_events" ADD CONSTRAINT "social_events_delegation_id_delegations_id_fk" FOREIGN KEY ("delegation_id") REFERENCES "public"."delegations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_outbox" ADD CONSTRAINT "social_outbox_event_id_social_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."social_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delegation_challenges_expiry_idx" ON "delegation_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "delegation_challenges_session_idx" ON "delegation_challenges" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delegations_current_device_unique" ON "delegations" USING btree ("profile_id","device_id") WHERE "delegations"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "delegations_profile_idx" ON "delegations" USING btree ("profile_id");