-- =============================================================================
-- Dark Toing — Supabase (PostgreSQL) Schema
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> New Query -> Run
-- Project: Dark-toing (plphlzmjojyzlrvustgl)
-- =============================================================================

create extension if not exists pgcrypto;

-- 1) Saved Swiggy/Toing Accounts per Telegram User
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  telegram_user_id text not null default 'default',
  phone text not null,
  tid text not null default '',
  token text not null default '',
  user_id text not null default '',
  user_name text not null default 'Toing User',
  email text not null default '',
  is_active boolean not null default false,
  is_used boolean not null default false,
  claimed_referral boolean not null default false,
  addresses jsonb not null default '[]'::jsonb,
  selected_address_id text not null default '',
  raw_session jsonb not null default '{}'::jsonb,
  last_login timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint accounts_user_phone_unique unique (telegram_user_id, phone)
);

create index if not exists idx_accounts_tg_user on public.accounts (telegram_user_id);

-- 2) Persistent Per-User Addresses
create table if not exists public.user_addresses (
  telegram_user_id text primary key,
  addresses jsonb not null default '[]'::jsonb,
  selected_address_id text not null default '',
  updated_at timestamptz not null default now()
);

-- 3) User Stats / Wallets (Free Mode: balance kept for stats/legacy compatibility)
create table if not exists public.wallets (
  telegram_user_id text primary key,
  balance numeric(12, 2) not null default 0 check (balance >= 0),
  total_deposited numeric(12, 2) not null default 0,
  total_orders integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  telegram_user_id text not null,
  type text not null check (type in ('CREDIT', 'DEBIT')),
  amount numeric(12, 2) not null default 0,
  utr text unique,
  order_id text not null default '',
  description text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_wallet_txns_tg_user on public.wallet_transactions (telegram_user_id);
create index if not exists idx_wallet_txns_order on public.wallet_transactions (order_id);

-- 4) Global Bot Settings (Force Join, Bulk Limits, etc.)
create table if not exists public.settings (
  key text primary key default 'app_config',
  order_fee numeric(10, 2) not null default 0,
  min_deposit numeric(10, 2) not null default 0,
  force_join_enabled boolean not null default false,
  force_join_channel text not null default '',
  force_join_url text not null default '',
  default_bulk_limit integer not null default 20 check (default_bulk_limit >= 1),
  updated_at timestamptz not null default now()
);

insert into public.settings (key, order_fee, min_deposit, force_join_enabled, default_bulk_limit)
values ('app_config', 0, 0, false, 20)
on conflict (key) do nothing;

-- 5) Referral Tracking & Bulk Login Access
create table if not exists public.bulk_access (
  telegram_user_id text primary key,
  max_json integer not null default 0,
  used_count integer not null default 0,
  expires_at timestamptz,
  referred_by text not null default '',
  pending_referred_by text not null default '',
  refer_status text not null default '' check (refer_status in ('', 'pending', 'verified', 'left_channel', 'failed')),
  referee_username text not null default '',
  referee_name text not null default '',
  refer_count integer not null default 0 check (refer_count >= 0),
  spent_refer_points integer not null default 0 check (spent_refer_points >= 0),
  bonus_json integer not null default 0 check (bonus_json >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Idempotent migration for existing databases
alter table public.bulk_access add column if not exists referee_username text not null default '';
alter table public.bulk_access add column if not exists referee_name text not null default '';
alter table public.bulk_access drop constraint if exists bulk_access_refer_status_check;
alter table public.bulk_access add constraint bulk_access_refer_status_check
  check (refer_status in ('', 'pending', 'verified', 'left_channel', 'failed'));
create index if not exists idx_bulk_access_referred_by on public.bulk_access (referred_by, refer_status)
  where referred_by <> '';

-- 6) Strict IP + Device Verification (1 Device & 1 IP = 1 Bot Account, No Multi-Refer)
create table if not exists public.verifications (
  telegram_user_id text primary key,
  device_hash text not null default '',
  ip_hash text not null default '',
  persist_hash text not null default '',
  user_agent text not null default '',
  status text not null default 'failed' check (status in ('verified', 'failed')),
  fail_reason text not null default '' check (fail_reason in ('', 'DUPLICATE_DEVICE', 'DUPLICATE_IP', 'VPN_DETECTED', 'FOREIGN_COUNTRY')),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Idempotent migration for existing databases
alter table public.verifications add column if not exists persist_hash text not null default '';

-- Partial unique indexes guarantee no race condition can verify 2 accounts on same device, IP, or persistent browser token
create unique index if not exists idx_verifications_unique_device
  on public.verifications (device_hash)
  where status = 'verified' and device_hash <> '';

create unique index if not exists idx_verifications_unique_ip
  on public.verifications (ip_hash)
  where status = 'verified' and ip_hash <> '';

create unique index if not exists idx_verifications_unique_persist
  on public.verifications (persist_hash)
  where status = 'verified' and persist_hash <> '';

-- 7) Admin Stock Categories & Toing JSON Stock Items
create table if not exists public.stock_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  refer_cost integer not null default 1 check (refer_cost >= 1 and refer_cost <= 1000),
  description text not null default 'Instant use only',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.stock_items (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.stock_categories(id) on delete cascade,
  payload text not null,
  claimed_by text not null default '',
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_stock_items_cat_unclaimed
  on public.stock_items (category_id, created_at)
  where claimed_by = '';

-- =============================================================================
-- Atomic RPC Functions (Prevent Double-Claim / Double-Spend Under Concurrency)
-- =============================================================================

create or replace function public.claim_stock_item(p_category_id uuid, p_user_id text)
returns table (
  id uuid,
  category_id uuid,
  payload text,
  claimed_by text,
  claimed_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with picked as (
    select si.id
    from public.stock_items si
    where si.category_id = p_category_id
      and si.claimed_by = ''
    order by si.created_at asc
    limit 1
    for update skip locked
  )
  update public.stock_items s
  set claimed_by = p_user_id,
      claimed_at = now()
  from picked
  where s.id = picked.id
  returning s.id, s.category_id, s.payload, s.claimed_by, s.claimed_at;
end;
$$;

create or replace function public.spend_refer_points(p_user_id text, p_cost integer)
returns table (
  ok boolean,
  refer_count integer,
  spent_refer_points integer,
  available_points integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.bulk_access%rowtype;
begin
  update public.bulk_access ba
  set spent_refer_points = ba.spent_refer_points + greatest(1, p_cost),
      updated_at = now()
  where ba.telegram_user_id = p_user_id
    and (ba.refer_count - ba.spent_refer_points) >= greatest(1, p_cost)
  returning * into v_row;

  if found then
    return query select
      true,
      v_row.refer_count,
      v_row.spent_refer_points,
      greatest(0, v_row.refer_count - v_row.spent_refer_points);
  else
    select * into v_row from public.bulk_access where telegram_user_id = p_user_id;
    return query select
      false,
      coalesce(v_row.refer_count, 0),
      coalesce(v_row.spent_refer_points, 0),
      greatest(0, coalesce(v_row.refer_count, 0) - coalesce(v_row.spent_refer_points, 0));
  end if;
end;
$$;

-- Lock down RPC execution to service_role only (server backend)
revoke execute on function public.claim_stock_item(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_stock_item(uuid, text) to service_role;
revoke execute on function public.spend_refer_points(text, integer) from public, anon, authenticated;
grant execute on function public.spend_refer_points(text, integer) to service_role;

-- =============================================================================
-- Enable Row Level Security (RLS) on all tables.
-- Server uses secret/service_role key (bypasses RLS); public/anon access denied.
-- =============================================================================

alter table public.accounts enable row level security;
alter table public.user_addresses enable row level security;
alter table public.wallets enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.settings enable row level security;
alter table public.bulk_access enable row level security;
alter table public.verifications enable row level security;
alter table public.stock_categories enable row level security;
alter table public.stock_items enable row level security;
