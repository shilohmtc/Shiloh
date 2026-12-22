-- Draft only. Existing mappings retain their current booking behaviour.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.staff_services
  ADD COLUMN new_bookings boolean NOT NULL DEFAULT true,
  ADD COLUMN booking_revision uuid NOT NULL DEFAULT gen_random_uuid();

-- Both link insertion orders and changes of practitioner/treatment must
-- serialize with a pause. No trigger runs on appointment notes or payments.
CREATE FUNCTION public.check_treatment_booking() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE allowed boolean;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.appointment_id=NEW.appointment_id AND
      ((TG_TABLE_NAME='appointment_staff' AND to_jsonb(OLD)->'staff_id'=to_jsonb(NEW)->'staff_id')
       OR (TG_TABLE_NAME='appointment_services' AND to_jsonb(OLD)->'service_id'=to_jsonb(NEW)->'service_id'))
      THEN RETURN NEW; END IF;
  END IF;
  PERFORM 1 FROM public.appointments WHERE id=NEW.appointment_id FOR UPDATE;
  FOR allowed IN
    SELECT ss.new_bookings
      FROM public.appointment_staff ast
      JOIN public.appointment_services aps USING (appointment_id)
      JOIN public.staff_services ss ON ss.staff_id=ast.staff_id AND ss.service_id=aps.service_id
     WHERE ast.appointment_id=NEW.appointment_id
       AND ((TG_TABLE_NAME='appointment_staff' AND ast.id=NEW.id)
         OR (TG_TABLE_NAME='appointment_services' AND aps.id=NEW.id))
     ORDER BY ss.staff_id,ss.service_id FOR SHARE OF ss
  LOOP
    IF NOT allowed THEN
      RAISE EXCEPTION 'New bookings paused for this treatment and practitioner' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER check_new_practitioner AFTER INSERT OR UPDATE OF staff_id,appointment_id
 ON public.appointment_staff FOR EACH ROW EXECUTE FUNCTION public.check_treatment_booking();
CREATE TRIGGER check_new_treatment AFTER INSERT OR UPDATE OF service_id,appointment_id
 ON public.appointment_services FOR EACH ROW EXECUTE FUNCTION public.check_treatment_booking();
