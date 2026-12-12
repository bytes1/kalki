CREATE TABLE "bookmarks" (
	"user_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookmarks_user_id_publication_id_pk" PRIMARY KEY("user_id","publication_id")
);
--> statement-breakpoint
CREATE TABLE "follows" (
	"follower_profile_id" uuid NOT NULL,
	"following_profile_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "follows_follower_profile_id_following_profile_id_pk" PRIMARY KEY("follower_profile_id","following_profile_id"),
	CONSTRAINT "follows_no_self" CHECK ("follows"."follower_profile_id" <> "follows"."following_profile_id")
);
--> statement-breakpoint
CREATE TABLE "profile_blocks" (
	"blocker_profile_id" uuid NOT NULL,
	"blocked_profile_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_blocks_blocker_profile_id_blocked_profile_id_pk" PRIMARY KEY("blocker_profile_id","blocked_profile_id"),
	CONSTRAINT "profile_blocks_no_self" CHECK ("profile_blocks"."blocker_profile_id" <> "profile_blocks"."blocked_profile_id")
);
--> statement-breakpoint
CREATE TABLE "profile_mutes" (
	"muting_profile_id" uuid NOT NULL,
	"muted_profile_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_mutes_muting_profile_id_muted_profile_id_pk" PRIMARY KEY("muting_profile_id","muted_profile_id"),
	CONSTRAINT "profile_mutes_no_self" CHECK ("profile_mutes"."muting_profile_id" <> "profile_mutes"."muted_profile_id")
);
--> statement-breakpoint
CREATE TABLE "publication_reactions" (
	"publication_id" uuid NOT NULL,
	"actor_profile_id" uuid NOT NULL,
	"reaction_type" text DEFAULT 'like' NOT NULL,
	"event_id" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "publication_reactions_publication_id_actor_profile_id_reaction_type_pk" PRIMARY KEY("publication_id","actor_profile_id","reaction_type"),
	CONSTRAINT "publication_reactions_supported_type" CHECK ("publication_reactions"."reaction_type" = 'like')
);
--> statement-breakpoint
CREATE TABLE "reposts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_profile_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"created_event_id" text NOT NULL,
	"latest_event_id" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "reposts_actor_publication_unique" UNIQUE("actor_profile_id","publication_id")
);
--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "quoted_publication_id" uuid;--> statement-breakpoint
ALTER TABLE "social_events" ADD COLUMN "projection_changed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "bookmarks" ADD CONSTRAINT "bookmarks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookmarks" ADD CONSTRAINT "bookmarks_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follows" ADD CONSTRAINT "follows_follower_profile_id_profiles_id_fk" FOREIGN KEY ("follower_profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follows" ADD CONSTRAINT "follows_following_profile_id_profiles_id_fk" FOREIGN KEY ("following_profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follows" ADD CONSTRAINT "follows_event_id_social_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."social_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_blocks" ADD CONSTRAINT "profile_blocks_blocker_profile_id_profiles_id_fk" FOREIGN KEY ("blocker_profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_blocks" ADD CONSTRAINT "profile_blocks_blocked_profile_id_profiles_id_fk" FOREIGN KEY ("blocked_profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_mutes" ADD CONSTRAINT "profile_mutes_muting_profile_id_profiles_id_fk" FOREIGN KEY ("muting_profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_mutes" ADD CONSTRAINT "profile_mutes_muted_profile_id_profiles_id_fk" FOREIGN KEY ("muted_profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_reactions" ADD CONSTRAINT "publication_reactions_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_reactions" ADD CONSTRAINT "publication_reactions_actor_profile_id_profiles_id_fk" FOREIGN KEY ("actor_profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_reactions" ADD CONSTRAINT "publication_reactions_event_id_social_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."social_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reposts" ADD CONSTRAINT "reposts_actor_profile_id_profiles_id_fk" FOREIGN KEY ("actor_profile_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reposts" ADD CONSTRAINT "reposts_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reposts" ADD CONSTRAINT "reposts_created_event_id_social_events_id_fk" FOREIGN KEY ("created_event_id") REFERENCES "public"."social_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reposts" ADD CONSTRAINT "reposts_latest_event_id_social_events_id_fk" FOREIGN KEY ("latest_event_id") REFERENCES "public"."social_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bookmarks_page_idx" ON "bookmarks" USING btree ("user_id","created_at" DESC NULLS LAST,"publication_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "follows_incoming_page_idx" ON "follows" USING btree ("following_profile_id","created_at" DESC NULLS LAST,"follower_profile_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "follows_outgoing_page_idx" ON "follows" USING btree ("follower_profile_id","created_at" DESC NULLS LAST,"following_profile_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "profile_blocks_incoming_idx" ON "profile_blocks" USING btree ("blocked_profile_id","blocker_profile_id");--> statement-breakpoint
CREATE INDEX "profile_blocks_page_idx" ON "profile_blocks" USING btree ("blocker_profile_id","created_at" DESC NULLS LAST,"blocked_profile_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "profile_mutes_page_idx" ON "profile_mutes" USING btree ("muting_profile_id","created_at" DESC NULLS LAST,"muted_profile_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reposts_actor_activity_idx" ON "reposts" USING btree ("actor_profile_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "reposts"."active";--> statement-breakpoint
CREATE INDEX "reposts_publication_active_idx" ON "reposts" USING btree ("publication_id") WHERE "reposts"."active";--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_quote_fk" FOREIGN KEY ("quoted_publication_id") REFERENCES "public"."publications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "publications_quote_active_idx" ON "publications" USING btree ("quoted_publication_id") WHERE "publications"."visibility" = 'public' and "publications"."status" = 'active' and "publications"."quoted_publication_id" is not null;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_quote_shape" CHECK ("publications"."quoted_publication_id" is null or ("publications"."quoted_publication_id" <> "publications"."id" and "publications"."parent_publication_id" is null));