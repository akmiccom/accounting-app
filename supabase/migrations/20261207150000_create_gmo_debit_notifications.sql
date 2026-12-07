-- Mirrors the applied Supabase migration for Gmail Visa debit notifications.
create table if not exists accounting.gmo_debit_notifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references accounting.companies(id),
  gmail_message_id text not null,
  gmail_account text not null default 'akmiccom@gmail.com',
  email_subject text not null,
  usage_at timestamptz not null,
  usage_date date not null,
  amount numeric(14,2) not null check (amount >= 0),
  merchant_name text not null,
  account_ending text,
  gmail_url text not null,
  receipt_id uuid unique references accounting.receipts(id),
  bank_transaction_id uuid unique references accounting.bank_transactions(id),
  match_status text not null default 'unmatched'
    check (match_status in ('unmatched', 'matched', 'ambiguous')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(company_id, gmail_account, gmail_message_id)
);
create index if not exists gmo_debit_notifications_date_amount_idx
  on accounting.gmo_debit_notifications(company_id,usage_date,amount);
comment on table accounting.gmo_debit_notifications is
  'GMO Visa debit email notifications, timestamps, bank association and PDF storage reference; these notices are not invoices.';

alter table accounting.gmo_debit_notifications enable row level security;
