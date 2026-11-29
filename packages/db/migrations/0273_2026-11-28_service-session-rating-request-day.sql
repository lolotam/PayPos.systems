-- PP-286 T-3 (#452 item 1): persist each visit's first computed rating_request_day (immutable once set)
-- together with the trusted recording cutoff of the visit's own branch, set with that same first
-- assignment and immutable thereafter.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "service_sessions" ADD COLUMN "rating_request_day" date;
--> statement-breakpoint
ALTER TABLE "service_sessions" ADD COLUMN "rating_recorded_cutoff" timestamptz;
--> statement-breakpoint
-- علامة كوكورت ما قبل القطع: كل زيارة موجودة وقت هذه الترحيل تُعلَّم true، وكل زيارة تُضاف
-- بعدها تُعلَّم false. الافتراضي يُقلب في نفس المعاملة، فتبقى صفوف ما قبل القطع على true ولا
-- يختلط بها صف جديد. والعلامة لا تكتبها ولا تعدّلها أي صلاحية DML جديدة، فهي تُقرأ فقط.
ALTER TABLE "service_sessions" ADD COLUMN "rating_pre_cutover" boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE "service_sessions" ALTER COLUMN "rating_pre_cutover" SET DEFAULT false;
--> statement-breakpoint
GRANT UPDATE (rating_request_day) ON service_sessions TO pospay_app;
--> statement-breakpoint
GRANT UPDATE (rating_recorded_cutoff) ON service_sessions TO pospay_app;
--> statement-breakpoint
CREATE FUNCTION public.enforce_service_session_rating_request_day_set_once() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.rating_request_day IS NULL
     OR (OLD.rating_request_day IS NOT NULL AND NEW.rating_request_day IS DISTINCT FROM OLD.rating_request_day) THEN
    RAISE EXCEPTION 'service_sessions rating_request_day is immutable once set'
      USING ERRCODE = '23514', CONSTRAINT = 'service_sessions_rating_request_day_immutable';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enforce_service_session_rating_request_day_set_once() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.enforce_service_session_rating_request_day_set_once() TO pospay_app;
--> statement-breakpoint
CREATE TRIGGER service_sessions_rating_request_day_set_once
  BEFORE UPDATE OF rating_request_day ON service_sessions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_service_session_rating_request_day_set_once();
--> statement-breakpoint
-- حد التسجيل لفرع الزيارة نفسه: يُثبَّت مع أول تثبيت ليوم الطلب لا وحده، فلا يُشتق من لحظة
-- التسجيل ولا يُقاس على فرع آخر، ولا يتغير بعد تثبيته.
CREATE FUNCTION public.enforce_service_session_rating_recorded_cutoff_set_once() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.rating_recorded_cutoff IS NOT NULL AND NEW.rating_request_day IS NULL THEN
      RAISE EXCEPTION 'service_sessions rating_recorded_cutoff requires rating_request_day'
        USING ERRCODE = '23514', CONSTRAINT = 'service_sessions_rating_recorded_cutoff_requires_day';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.rating_recorded_cutoff IS DISTINCT FROM OLD.rating_recorded_cutoff
     AND NOT (OLD.rating_request_day IS NULL AND NEW.rating_request_day IS NOT NULL) THEN
    IF OLD.rating_request_day IS NOT NULL THEN
      RAISE EXCEPTION 'service_sessions rating_recorded_cutoff is immutable once set'
        USING ERRCODE = '23514', CONSTRAINT = 'service_sessions_rating_recorded_cutoff_immutable';
    END IF;
    RAISE EXCEPTION 'service_sessions rating_recorded_cutoff requires rating_request_day'
      USING ERRCODE = '23514', CONSTRAINT = 'service_sessions_rating_recorded_cutoff_requires_day';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enforce_service_session_rating_recorded_cutoff_set_once() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.enforce_service_session_rating_recorded_cutoff_set_once() TO pospay_app;
--> statement-breakpoint
CREATE TRIGGER service_sessions_rating_recorded_cutoff_set_once
  BEFORE INSERT OR UPDATE OF rating_recorded_cutoff ON service_sessions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_service_session_rating_recorded_cutoff_set_once();
--> statement-breakpoint
-- علامة كوكورت الزيارة ثابتة إلى الأبد: لا تُنقل زيارة من كوكورت ما قبل القطع إلى كوكورت ما
-- بعده ولا العكس، فلا يتغير حكم الزيارة القديمة بمرور الوقت ولا بتغيّر ملكية الصف.
CREATE FUNCTION public.enforce_service_session_rating_pre_cutover_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.rating_pre_cutover IS DISTINCT FROM OLD.rating_pre_cutover THEN
    RAISE EXCEPTION 'service_sessions rating_pre_cutover is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'service_sessions_rating_pre_cutover_immutable';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enforce_service_session_rating_pre_cutover_immutable() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.enforce_service_session_rating_pre_cutover_immutable() TO pospay_app;
--> statement-breakpoint
CREATE TRIGGER service_sessions_rating_pre_cutover_immutable
  BEFORE UPDATE OF rating_pre_cutover ON service_sessions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_service_session_rating_pre_cutover_immutable();
