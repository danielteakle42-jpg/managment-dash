
-- Platinum Creator Hub mobile web push, subscription storage and event queue.
create schema if not exists private;
create table if not exists public.push_server_config (
  id boolean primary key default true check (id),
  vapid_public_key text not null,
  vapid_private_key text not null,
  dispatch_secret text not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  username text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  categories jsonb not null default '{"campaigns":true,"milestones":true,"battles":true,"announcements":true}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_success_at timestamptz
);
create index if not exists push_subscriptions_recipient_idx on public.push_subscriptions(username) where active;
create table if not exists public.push_deliveries (
  notification_id bigint not null references public.hub_notifications(id) on delete cascade,
  subscription_id bigint not null references public.push_subscriptions(id) on delete cascade,
  status text not null default 'pending',
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_error text,
  primary key (notification_id, subscription_id)
);
create index if not exists push_deliveries_pending_idx on public.push_deliveries(status,next_attempt_at);
create table if not exists public.push_event_keys (
  key text primary key,
  created_at timestamptz not null default now()
);
do $$
declare t text;
begin
  foreach t in array array['push_server_config','push_subscriptions','push_deliveries','push_event_keys'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select,insert,update,delete on public.%I to service_role', t);
  end loop;
end $$;
grant usage on schema private to postgres;
revoke all on schema private from public, anon, authenticated;

create or replace function private.push_campaign_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if NEW.active and (TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and (OLD.active is distinct from NEW.active or OLD.title is distinct from NEW.title))) then
    insert into public.hub_notifications(recipient_username,type,title,body,link_view)
    select distinct lower(trim(leading '@' from cm.username)), 'campaign',
       left('Campaign update: '||NEW.title,120),
       'New Platinum campaign artwork is available. Open Campaigns to view it, and check TikTok for official requirements.',
       'campaigns'
      from public.creator_metrics cm
     where cm.username is not null and btrim(cm.username) <> '';
  end if;
  return NEW;
end $$;
drop trigger if exists push_campaign_event on public.campaign_banners;
create trigger push_campaign_event after insert or update on public.campaign_banners
for each row execute function private.push_campaign_notification();

create or replace function private.push_battle_booking_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if NEW.battle_date >= current_date then
    insert into public.hub_notifications(recipient_username,type,title,body,link_view)
    values (lower(trim(leading '@' from NEW.username)), 'battles', 'Your 1v1 time is booked',
      'You booked '||to_char(NEW.battle_date,'DD Mon YYYY')||' at '||NEW.battle_time||'. A manager will match you with an opponent.',
      'arrangedBattles');
  end if;
  return NEW;
end $$;
drop trigger if exists push_booking_event on public.battle_bookings;
create trigger push_booking_event after insert on public.battle_bookings
for each row execute function private.push_battle_booking_notification();

create or replace function private.push_battle_match_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare other_user text; x record; event_key text;
begin
  if (select count(*) from public.battle_match_entries where match_id = NEW.match_id) < 2 then return NEW; end if;
  for x in select username,battle_date,battle_time from public.battle_match_entries where match_id = NEW.match_id loop
    event_key := 'matched:'||NEW.match_id||':'||lower(trim(leading '@' from x.username));
    insert into public.push_event_keys(key) values(event_key) on conflict do nothing;
    if found then
      select username into other_user from public.battle_match_entries where match_id = NEW.match_id and username <> x.username limit 1;
      insert into public.hub_notifications(recipient_username,type,title,body,link_view)
      values(lower(trim(leading '@' from x.username)),'battles','Your 1v1 battle is confirmed!',
        'You have been matched with @'||coalesce(other_user,'your opponent')||' for '||
        to_char(x.battle_date,'DD Mon YYYY')||' at '||x.battle_time||'. Open Arranged Battles for details.',
        'arrangedBattles');
    end if;
  end loop;
  return NEW;
end $$;
drop trigger if exists push_match_event on public.battle_match_entries;
create trigger push_match_event after insert or update of match_id,username,battle_date,battle_time on public.battle_match_entries
for each row execute function private.push_battle_match_notification();

create or replace function private.push_milestone_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t record; progress_pct numeric; stage int; event_key text; month_key text; tier_name text; title_msg text; body_msg text;
begin
  if TG_OP='UPDATE' and NEW.diamonds is not distinct from OLD.diamonds
     and NEW.live_minutes is not distinct from OLD.live_minutes
     and NEW.valid_live_days is not distinct from OLD.valid_live_days then return NEW; end if;
  if NEW.username is null or btrim(NEW.username)='' then return NEW; end if;
  month_key := coalesce(nullif(NEW.data_period,''), to_char(current_date,'YYYY-MM'));
  for t in select * from (values
    (1,'Rising Star',100000::numeric,30::numeric,15::numeric),
    (2,'Platinum Pro',250000::numeric,60::numeric,20::numeric),
    (3,'Platinum Elite',500000::numeric,100::numeric,25::numeric),
    (4,'Millionaires Club',1000000::numeric,120::numeric,30::numeric)
  ) as tiers(tier,name,diamonds,hours,days) loop
    progress_pct := least(100,
       100 * coalesce(NEW.diamonds,0)::numeric/t.diamonds,
       100 * coalesce(NEW.live_minutes,0)::numeric/(t.hours*60),
       100 * coalesce(NEW.valid_live_days,0)::numeric/t.days);
    stage := case when progress_pct >= 100 then 100 when progress_pct >= 90 then 90 when progress_pct >= 80 then 80 else 0 end;
    if stage = 0 then continue; end if;
    event_key := 'milestone:'||lower(trim(leading '@' from NEW.username))||':'||month_key||':'||t.tier||':'||stage;
    insert into public.push_event_keys(key) values(event_key) on conflict do nothing;
    if found then
      if stage=100 then
        title_msg := 'You unlocked '||t.name||'!';
        body_msg := 'All three incentive goals are complete. Open My Progress to see your Platinum Points.';
      else
        title_msg := 'You are '||stage||'% of the way to '||t.name;
        body_msg := 'Nearly there! Open My Progress to see which diamonds, LIVE hours or valid days are still needed.';
      end if;
      insert into public.hub_notifications(recipient_username,type,title,body,link_view)
      values(lower(trim(leading '@' from NEW.username)),'milestones',title_msg,body_msg,'dashboard');
    end if;
  end loop;
  return NEW;
end $$;
drop trigger if exists push_milestone_event on public.creator_metrics;
create trigger push_milestone_event after insert or update on public.creator_metrics
for each row execute function private.push_milestone_notification();
