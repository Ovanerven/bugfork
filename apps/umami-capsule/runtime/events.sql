-- Deterministic demo distribution. The same generator seeds the two stacks and the offline fork.
INSERT INTO "session" (session_id, website_id, created_at, browser)
SELECT md5(:'seed' || 'session' || n)::uuid, :'site', :'start'::timestamptz, 'Chrome'
FROM generate_series(0, 199) n;

INSERT INTO website_event (event_id, website_id, session_id, visit_id, created_at, url_path)
SELECT md5(:'seed' || 'event' || n)::uuid, :'site',
       md5(:'seed' || 'session' || (n % 200))::uuid,
       md5(:'seed' || 'visit' || (n % 400))::uuid,
       :'start'::timestamptz + interval '7 days' * (n::float / :count),
       (ARRAY['/', '/pricing', '/docs', '/signup'])[1 + n % 4]
FROM generate_series(0, :count - 1) n;
