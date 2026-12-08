-- Extend the physical limit for the existing staff slot. No reservations are reset.
ALTER TABLE public.whatsapp_booking_pilot_admission
  DROP CONSTRAINT whatsapp_booking_pilot_admission_reserved_attempts_check,
  ADD CONSTRAINT whatsapp_booking_pilot_admission_reserved_attempts_check
    CHECK (reserved_attempts BETWEEN 0 AND 90);
