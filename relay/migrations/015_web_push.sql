-- Web push: one row per browser/device a person enabled notifications on, plus a per-person preview preference.
CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  failure_count int NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);
CREATE TABLE push_prefs (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  show_preview boolean NOT NULL DEFAULT false   -- message text in the notification: off unless the person turns it on
);
