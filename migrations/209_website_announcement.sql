-- Reserve a single announcement in the existing publication history.
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.website_content_posts IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
 IF EXISTS (SELECT 1 FROM public.website_content_posts WHERE slug='public-site-announcement') THEN
   RAISE EXCEPTION 'Announcement slug already used';
 END IF;
END
$guard$;
ALTER TABLE public.website_content_posts
 DROP CONSTRAINT website_content_posts_kind_check,
 DROP CONSTRAINT website_content_posts_check,
 ADD CONSTRAINT website_content_posts_kind_check CHECK (kind IN ('episode','offer','notice')),
 ADD CONSTRAINT website_content_posts_check CHECK (
   (kind='episode' AND rule_code IS NULL AND slug<>'public-site-announcement')
   OR (kind='offer' AND rule_code='morning_welcome_v1' AND slug<>'public-site-announcement')
   OR (kind='notice' AND slug='public-site-announcement' AND rule_code IS NULL
       AND published IS NOT NULL AND draft=published)
 );
