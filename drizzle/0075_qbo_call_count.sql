CREATE TABLE "qbo_call_count" (
	"day" date NOT NULL,
	"environment" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"outcome" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "qbo_call_count_day_environment_kind_reason_outcome_pk" PRIMARY KEY("day","environment","kind","reason","outcome"),
	CONSTRAINT "qbo_call_count_environment" CHECK ("qbo_call_count"."environment" in ('sandbox', 'production')),
	CONSTRAINT "qbo_call_count_kind" CHECK ("qbo_call_count"."kind" in ('query', 'record', 'company_info', 'preferences', 'cdc', 'batch', 'other_read', 'write')),
	CONSTRAINT "qbo_call_count_reason" CHECK ("qbo_call_count"."reason" in ('money_run', 'parent', 'staff', 'roster', 'write_queue', 'store_items', 'store_orders', 'check')),
	CONSTRAINT "qbo_call_count_outcome" CHECK ("qbo_call_count"."outcome" in ('2xx', 'other', 'no_answer')),
	CONSTRAINT "qbo_call_count_no_parent_write" CHECK (not ("qbo_call_count"."kind" = 'write' and "qbo_call_count"."reason" = 'parent')),
	CONSTRAINT "qbo_call_count_some" CHECK ("qbo_call_count"."count" > 0)
);
--> statement-breakpoint
ALTER TABLE "write_queue" ADD COLUMN "read_wait_seconds" integer DEFAULT 0 NOT NULL;