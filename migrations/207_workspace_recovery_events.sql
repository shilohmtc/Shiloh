-- Additive. The queue reads appointment outcomes directly, without a backfill.
CREATE TABLE workspace_recovery_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  history_id bigint NOT NULL REFERENCES appointment_status_history(id) ON DELETE RESTRICT,
  client_id bigint NOT NULL REFERENCES crm_v2_clients(id) ON DELETE RESTRICT,
  actor_id bigint NOT NULL REFERENCES staff_admin_accounts(id) ON DELETE RESTRICT,
  assigned_id bigint REFERENCES staff_admin_accounts(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('open','contacted','waiting','later','declined','rebooked')),
  reminder date,
  note text NOT NULL CHECK (char_length(note)<=400),
  reopening boolean NOT NULL DEFAULT false,
  replacement_id bigint REFERENCES appointments(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state='later')=(reminder IS NOT NULL)),
  CHECK ((state='rebooked')=(replacement_id IS NOT NULL))
);
CREATE INDEX workspace_recovery_history ON workspace_recovery_events(history_id,id DESC);
CREATE UNIQUE INDEX workspace_recovery_replacement ON workspace_recovery_events(replacement_id) WHERE replacement_id IS NOT NULL;
