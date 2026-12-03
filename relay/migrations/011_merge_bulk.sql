-- Phase 9: reviewed, reversible contact merges and the dismissal list for "not the same person".
CREATE TABLE contact_merges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  survivor_id uuid NOT NULL REFERENCES contacts,
  duplicate_id uuid NOT NULL REFERENCES contacts,
  status text NOT NULL DEFAULT 'merged' CHECK (status IN ('merged','undone')),
  choices jsonb NOT NULL DEFAULT '{}',
  snapshot jsonb NOT NULL,                       -- exactly what moved/changed/deleted, so it can be put back
  summary jsonb NOT NULL DEFAULT '{}',
  performed_by uuid NOT NULL REFERENCES users,
  performed_at timestamptz NOT NULL DEFAULT now(),
  undone_by uuid REFERENCES users, undone_at timestamptz, undo_report jsonb
);
CREATE INDEX contact_merges_ws ON contact_merges (workspace_id, performed_at DESC);
CREATE INDEX contact_merges_dup ON contact_merges (duplicate_id) WHERE status='merged';

CREATE TABLE merge_dismissals (
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  contact_a uuid NOT NULL REFERENCES contacts ON DELETE CASCADE,
  contact_b uuid NOT NULL REFERENCES contacts ON DELETE CASCADE,
  dismissed_by uuid REFERENCES users, dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, contact_a, contact_b),
  CHECK (contact_a < contact_b)
);
