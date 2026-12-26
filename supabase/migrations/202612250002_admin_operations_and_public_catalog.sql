-- Admin operations and public catalogue permissions.
-- Apply only to the dedicated DRESSED Supabase project after the initial schema.

-- Public visitors can read only the fields needed for the public catalogue.
revoke all on public.products from anon;
grant select (id, sku, name, description, category, size_label, measurements, composition, price_cents, status, is_published, created_at, updated_at) on public.products to anon;
revoke all on public.product_images from anon;
grant select (id, product_id, storage_path, alt_text, sort_order, created_at) on public.product_images to anon;

drop policy if exists "public reads available products" on public.products;
create policy "public reads available products" on public.products
for select to anon using (is_published = true and status = 'available');

drop policy if exists "admins read all products" on public.products;
create policy "admins read all products" on public.products
for select to authenticated using (public.is_dressed_admin());

drop policy if exists "public reads images for available products" on public.product_images;
create policy "public reads images for available products" on public.product_images
for select to anon using (
  exists (select 1 from public.products p where p.id = product_id and p.is_published = true and p.status = 'available')
);

drop policy if exists "admins read all product images" on public.product_images;
create policy "admins read all product images" on public.product_images
for select to authenticated using (public.is_dressed_admin());

-- Use invoker security so the view respects table grants and RLS.
drop view if exists public.public_catalog;
create view public.public_catalog
with (security_invoker = true)
as
select p.id, p.sku, p.name, p.description, p.category, p.size_label,
       p.measurements, p.composition, p.price_cents,
       coalesce(jsonb_agg(jsonb_build_object('storage_path',i.storage_path,'alt_text',i.alt_text) order by i.sort_order)
         filter (where i.id is not null), '[]'::jsonb) as images
from public.products p
left join public.product_images i on i.product_id=p.id
where p.is_published=true and p.status='available'
group by p.id;
grant select on public.public_catalog to anon, authenticated;

-- Public images are intentionally served from a dedicated public bucket.
-- No customer or financial data is stored in this bucket.
update storage.buckets set public = true where id = 'dressed-products';
drop policy if exists "public reads published dressed images" on storage.objects;
create policy "public reads published dressed images" on storage.objects
for select to anon, authenticated using (
  bucket_id='dressed-products'
  and exists (
    select 1 from public.product_images i
    join public.products p on p.id=i.product_id
    where i.storage_path=name and p.is_published=true and p.status='available'
  )
);

create or replace function public.admin_reserve_product(
  p_product_id uuid, p_customer_name text, p_customer_phone text, p_hours integer default 24
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare v_reservation_id uuid;
begin
  if not public.is_dressed_admin() then raise exception 'not authorized'; end if;
  if p_hours < 1 or p_hours > 72 then raise exception 'reservation duration must be 1-72 hours'; end if;
  update public.reservations set status='expired'
    where product_id=p_product_id and status='active' and expires_at<=now();
  update public.products set status='available', is_published=true
    where id=p_product_id and status='reserved'
      and not exists(select 1 from public.reservations where product_id=p_product_id and status='active');
  update public.products set status='reserved', is_published=false
    where id=p_product_id and status='available';
  if not found then raise exception 'product is not available'; end if;
  insert into public.reservations(product_id,customer_name,customer_phone,expires_at,created_by)
    values(p_product_id,trim(p_customer_name),trim(p_customer_phone),now()+make_interval(hours=>p_hours),auth.uid())
    returning id into v_reservation_id;
  return v_reservation_id;
end;
$$;

create or replace function public.admin_cancel_reservation(p_reservation_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare v_product_id uuid;
begin
  if not public.is_dressed_admin() then raise exception 'not authorized'; end if;
  update public.reservations set status='cancelled'
    where id=p_reservation_id and status='active' returning product_id into v_product_id;
  if v_product_id is null then raise exception 'active reservation not found'; end if;
  update public.products set status='available',is_published=true where id=v_product_id and status='reserved';
end;
$$;

create or replace function public.admin_register_sale(
  p_product_id uuid,p_customer_name text,p_customer_phone text,p_sale_price_cents integer,p_notes text default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare v_sale_id uuid;
begin
  if not public.is_dressed_admin() then raise exception 'not authorized'; end if;
  if p_sale_price_cents < 0 then raise exception 'invalid sale price'; end if;
  update public.reservations set status='converted'
    where product_id=p_product_id and status='active';
  update public.products set status='sold',is_published=false
    where id=p_product_id and status in ('available','reserved');
  if not found then raise exception 'product cannot be sold in current status'; end if;
  insert into public.sales(product_id,customer_name,customer_phone,sale_price_cents,notes,recorded_by)
    values(p_product_id,trim(p_customer_name),nullif(trim(p_customer_phone),''),p_sale_price_cents,p_notes,auth.uid())
    returning id into v_sale_id;
  return v_sale_id;
end;
$$;

create or replace function public.admin_expire_reservations()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare v_count integer;
begin
  if not public.is_dressed_admin() then raise exception 'not authorized'; end if;
  with expired as (
    update public.reservations set status='expired'
    where status='active' and expires_at<=now()
    returning product_id
  )
  update public.products p set status='available',is_published=true
  where p.id in (select product_id from expired) and p.status='reserved';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.admin_reserve_product(uuid,text,text,integer) from public, anon;
revoke all on function public.admin_cancel_reservation(uuid) from public, anon;
revoke all on function public.admin_register_sale(uuid,text,text,integer,text) from public, anon;
revoke all on function public.admin_expire_reservations() from public, anon;
grant execute on function public.admin_reserve_product(uuid,text,text,integer) to authenticated;
grant execute on function public.admin_cancel_reservation(uuid) to authenticated;
grant execute on function public.admin_register_sale(uuid,text,text,integer,text) to authenticated;
grant execute on function public.admin_expire_reservations() to authenticated;
