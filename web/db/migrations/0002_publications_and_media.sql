CREATE TYPE "public"."media_status" AS ENUM('validating', 'ready', 'failed', 'expired');--> statement-breakpoint
CREATE TYPE "public"."publication_status" AS ENUM('active', 'tombstoned');--> statement-breakpoint
CREATE TYPE "public"."publication_visibility" AS ENUM('public', 'hidden', 'restricted');--> statement-breakpoint
CREATE TABLE "media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_file_id" text,
	"cid" text,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"content_sha256" text NOT NULL,
	"status" "media_status" NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "media_safe_dimensions" CHECK ("media"."width" between 1 and 4096 and "media"."height" between 1 and 4096 and
    "media"."width" * "media"."height" <= 12000000 and "media"."size_bytes" between 1 and 4194304),
	CONSTRAINT "media_ready_fields" CHECK ("media"."status" <> 'ready' or
    ("media"."cid" is not null and "media"."verified_at" is not null and "media"."provider_file_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "publication_media" (
	"publication_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"media_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"alt_text" text NOT NULL,
	CONSTRAINT "publication_media_publication_id_version_position_pk" PRIMARY KEY("publication_id","version","position"),
	CONSTRAINT "publication_media_version_media_unique" UNIQUE("publication_id","version","media_id"),
	CONSTRAINT "publication_media_position" CHECK ("publication_media"."position" between 0 and 3)
);
--> statement-breakpoint
CREATE TABLE "publication_versions" (
	"publication_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" text,
	"content_warning" text,
	"event_id" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "publication_versions_publication_id_version_pk" PRIMARY KEY("publication_id","version"),
	CONSTRAINT "publication_versions_event_id_unique" UNIQUE("event_id"),
	CONSTRAINT "publication_versions_positive" CHECK ("publication_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "publications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"author_profile_id" uuid NOT NULL,
	"parent_publication_id" uuid,
	"root_publication_id" uuid,
	"depth" integer NOT NULL,
	"status" "publication_status" DEFAULT 'active' NOT NULL,
	"visibility" "publication_visibility" DEFAULT 'public' NOT NULL,
	"current_version" integer NOT NULL,
	"created_event_id" text NOT NULL,
	"latest_event_id" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	CONSTRAINT "publications_thread_shape" CHECK (("publications"."parent_publication_id" is null and "publications"."root_publication_id" is null and "publications"."depth" = 0) or
    ("publications"."parent_publication_id" is not null and "publications"."root_publication_id" is not null and "publications"."id" <> "publications"."parent_publication_id" and "publications"."id" <> "publications"."root_publication_id" and "publications"."depth" between 1 and 10)),
	CONSTRAINT "publications_version_positive" CHECK ("publications"."current_version" >= 1),
	CONSTRAINT "publications_tombstone_time" CHECK (("publications"."status" = 'tombstoned') = ("publications"."deleted_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_media" ADD CONSTRAINT "publication_media_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_media" ADD CONSTRAINT "publication_media_version_fk" FOREIGN KEY ("publication_id","version") REFERENCES "public"."publication_versions"("publication_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_versions" ADD CONSTRAINT "publication_versions_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_versions" ADD CONSTRAINT "publication_versions_event_id_social_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."social_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_author_profile_id_profiles_id_fk" FOREIGN KEY ("author_profile_id") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_created_event_id_social_events_id_fk" FOREIGN KEY ("created_event_id") REFERENCES "public"."social_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_latest_event_id_social_events_id_fk" FOREIGN KEY ("latest_event_id") REFERENCES "public"."social_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_parent_fk" FOREIGN KEY ("parent_publication_id") REFERENCES "public"."publications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_root_fk" FOREIGN KEY ("root_publication_id") REFERENCES "public"."publications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_owner_expiry_idx" ON "media" USING btree ("owner_user_id","expires_at");--> statement-breakpoint
CREATE INDEX "media_provider_file_idx" ON "media" USING btree ("provider","provider_file_id");--> statement-breakpoint
CREATE INDEX "publication_media_media_idx" ON "publication_media" USING btree ("media_id");--> statement-breakpoint
CREATE INDEX "publications_feed_idx" ON "publications" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "publications"."parent_publication_id" is null and "publications"."visibility" = 'public' and "publications"."status" = 'active';--> statement-breakpoint
CREATE INDEX "publications_author_idx" ON "publications" USING btree ("author_profile_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "publications_parent_idx" ON "publications" USING btree ("parent_publication_id","created_at","id");--> statement-breakpoint
CREATE INDEX "publications_root_idx" ON "publications" USING btree ("root_publication_id");