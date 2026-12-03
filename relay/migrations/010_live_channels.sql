-- Phase 8: real SMS channels. Non-secret per-channel provider settings (e.g. a Twilio Messaging Service SID) and a recipient allowlist for test mode.
ALTER TABLE channels ADD COLUMN provider_config jsonb NOT NULL DEFAULT '{}';
-- NULL = no restriction. A non-NULL list means ONLY these E.164 numbers may receive texts from this channel (the safe "test mode" for a live channel).
ALTER TABLE channels ADD COLUMN live_allowlist text[];
ALTER TABLE channels ADD COLUMN live_enabled_at timestamptz;
ALTER TABLE channels ADD COLUMN live_enabled_by uuid REFERENCES users;
