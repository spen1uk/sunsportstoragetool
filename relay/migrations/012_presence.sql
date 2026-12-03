-- Phase 10: who is looking at which conversation right now. Ephemeral: rows older than a minute mean nothing and are pruned.
CREATE TABLE presence (
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations ON DELETE CASCADE,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX presence_conv ON presence (conversation_id, seen_at DESC);
