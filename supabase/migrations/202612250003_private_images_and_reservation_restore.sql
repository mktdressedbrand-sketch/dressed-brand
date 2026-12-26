-- Keep product assets in a private bucket; public access is granted only to
-- objects attached to published, available catalogue entries.
update storage.buckets set public=false where id='dressed-products';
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

alter table public.reservations
add column if not exists restore_published boolean not null default false;

create or replace function public.admin_reserve_product(
  p_product_id uuid, p_customer_name text, p_customer_phone text, p_hours integer default 24
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare v_reservation_id uuid; v_was_published boolean;
begin
  if not public.is_dressed_admin() then raise exception 'not authorized'; end if;
  if nullif(trim(p_customer_name),'') is null or nullif(trim(p_customer_phone),'') is null then raise exception 'customer name and phone are required'; end if;
  if p_hours < 1 or p_hours > 72 then raise exception 'reservation duration must be 1-72 hours'; end if;
  update public.reservations set status='expired'
    where product_id=p_product_id and status='active' and expires_at<=now();
  select is_published into v_was_published from public.products
    where id=p_product_id and status='available' for update;
  if not found then raise exception 'product is not available'; end if;
  update public.products set status='reserved',is_published=false where id=p_product_id;
  insert into public.reservations(product_id,customer_name,customer_phone,expires_at,created_by,restore_published)
    values(p_product_id,trim(p_customer_name),trim(p_customer_phone),now()+make_interval(hours=>p_hours),auth.uid(),v_was_published)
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
declare v_product_id uuid; v_restore boolean;
begin
  if not public.is_dressed_admin() then raise exception 'not authorized'; end if;
  update public.reservations set status='cancelled'
    where id=p_reservation_id and status='active'
    returning product_id,restore_published into v_product_id,v_restore;
  if v_product_id is null then raise exception 'active reservation not found'; end if;
  update public.products set status='available',is_published=v_restore where id=v_product_id and status='reserved';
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
    returning product_id,restore_published
  )
  update public.products p set status='available',is_published=e.restore_published
  from expired e where p.id=e.product_id and p.status='reserved';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
