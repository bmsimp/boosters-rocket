ALTER TABLE "message" ADD COLUMN "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "pinned_by" uuid;--> statement-breakpoint
ALTER TABLE "message_version" ADD COLUMN "search_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "parent" ADD COLUMN "message_emails" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "message_one_pinned_uq" ON "message" USING btree (("pinned_at" is not null)) WHERE "message"."pinned_at" is not null;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_pinned_by_with_at" CHECK (("message"."pinned_by" is null) = ("message"."pinned_at" is null));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_family_never_pinned" CHECK ("message"."pinned_at" is null or "message"."audience" <> 'family');--> statement-breakpoint
-- The versions saved before this get the text a save writes: searchText() in src/lib/messages/search.ts, in SQL. The
-- function lives in this session alone. tests/integration/migrate-message-search.test.ts holds the two together.
CREATE FUNCTION pg_temp.message_words(node jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  child jsonb;
  words text := '';
BEGIN
  IF node->>'type' = 'text' THEN RETURN coalesce(node->>'text', ''); END IF;
  IF node->>'type' = 'hardBreak' THEN RETURN E'\n'; END IF;
  IF jsonb_typeof(node->'content') = 'array' THEN
    FOR child IN SELECT value FROM jsonb_array_elements(node->'content') WITH ORDINALITY ORDER BY ordinality LOOP
      words := words || pg_temp.message_words(child);
    END LOOP;
  END IF;
  RETURN CASE WHEN node->>'type' IN ('paragraph', 'heading') THEN words || E'\n' ELSE words END;
END $$;--> statement-breakpoint
UPDATE "message_version" SET "search_text" = btrim(regexp_replace(replace(lower(regexp_replace(
  normalize("title" || E'\n' || pg_temp.message_words("body"), NFKD), '[\u0300-\u036f]', '', 'g') COLLATE "pg_c_utf8"), 'ς', 'σ'), '[ \t\n\r]+', ' ', 'g'), ' ');--> statement-breakpoint
DROP FUNCTION pg_temp.message_words(jsonb);
