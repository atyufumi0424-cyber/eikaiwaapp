-- iPhone announcements. All writes go through the authenticated Edge Function.
create table if not exists public.speakup_ios_devices (
  id uuid primary key,
  secret_hash text not null,
  token text not null check (token ~ '^[a-f0-9]{64,256}$'),
  environment text not null check (environment in ('sandbox','production')),
  name text not null default 'iPhone',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists speakup_ios_devices_enabled on public.speakup_ios_devices(enabled);
create table if not exists public.speakup_ios_notices (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  body text not null check (char_length(body) between 1 and 500),
  category text not null default 'notice' check (category in ('notice','update','event')),
  destination text not null default 'home' check (destination in ('home','conversation','summary','quiz','shop')),
  status text not null default 'draft' check (status in ('draft','sending','sent','partial','failed','published')),
  is_test boolean not null default false,
  test_device_id uuid references public.speakup_ios_devices(id) on delete set null,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  last_error text
);
create index if not exists speakup_ios_notices_feed on public.speakup_ios_notices(published_at desc) where not is_test and published_at is not null;
create table if not exists public.speakup_ios_deliveries (
  id uuid primary key default gen_random_uuid(),
  notice_id uuid not null references public.speakup_ios_notices(id) on delete cascade,
  device_id uuid not null references public.speakup_ios_devices(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  reason text,
  updated_at timestamptz not null default now(),
  unique(notice_id,device_id)
);
alter table public.speakup_ios_devices enable row level security;
alter table public.speakup_ios_notices enable row level security;
alter table public.speakup_ios_deliveries enable row level security;
revoke all on public.speakup_ios_devices,public.speakup_ios_notices,public.speakup_ios_deliveries from anon,authenticated;
grant all on public.speakup_ios_devices,public.speakup_ios_notices,public.speakup_ios_deliveries to service_role;
notify pgrst, 'reload schema';
