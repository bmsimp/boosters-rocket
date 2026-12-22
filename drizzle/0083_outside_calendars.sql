CREATE TABLE "outside_calendar" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"address_ciphertext" text NOT NULL,
	"address_key_id" text NOT NULL,
	"host" text NOT NULL,
	"shown_at" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_code" text,
	"events_found" integer DEFAULT 0 NOT NULL,
	"events_left_off" integer DEFAULT 0 NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outside_calendar_name_length" CHECK (char_length("outside_calendar"."name") between 1 and 120),
	CONSTRAINT "outside_calendar_counts" CHECK ("outside_calendar"."failures" >= 0 and "outside_calendar"."events_found" >= 0 and "outside_calendar"."events_left_off" >= 0),
	CONSTRAINT "outside_calendar_code_while_failing" CHECK (("outside_calendar"."failures" = 0) = ("outside_calendar"."last_code" is null))
);
--> statement-breakpoint
CREATE TABLE "outside_calendar_event" (
	"key" text PRIMARY KEY NOT NULL,
	"calendar_id" uuid NOT NULL,
	"title" text NOT NULL,
	"place" text NOT NULL,
	"details" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"all_day" boolean NOT NULL,
	"starts_at" time,
	"ends_at" time,
	"cancelled" boolean NOT NULL,
	CONSTRAINT "outside_calendar_event_days" CHECK ("outside_calendar_event"."ends_on" >= "outside_calendar_event"."starts_on"),
	CONSTRAINT "outside_calendar_event_times" CHECK (("outside_calendar_event"."all_day" and "outside_calendar_event"."starts_at" is null and "outside_calendar_event"."ends_at" is null) or (not "outside_calendar_event"."all_day" and "outside_calendar_event"."starts_at" is not null and ("outside_calendar_event"."ends_at" is not null or "outside_calendar_event"."ends_on" = "outside_calendar_event"."starts_on")))
);
--> statement-breakpoint
CREATE TABLE "outside_calendar_left_out" (
	"calendar_id" uuid NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outside_calendar_left_out_calendar_id_title_pk" PRIMARY KEY("calendar_id","title")
);
--> statement-breakpoint
ALTER TABLE "outside_calendar" ADD CONSTRAINT "outside_calendar_added_by_staff_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outside_calendar_event" ADD CONSTRAINT "outside_calendar_event_calendar_id_outside_calendar_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."outside_calendar"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outside_calendar_left_out" ADD CONSTRAINT "outside_calendar_left_out_calendar_id_outside_calendar_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."outside_calendar"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outside_calendar_event_calendar_ix" ON "outside_calendar_event" USING btree ("calendar_id","starts_on");