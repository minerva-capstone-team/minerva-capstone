-- Panel en vivo: publica los cambios de pedidos y de cuentas de Instagram por Supabase Realtime.
-- Realtime respeta la seguridad por filas: solo la administradora recibe estos cambios. Es repetible.
do $$
declare t text;
begin
  foreach t in array array['orders', 'instagram_signups'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
