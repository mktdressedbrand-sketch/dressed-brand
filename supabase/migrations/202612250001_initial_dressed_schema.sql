-- DRESSED — ONE OF ONE
-- Initial schema. Apply only to the dedicated DRESSED Supabase project.
-- No seed products are inserted: the 35 real pieces must be entered after verification.

create extension if not exists pgcrypto;

create table if not exists public.staff_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'staff' check (role in ('admin', 'staff')),
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  sku text not null unique check (sku ~ '^DRS-[0-9]{3}$'),
  name text not null,
  description text not null default '',
  category text not null,
  size_label text,
  measurements jsonb not null default '{}'::jsonb,
  composition text,
  price_cents integer not null default 0 check (price_cents >= 0),
  cost_cents integer not null default 0 check (cost_cents >= 0),
  status text not null default 'draft' check (status in ('draft', 'available', 'reserved', 'sold')),
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not is_published or status = 'available')
);

create table if not exists public.product_images (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  storage_path text not null unique,
  alt_text text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.reservations (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  customer_name text not null,
  customer_phone text not null,
  expires_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'expired', 'cancelled', 'converted')),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  check (expires_at > created_at)
);

create unique index if not exists one_active_reservation_per_product
  on public.reservations(product_id) where status = 'active';

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null unique references public.products(id),
  customer_name text not null,
  customer_phone text,
  sale_price_cents integer not null check (sale_price_cents >= 0),
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'cancelled')),
  sold_at timestamptz not null default now(),
  notes text,
  recorded_by uuid references auth.users(id)
);

create or replace function public.is_dressed_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.staff_profiles p
    where p.user_id = (select auth.uid()) and p.role = 'admin'
  );
$$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists products_set_updated_at on public.products;
create trigger products_set_updated_at
before update on public.products
for each row execute function public.set_updated_at();

alter table public.staff_profiles enable row level security;
alter table public.products enable row level security;
alter table public.product_images enable row level security;
alter table public.reservations enable row level security;
alter table public.sales enable row level security;

drop policy if exists "staff can read own profile" on public.staff_profiles;
create policy "staff can read own profile" on public.staff_profiles
for select to authenticated using (user_id = (select auth.uid()) or public.is_dressed_admin());

drop policy if exists "admins manage staff profiles" on public.staff_profiles;
create policy "admins manage staff profiles" on public.staff_profiles
for all to authenticated using (public.is_dressed_admin()) with check (public.is_dressed_admin());

drop policy if exists "admins manage products" on public.products;
create policy "admins manage products" on public.products
for all to authenticated using (public.is_dressed_admin()) with check (public.is_dressed_admin());

drop policy if exists "admins manage product images" on public.product_images;
create policy "admins manage product images" on public.product_images
for all to authenticated using (public.is_dressed_admin()) with check (public.is_dressed_admin());

drop policy if exists "admins manage reservations" on public.reservations;
create policy "admins manage reservations" on public.reservations
for all to authenticated using (public.is_dressed_admin()) with check (public.is_dressed_admin());

drop policy if exists "admins manage sales" on public.sales;
create policy "admins manage sales" on public.sales
for all to authenticated using (public.is_dressed_admin()) with check (public.is_dressed_admin());

-- Public visitors receive only explicitly published, available catalogue fields.
-- Cost, customer data, reservations, and sales are never included in this view.
create or replace view public.public_catalog
with (security_barrier = true)
as
select
  p.id, p.sku, p.name, p.description, p.category, p.size_label,
  p.measurements, p.composition, p.price_cents,
  coalesce(
    jsonb_agg(
      jsonb_build_object('storage_path', i.storage_path, 'alt_text', i.alt_text)
      order by i.sort_order
    ) filter (where i.id is not null),
    '[]'::jsonb
  ) as images
from public.products p
left join public.product_images i on i.product_id = p.id
where p.is_published = true and p.status = 'available'
group by p.id;

revoke all on public.products, public.product_images, public.reservations, public.sales, public.staff_profiles from anon, authenticated;
grant select on public.public_catalog to anon, authenticated;
grant select, insert, update, delete on public.staff_profiles, public.products, public.product_images, public.reservations, public.sales to authenticated;

-- Storage bucket is private. Only admins can read or change product assets.
insert into storage.buckets (id, name, public)
values ('dressed-products', 'dressed-products', false)
on conflict (id) do nothing;

drop policy if exists "admins access dressed product assets" on storage.objects;
create policy "admins access dressed product assets" on storage.objects
for all to authenticated
using (bucket_id = 'dressed-products' and public.is_dressed_admin())
with check (bucket_id = 'dressed-products' and public.is_dressed_admin());

comment on table public.products is 'Unique DRESSED pieces. cost_cents is private administrative data.';
comment on table public.reservations is 'Timed holds for a unique piece; one active reservation per product.';
comment on table public.sales is 'One sale record per unique product. No commission fields.';
