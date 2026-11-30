-- Apply in Supabase SQL editor as postgres. No existing products are changed.
create table if not exists public.social_publish_owners (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table if not exists public.social_publish_queue (
  id bigint generated always as identity primary key,
  product_id text not null,
  platform text not null check (platform in ('pinterest','instagram')),
  status text not null default 'queued' check (status in ('queued','processing','published','review')),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  remote_id text,
  note text,
  unique(product_id, platform)
);
alter table public.social_publish_owners enable row level security;
alter table public.social_publish_queue enable row level security;
revoke all on public.social_publish_owners, public.social_publish_queue from anon, authenticated;
grant select, update on public.social_publish_queue to service_role;

create or replace function public.enqueue_social_product(p_product_id text, p_platforms text[])
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if auth.uid() is null or not exists (
    select 1 from public.social_publish_owners where user_id = auth.uid()
  ) then raise exception 'Social publishing is not enabled for this owner'; end if;
  if p_platforms is null or cardinality(p_platforms) not between 1 and 2
    or exists(select 1 from unnest(p_platforms) p where p is null or p not in ('pinterest','instagram'))
  then raise exception 'Invalid platforms'; end if;
  if not exists(select 1 from public.products where id::text = p_product_id and coalesce(image_url,'') <> '')
  then raise exception 'Product or photo not found'; end if;
  insert into public.social_publish_queue(product_id, platform)
    select p_product_id, p from unnest(p_platforms) p
    on conflict(product_id, platform) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.enqueue_social_product(text,text[]) from public, anon, authenticated;
grant execute on function public.enqueue_social_product(text,text[]) to authenticated;

create or replace function public.claim_social_job(p_platform text)
returns setof public.social_publish_queue language sql security definer set search_path = '' as $$
  update public.social_publish_queue q
  set status = 'processing', claimed_at = now()
  where q.id = (
    select j.id from public.social_publish_queue j
    where j.status = 'queued' and j.platform = p_platform
    order by j.id limit 1 for update skip locked
  )
  returning q.*;
$$;
revoke all on function public.claim_social_job(text) from public, anon, authenticated;
grant execute on function public.claim_social_job(text) to service_role;
