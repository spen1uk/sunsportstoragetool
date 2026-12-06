-- Push preferences: mute whole categories, and quiet hours (workspace time zone). In-app notifications are never affected.
ALTER TABLE push_prefs ADD COLUMN muted text[] NOT NULL DEFAULT '{}';
ALTER TABLE push_prefs ADD COLUMN quiet_start text CHECK (quiet_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE push_prefs ADD COLUMN quiet_end text CHECK (quiet_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
