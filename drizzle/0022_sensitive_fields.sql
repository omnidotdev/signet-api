ALTER TABLE "field" ADD COLUMN "sensitive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "field" ADD COLUMN "format" text;--> statement-breakpoint
ALTER TABLE "field" ADD COLUMN "value_encrypted" text;--> statement-breakpoint
ALTER TABLE "field" ADD COLUMN "value_key_version" integer;