# Social publishing setup (not active until configured)

This adds opt-in publishing from shop.html. Existing website-only saves are unchanged. The externally hosted owner uploader is not in this repository and must separately call the same authenticated RPC after explicit per-design consent.

1. Back up the database. Verify the products table and existing RLS policies (public read, owner-only writes); apply the SQL migration using the Supabase SQL editor. Add only trusted owner UUIDs from Authentication > Users:
   `insert into public.social_publish_owners(user_id) values ('YOUR-OWNER-UUID');`
2. Create a Pinterest developer application with permitted production access and pins:write, boards:read as applicable. Create boards, retrieve IDs, and authorize your business account. See https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/
3. Create a Meta application using Instagram Login, authorize your professional Instagram account with instagram_business_basic and instagram_business_content_publishing, and obtain the Instagram account ID and supported API version. See https://developers.facebook.com/docs/instagram-platform/
4. In Supabase Edge Functions secrets, set PINTEREST_ACCESS_TOKEN, PINTEREST_BOARD_IDS (JSON such as {"default":"BOARD_ID","Rings":"BOARD_ID"}; keys match actual category values), INSTAGRAM_ACCESS_TOKEN, INSTAGRAM_USER_ID, INSTAGRAM_API_VERSION (e.g. a currently supported version), and SOCIAL_WORKER_SECRET (random 32+ bytes). Never put secrets in GitHub or browser code. Rotate/refresh tokens before expiry. The built-in SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be available.
5. Deploy the worker from this branch: `supabase functions deploy social-publish --project-ref hkwmeeeajkuxycgovevc --no-verify-jwt`. The worker independently requires the secret header; do not remove this check.
6. Store the same worker secret in Supabase Vault under social_worker_secret, via the dashboard. Enable pg_cron and pg_net. Use the SQL below to schedule one job per invocation (UTC), after testing manually. Do not enable until account authorizations and owner approval are confirmed.

```sql
select cron.schedule('social-pinterest','0 3,4,5,6,7,8,9,10,11,12 * * *',
  $$select net.http_post(
    url := 'https://hkwmeeeajkuxycgovevc.supabase.co/functions/v1/social-publish',
    headers := jsonb_build_object('Content-Type','application/json','x-worker-secret',
      (select decrypted_secret from vault.decrypted_secrets where name='social_worker_secret')),
    body := '{"platform":"pinterest"}'::jsonb);$$);
select cron.schedule('social-instagram','30 4,8,12 * * *',
  $$select net.http_post(
    url := 'https://hkwmeeeajkuxycgovevc.supabase.co/functions/v1/social-publish',
    headers := jsonb_build_object('Content-Type','application/json','x-worker-secret',
      (select decrypted_secret from vault.decrypted_secrets where name='social_worker_secret')),
    body := '{"platform":"instagram"}'::jsonb);$$);
```

7. Test on a non-production database first: website-only save, owner-selected queue, duplicate prevention, unauthorized user rejection, two concurrent claims, deleted product, invalid token, worker unauthorized request, and actual publication using an approved test account. Verify main photo is appropriate for public sharing and supported aspect ratio/format. The initial version publishes one image per platform, not a carousel; Pinterest links to the shop, not an individual product. No resizing is added. Captions omit explicit rate fields but cannot hide prices printed on photographs.
8. Inspect queue via SQL editor: `select * from public.social_publish_queue order by id desc;`. Review failed or stuck processing jobs manually against actual social account before resetting to queued; never blindly retry because the external post may already exist. To stop publishing, unschedule both cron jobs. Existing website saves continue independently.

No account authorization, database migration, deployment or end-to-end tests have been performed by committing these files. Merge only after staging tests and owner confirmation. Existing products can be explicitly queued by editing and saving with the relevant checkbox. No historical bulk upload is performed.
