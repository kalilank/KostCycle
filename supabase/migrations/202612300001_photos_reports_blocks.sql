-- KostCycle: several photos per listing, reporting, and blocking.
-- Apply once, after 202611210001_reservations_chat_images.sql. Additive: no
-- existing rows are rewritten. Every new table/function opts in to the Data
-- API explicitly (no default grants are relied on).
begin;

-- ---------------------------------------------------------------------------
-- 1. Up to five photos per listing
-- ---------------------------------------------------------------------------
-- image_urls holds every photo in display order; image_url stays the cover
-- (image_urls[1]) so cards, older app versions and the demo seed keep working.
alter table public.listings
  add column image_urls text[] not null default '{}'::text[];
alter table public.listings add constraint listings_image_urls_check check (
  cardinality(image_urls) <= 5
  and array_position(image_urls, null) is null
  and (cardinality(image_urls) = 0
    or array_to_string(image_urls, ' ') ~ (
      '^((https://[a-z0-9-]+\.supabase\.co|http://(127\.0\.0\.1|localhost):54321)/storage/v1/object/public/listing-images/'
      || seller_id::text || '/[A-Za-z0-9._-]{1,120})'
      || '( (https://[a-z0-9-]+\.supabase\.co|http://(127\.0\.0\.1|localhost):54321)/storage/v1/object/public/listing-images/'
      || seller_id::text || '/[A-Za-z0-9._-]{1,120}){0,4}$')));
comment on column public.listings.image_urls is
  'Seller photos in display order (max 5), each in the seller''s own listing-images folder. image_url mirrors the first.';

-- Keeps image_url and image_urls in step, whichever one a client writes.
create function kostcycle_private.sync_listing_images() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if cardinality(new.image_urls) > 0 then
      new.image_url := new.image_urls[1];
    elsif new.image_url is not null then
      new.image_urls := array[new.image_url];
    end if;
  elsif new.image_urls is distinct from old.image_urls then
    new.image_url := new.image_urls[1];
  elsif new.image_url is distinct from old.image_url then
    new.image_urls := case when new.image_url is null then '{}'::text[] else array[new.image_url] end;
  end if;
  return new;
end;
$$;
create trigger listings_sync_images before insert or update on public.listings
  for each row execute function kostcycle_private.sync_listing_images();
revoke all on function kostcycle_private.sync_listing_images() from public, anon, authenticated;
grant insert(image_urls), update(image_urls) on public.listings to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Blocking
-- ---------------------------------------------------------------------------
create table public.user_blocks (
  blocker_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index user_blocks_blocked_idx on public.user_blocks(blocked_id);
comment on table public.user_blocks is
  'Private to the blocker. A block in either direction stops new reservations and chat between the two students.';
alter table public.user_blocks enable row level security;
create policy user_blocks_read_self on public.user_blocks for select to authenticated
  using (blocker_id = (select auth.uid()));
revoke all on public.user_blocks from public, anon, authenticated;
grant select on public.user_blocks to authenticated;

create function kostcycle_private.blocked_between(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.user_blocks
    where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a));
$$;

-- True when either participant of this reservation has blocked the other.
-- Only answers yes/no; used by the chat policy below.
create function public.reservation_blocked(p_reservation_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select kostcycle_private.blocked_between(r.buyer_id, r.seller_id)
    from public.reservations r where r.id = p_reservation_id), false);
$$;

-- Blocking also cancels any pickup still pending between the two students.
create function public.block_user(p_user_id uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  r record;
  n integer := 0;
begin
  if v_user is null then raise exception 'Sign in to block someone.'; end if;
  if p_user_id is null or p_user_id = v_user then raise exception 'You cannot block yourself.'; end if;
  if not exists(select 1 from public.profiles where id = p_user_id) then
    raise exception 'That student could not be found.';
  end if;
  insert into public.user_blocks(blocker_id, blocked_id) values (v_user, p_user_id)
    on conflict do nothing;
  for r in
    select id, listing_id from public.reservations
    where status = 'RESERVED'
      and ((buyer_id = v_user and seller_id = p_user_id) or (buyer_id = p_user_id and seller_id = v_user))
  loop
    -- Same lock order as reserve_item/confirm_handoff: listing first.
    perform 1 from public.listings where id = r.listing_id for update;
    perform kostcycle_private.release_reservation(r.id, 'CANCELLED', v_user);
    n := n + 1;
  end loop;
  return n;
end;
$$;

create function public.unblock_user(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to unblock someone.'; end if;
  delete from public.user_blocks where blocker_id = auth.uid() and blocked_id = p_user_id;
end;
$$;

-- No new reservations between students where either has blocked the other.
create function kostcycle_private.guard_reservation_blocks() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if kostcycle_private.blocked_between(new.buyer_id, new.seller_id) then
    raise exception 'You can''t reserve this item: one of you has blocked the other.';
  end if;
  return new;
end;
$$;
create trigger reservations_block_guard before insert on public.reservations
  for each row execute function kostcycle_private.guard_reservation_blocks();

-- No new chat messages once either side has blocked the other.
create policy reservation_messages_not_blocked on public.reservation_messages
  as restrictive for insert to authenticated
  with check (not public.reservation_blocked(reservation_id));

-- ---------------------------------------------------------------------------
-- 3. Reports, reviewed by admins
-- ---------------------------------------------------------------------------
create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  reported_user_id uuid not null references public.profiles(id) on delete cascade,
  listing_id uuid references public.listings(id) on delete set null,
  reason text not null check (reason in ('scam','prohibited','misleading','harassment','no_show','other')),
  details text check (details is null or char_length(details) <= 500),
  status text not null default 'OPEN' check (status in ('OPEN','ACTIONED','DISMISSED')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id) on delete set null,
  check (reporter_id <> reported_user_id),
  check ((status = 'OPEN') = (resolved_at is null))
);
create unique index reports_one_open_per_target on public.reports
  (reporter_id, reported_user_id, coalesce(listing_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'OPEN';
create index reports_open_idx on public.reports(created_at desc) where status = 'OPEN';
create index reports_listing_idx on public.reports(listing_id) where listing_id is not null;
comment on table public.reports is
  'Student reports. Reporters see their own; admins see all. Three open reports from different students hide a listing until an admin reviews it.';

alter table public.reports enable row level security;
create policy reports_read on public.reports for select to authenticated
  using (reporter_id = (select auth.uid()) or (select public.is_kostcycle_admin()));
revoke all on public.reports from public, anon, authenticated;
grant select on public.reports to authenticated;

create function public.report_content(
  p_reported_user_id uuid, p_listing_id uuid, p_reason text, p_details text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_listing public.listings%rowtype;
  v_hidden boolean := false;
begin
  if v_user is null then raise exception 'Sign in to report.'; end if;
  if not exists(select 1 from public.profiles where id = v_user) then
    raise exception 'Your student profile is not ready.';
  end if;
  if p_listing_id is not null then
    select * into v_listing from public.listings where id = p_listing_id for update;
    if not found then raise exception 'That listing could not be found.'; end if;
    p_reported_user_id := coalesce(p_reported_user_id, v_listing.seller_id);
    if v_listing.seller_id <> p_reported_user_id then
      raise exception 'That listing belongs to someone else.';
    end if;
  end if;
  if p_reported_user_id is null or not exists(select 1 from public.profiles where id = p_reported_user_id) then
    raise exception 'That student could not be found.';
  end if;
  if p_reported_user_id = v_user then raise exception 'You cannot report yourself.'; end if;
  if (select count(*) from public.reports where reporter_id = v_user
      and created_at > now() - interval '24 hours') >= 10 then
    raise exception 'You have sent a lot of reports today. Please try again tomorrow.';
  end if;
  if exists(select 1 from public.reports where reporter_id = v_user and status = 'OPEN'
      and reported_user_id = p_reported_user_id
      and listing_id is not distinct from p_listing_id) then
    raise exception 'You have already reported this. An admin will review it.';
  end if;
  insert into public.reports(reporter_id, reported_user_id, listing_id, reason, details)
    values (v_user, p_reported_user_id, p_listing_id, p_reason, nullif(btrim(coalesce(p_details, '')), ''));
  -- Three different students reporting an available listing hides it until review.
  if p_listing_id is not null and v_listing.status = 'AVAILABLE' and v_listing.archived_at is null
     and (select count(distinct reporter_id) from public.reports
          where listing_id = p_listing_id and status = 'OPEN') >= 3 then
    update public.listings set archived_at = now(), archived_by = null where id = p_listing_id;
    v_hidden := true;
  end if;
  return jsonb_build_object('ok', true, 'hidden', v_hidden);
end;
$$;

-- p_action: 'action' (archive the listing, if any, and close its reports) or
-- 'dismiss' (close the reports; a listing hidden automatically is restored).
create function public.resolve_report(p_report_id uuid, p_action text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_admin uuid := auth.uid();
  v public.reports%rowtype;
  v_listing public.listings%rowtype;
begin
  if not public.is_kostcycle_admin() then raise exception 'Admin access required.'; end if;
  if p_action is null or p_action not in ('action','dismiss') then
    raise exception 'Choose action or dismiss.';
  end if;
  select * into v from public.reports where id = p_report_id;
  if not found then raise exception 'Report not found.'; end if;
  if v.listing_id is not null then
    select * into v_listing from public.listings where id = v.listing_id for update;
    if found and v_listing.status = 'AVAILABLE' then
      if p_action = 'action' and v_listing.archived_at is null then
        update public.listings set archived_at = now(), archived_by = v_admin where id = v.listing_id;
      elsif p_action = 'dismiss' and v_listing.archived_at is not null and v_listing.archived_by is null then
        update public.listings set archived_at = null, archived_by = null where id = v.listing_id;
      end if;
    end if;
    update public.reports
      set status = case p_action when 'action' then 'ACTIONED' else 'DISMISSED' end,
          resolved_at = now(), resolved_by = v_admin
      where listing_id = v.listing_id and status = 'OPEN';
  else
    update public.reports
      set status = case p_action when 'action' then 'ACTIONED' else 'DISMISSED' end,
          resolved_at = now(), resolved_by = v_admin
      where id = p_report_id and status = 'OPEN';
  end if;
end;
$$;

revoke all on function public.block_user(uuid), public.unblock_user(uuid),
  public.reservation_blocked(uuid), public.report_content(uuid,uuid,text,text),
  public.resolve_report(uuid,text) from public, anon, authenticated;
grant execute on function public.block_user(uuid), public.unblock_user(uuid),
  public.reservation_blocked(uuid), public.report_content(uuid,uuid,text,text),
  public.resolve_report(uuid,text) to authenticated;
revoke all on function kostcycle_private.blocked_between(uuid,uuid),
  kostcycle_private.guard_reservation_blocks() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: admins see new reports live (RLS still applies).
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists(select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists(select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'reports') then
    alter publication supabase_realtime add table public.reports;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
