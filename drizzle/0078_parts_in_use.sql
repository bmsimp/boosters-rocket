-- Custom SQL migration file, put your code below! --
-- Forms and volunteering can each be "coming soon" (issue 214, src/lib/settings/parts.ts): nothing stored is coming
-- soon for both, which is how a new installation, or one still in setup, starts. An installation that finished setup
-- may already use them, so both stay in use there and nothing changes for it. A value already stored is kept.
INSERT INTO "setting" ("key", "value")
SELECT 'parts.in_use', '{"forms": true, "volunteering": true}'::jsonb
WHERE EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'setup.state' AND "value"->>'status' = 'finished')
ON CONFLICT ("key") DO NOTHING;
