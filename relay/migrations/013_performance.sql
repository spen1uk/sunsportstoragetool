-- Performance indexes found by the load test (docs/LOAD_TEST.md). Trigram indexes make ILIKE '%text%' searches index-assisted.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX contacts_first_trgm ON contacts USING gin (first_name gin_trgm_ops);
CREATE INDEX contacts_last_trgm ON contacts USING gin (last_name gin_trgm_ops);
CREATE INDEX contacts_company_trgm ON contacts USING gin (company gin_trgm_ops);
CREATE INDEX contacts_email_trgm ON contacts USING gin (email gin_trgm_ops);
CREATE INDEX identities_orig_trgm ON contact_identities USING gin (original_value gin_trgm_ops);
CREATE INDEX identities_norm_trgm ON contact_identities USING gin (normalized gin_trgm_ops);
CREATE INDEX conversations_preview_trgm ON conversations USING gin (last_preview gin_trgm_ops);
CREATE INDEX messages_body_trgm ON messages USING gin (body gin_trgm_ops);
-- unread checks: only inbound, non-imported messages count
CREATE INDEX messages_unread ON messages (conversation_id, seq) WHERE direction = 'inbound' AND imported_batch_id IS NULL;
-- customer list ordering and duplicate scan
CREATE INDEX contacts_recent ON contacts (workspace_id, updated_at DESC) WHERE merged_into IS NULL;
CREATE INDEX contacts_name_lower ON contacts (workspace_id, lower(first_name), lower(last_name)) WHERE merged_into IS NULL;
CREATE INDEX contacts_email_lower ON contacts (workspace_id, lower(email)) WHERE merged_into IS NULL AND email IS NOT NULL;
