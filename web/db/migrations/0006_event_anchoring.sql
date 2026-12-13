CREATE TYPE "public"."anchor_batch_status" AS ENUM('prepared', 'awaiting_approval', 'submission_uncertain', 'submitted', 'included', 'confirmed', 'failed', 'reconciliation_required');--> statement-breakpoint
CREATE TABLE "anchor_batch_events" (
	"batch_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"leaf_index" integer NOT NULL,
	"leaf_hash" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "anchor_batch_events_batch_id_leaf_index_pk" PRIMARY KEY("batch_id","leaf_index"),
	CONSTRAINT "anchor_batch_events_batch_event_unique" UNIQUE("batch_id","event_id"),
	CONSTRAINT "anchor_batch_events_leaf_index" CHECK ("anchor_batch_events"."leaf_index" >= 0 and "anchor_batch_events"."leaf_index" < 100),
	CONSTRAINT "anchor_batch_events_leaf_hash" CHECK ("anchor_batch_events"."leaf_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "anchor_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"protocol_version" integer DEFAULT 1 NOT NULL,
	"network_scope" text DEFAULT 'preprod' NOT NULL,
	"merkle_root" text NOT NULL,
	"event_count" integer NOT NULL,
	"manifest_digest" text NOT NULL,
	"previous_batch_id" uuid,
	"previous_batch_root" text,
	"metadata_label" integer DEFAULT 4219707 NOT NULL,
	"operator_user_id" uuid NOT NULL,
	"anchor_signer_address" text,
	"anchor_signer_credential" text,
	"signer_message" text,
	"signer_proof" jsonb,
	"anchor_transaction_hash" text,
	"unsigned_tx" text,
	"fee" numeric(20, 0),
	"output_lovelace" numeric(20, 0),
	"expires_slot" integer,
	"expires_at" timestamp (3) with time zone,
	"status" "anchor_batch_status" DEFAULT 'prepared' NOT NULL,
	"confirmations" integer DEFAULT 0 NOT NULL,
	"reconcile_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp (3) with time zone,
	"confirmed_at" timestamp (3) with time zone,
	"block_height" integer,
	"block_hash" text,
	CONSTRAINT "anchor_batches_anchor_transaction_hash_unique" UNIQUE("anchor_transaction_hash"),
	CONSTRAINT "anchor_batches_scope" CHECK ("anchor_batches"."network_scope" = 'preprod' and "anchor_batches"."protocol_version" = 1 and "anchor_batches"."event_count" between 1 and 100),
	CONSTRAINT "anchor_batches_hashes" CHECK ("anchor_batches"."merkle_root" ~ '^[a-f0-9]{64}$' and "anchor_batches"."manifest_digest" ~ '^[a-f0-9]{64}$' and ("anchor_batches"."previous_batch_root" is null or "anchor_batches"."previous_batch_root" ~ '^[a-f0-9]{64}$')),
	CONSTRAINT "anchor_batches_signer_hash" CHECK ("anchor_batches"."anchor_signer_credential" is null or "anchor_batches"."anchor_signer_credential" ~ '^[a-f0-9]{56}$'),
	CONSTRAINT "anchor_batches_tx_hash" CHECK ("anchor_batches"."anchor_transaction_hash" is null or "anchor_batches"."anchor_transaction_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "anchor_batch_events" ADD CONSTRAINT "anchor_batch_events_batch_id_anchor_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."anchor_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anchor_batch_events" ADD CONSTRAINT "anchor_batch_events_event_id_social_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."social_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anchor_batches" ADD CONSTRAINT "anchor_batches_operator_user_id_users_id_fk" FOREIGN KEY ("operator_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anchor_batches" ADD CONSTRAINT "anchor_batches_prev_fk" FOREIGN KEY ("previous_batch_id") REFERENCES "public"."anchor_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "anchor_batch_events_canonical_event_unique" ON "anchor_batch_events" USING btree ("event_id") WHERE "anchor_batch_events"."active";--> statement-breakpoint
CREATE INDEX "anchor_batch_events_event_idx" ON "anchor_batch_events" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "anchor_batches_inflight_unique" ON "anchor_batches" USING btree ("network_scope") WHERE "anchor_batches"."status" not in ('confirmed', 'failed');--> statement-breakpoint
CREATE INDEX "anchor_batches_list_idx" ON "anchor_batches" USING btree ("network_scope","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);