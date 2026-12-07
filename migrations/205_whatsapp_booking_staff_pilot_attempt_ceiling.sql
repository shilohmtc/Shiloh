-- Raise the physical ceiling for the existing staff pilot to 23.
-- The application still restricts the extended cap to an existing matching slot.
-- This replaces only the CHECK constraint. No admission or delivery rows change.
ALTER TABLE public.whatsapp_booking_pilot_admission
  DROP CONSTRAINT whatsapp_booking_pilot_admission_reserved_attempts_check,
  ADD CONSTRAINT whatsapp_booking_pilot_admission_reserved_attempts_check
    CHECK (reserved_attempts BETWEEN 0 AND 23);
