CREATE TABLE "club_logo" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"version" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"behind" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "club_logo_singleton" CHECK ("club_logo"."id" = 'singleton'),
	CONSTRAINT "club_logo_bytes" CHECK (octet_length("club_logo"."bytes") between 1 and 5242880),
	CONSTRAINT "club_logo_width" CHECK ("club_logo"."width" between 1 and 2048),
	CONSTRAINT "club_logo_height" CHECK ("club_logo"."height" between 1 and 2048)
);
