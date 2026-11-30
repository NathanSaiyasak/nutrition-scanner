-- AI label reader (30 Nov 2026): passcode check and a daily limit for the read-label function.
-- Run once in Supabase: SQL Editor > New query > paste > Run. (Already run on the live project 30 Nov 2026.)
--
-- Only a count per day is kept: no photo, no product, no phone. The limit caps the cost
-- (200 reads a day is about $0.30 at most). Change it in supabase/functions/read-label/index.ts.

create table if not exists private.label_reader_days (
  day   date primary key,
  reads integer not null default 0
);

-- Checks the contributor passcode, then adds 1 to today's count (Bangkok day) if under the limit.
-- Returns 'ok', 'wrong-passcode' or 'limit'. Only the read-label function can call it (service role).
create or replace function public.claim_label_read(p_passcode text, p_limit integer)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  today date := (now() at time zone 'Asia/Bangkok')::date;
  n integer;
begin
  if not public.check_passcode(p_passcode) then
    return 'wrong-passcode';
  end if;
  insert into private.label_reader_days as d (day, reads) values (today, 1)
  on conflict (day) do update set reads = d.reads + 1
    where d.reads < p_limit
  returning reads into n;
  if n is null then
    return 'limit';
  end if;
  return 'ok';
end;
$$;

revoke execute on function public.claim_label_read(text, integer) from public, anon, authenticated;
grant execute on function public.claim_label_read(text, integer) to service_role;
