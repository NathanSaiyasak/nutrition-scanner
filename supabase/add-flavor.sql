-- Nutrition Scanner: add the optional Flavor box to the shared table (30 Nov 2026).
-- Run this once, after add-ingredients.sql: Supabase > SQL Editor > New query > paste everything > Run.
-- Safe to run again. Products already in the table keep working; their Flavor is just empty.
-- Until it is run, the app still saves products (the database ignores the flavor), so run it before
-- the version with the Flavor box goes live, or flavors typed meanwhile stay on the phone only.

-- 1. One new optional column, kept exactly as typed (same limit as Brand).
alter table public.added_products
  add column if not exists flavor text check (char_length(flavor) <= 100);

-- 2. The add_product function now saves it too. The passcode check and everything else is unchanged.
create or replace function public.add_product(p_passcode text, p_product jsonb)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  new_id bigint;
begin
  if not public.check_passcode(p_passcode) then
    raise exception 'Wrong contributor passcode' using errcode = '28P01';
  end if;
  insert into public.added_products (
    barcode, kind, name, brand, quantity, basis, serving_size,
    energy_kcal, fat_g, saturated_fat_g, carbohydrates_g, sugars_g, fibre_g, protein_g, salt_g, sodium_mg,
    add_seconds, added_at, ingredients, ins_numbers, flavor
  ) values (
    p_product->>'barcode', coalesce(p_product->>'kind', 'new'), p_product->>'name',
    nullif(p_product->>'brand', ''), nullif(p_product->>'quantity', ''), p_product->>'basis',
    nullif(p_product->>'serving_size', ''),
    p_product->>'energy_kcal', p_product->>'fat_g', p_product->>'saturated_fat_g',
    p_product->>'carbohydrates_g', p_product->>'sugars_g', p_product->>'fibre_g',
    p_product->>'protein_g', p_product->>'salt_g', p_product->>'sodium_mg',
    (p_product->>'add_seconds')::integer, (p_product->>'added_at')::timestamptz,
    nullif(p_product->>'ingredients', ''), nullif(p_product->>'ins_numbers', ''),
    nullif(p_product->>'flavor', '')
  )
  returning id into new_id;
  return new_id;
end;
$$;

revoke execute on function public.add_product(text, jsonb) from public;
grant execute on function public.add_product(text, jsonb) to anon, authenticated;
