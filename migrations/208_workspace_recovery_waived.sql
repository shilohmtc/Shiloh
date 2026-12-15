-- Keep all recorded outcomes intact. Waiving follow-up never changes money.
ALTER TABLE workspace_recovery_events
  DROP CONSTRAINT workspace_recovery_events_state_check,
  ADD CONSTRAINT workspace_recovery_events_state_check
    CHECK (state IN ('open','contacted','waiting','later','declined','rebooked','waived'));
