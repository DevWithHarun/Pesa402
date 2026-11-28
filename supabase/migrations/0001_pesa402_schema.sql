-- Pesa402 Supabase / Postgres schema + worker lease RPCs

create extension if not exists pgcrypto;

create table if not exists auth_nonces (
  nonce text primary key,
  wallet_pubkey text not null,
  message text not null,
  expires_at timestamptz not null,
  used_at timestamptz null,
  created_at timestamptz not null default now()
);

create index if not exists idx_auth_nonces_wallet on auth_nonces (wallet_pubkey, expires_at);

create table if not exists recipients (
  id uuid primary key default gen_random_uuid(),
  privy_did text unique null,
  wallet_pubkey text not null unique,
  handle text unique null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists destinations (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references recipients(id) on delete cascade,
  kind text not null check (kind in ('mobile_money', 'savings', 'shared')),
  label text not null,
  wallet_pubkey text null,
  token_account text not null,
  payout_msisdn_enc bytea null,
  verified_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint destinations_wallet_required_for_onchain
    check (kind = 'mobile_money' or wallet_pubkey is not null)
);

create index if not exists idx_destinations_recipient on destinations (recipient_id);

create table if not exists pending_rules (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null unique references recipients(id) on delete cascade,
  version integer not null,
  rule_pda text not null,
  private_rule_pda text null,
  tee_validator text null,
  offramp_bps integer not null default 0,
  shielded_bps integer not null default 0,
  offramp_is_residual boolean not null default false,
  salt_hex text null,
  commitment_hex text not null,
  shares jsonb not null,
  unsigned_tx text not null,
  per_unsigned_tx text null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists rules (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references recipients(id) on delete cascade,
  version integer not null,
  onchain_pda text not null,
  private_rule_pda text null,
  tee_validator text null,
  offramp_bps integer not null default 0,
  shielded_bps integer not null default 0,
  offramp_is_residual boolean not null default false,
  commitment_hex text null,
  per_configured boolean not null default false,
  tx_signature text not null,
  per_tx_signature text null,
  created_at timestamptz not null default now(),
  unique (recipient_id, version)
);

create table if not exists rule_shares (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid not null references rules(id) on delete cascade,
  destination_id uuid not null references destinations(id) on delete restrict,
  position smallint not null,
  bps integer not null check (bps >= 1 and bps <= 10000),
  is_residual boolean not null default false,
  is_shielded_residual boolean not null default false,
  unique (rule_id, position),
  unique (rule_id, destination_id)
);

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references recipients(id) on delete cascade,
  rule_id uuid references rules(id) on delete restrict,
  invoice_id_hex text not null unique,
  onchain_pda text not null,
  vault_ata text not null,
  mint text not null,
  amount_base bigint not null check (amount_base > 0),
  memo text null,
  status text not null default 'open' check (status in ('open', 'paid', 'cancelled', 'expired')),
  onchain_status text not null default 'lazy' check (onchain_status in ('lazy', 'created', 'distributed_l1', 'completed', 'closed')),
  shield_ticket_pda text null,
  offramp_claim_pda text null,
  expires_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_invoices_recipient on invoices (recipient_id, created_at desc);
create index if not exists idx_invoices_open_onchain on invoices (status, onchain_status, expires_at);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null unique references invoices(id) on delete cascade,
  payer_pubkey text null,
  x402_signature text not null,
  settle_status text not null default 'claiming' check (settle_status in ('claiming', 'settle_unknown', 'settled', 'finalized')),
  raw_tx_base64 text null,
  retry_count integer not null default 0,
  next_retry_at timestamptz not null default now(),
  lease_until timestamptz null,
  finalized_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_payments_unfinalized on payments (finalized_at, next_retry_at, lease_until);

create table if not exists distributions (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null unique references invoices(id) on delete cascade,
  tx_signature text not null,
  per_tx_signature text null,
  shielded_status text not null default 'none' check (shielded_status in ('none', 'pending_per', 'completed')),
  amounts jsonb not null,
  finalized_at timestamptz not null default now()
);

create table if not exists payouts (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  destination_id uuid not null references destinations(id) on delete restrict,
  idempotency_key text not null unique,
  provider text not null,
  status text not null check (status in ('awaiting_distribution', 'quoted', 'submitted', 'processing', 'delivered', 'failed', 'expired')),
  quote jsonb null,
  provider_ref text null,
  error text null,
  onchain_settled_sig text null,
  onchain_refund_sig text null,
  lease_until timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_payouts_pending on payouts (status, updated_at, lease_until);

create table if not exists mock_chain_balances (
  vault_ata text primary key,
  amount_base bigint not null default 0
);

-- Concurrent worker lease helpers (R10/R11)
create or replace function claim_payment_batch(batch_limit integer default 20, lease_seconds integer default 30)
returns setof payments
language sql
as $$
  update payments
  set lease_until = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id in (
    select id
    from payments
    where finalized_at is null
      and next_retry_at <= now()
      and (lease_until is null or lease_until < now())
    order by next_retry_at asc
    limit batch_limit
    for update skip locked
  )
  returning *;
$$;

create or replace function claim_payout_batch(batch_limit integer default 50, lease_seconds integer default 30)
returns setof payouts
language sql
as $$
  update payouts
  set lease_until = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id in (
    select id
    from payouts
    where status not in ('delivered', 'failed', 'expired')
      and (lease_until is null or lease_until < now())
    order by updated_at asc
    limit batch_limit
    for update skip locked
  )
  returning *;
$$;
