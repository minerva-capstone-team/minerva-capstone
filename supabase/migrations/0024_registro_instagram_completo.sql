-- =============================================================================
-- 0024 · Registro completo por Instagram
--
-- El bot ahora pide por DM nombre, teléfono y forma de entrega (dirección, comuna y
-- región, o retiro en tienda) y guarda el @usuario de Instagram. Al aprobar, la cuenta
-- se crea con esos datos ya cargados en "Mi cuenta". Es repetible.
-- =============================================================================

alter table public.instagram_signups add column if not exists step text;
alter table public.instagram_signups add column if not exists ig_username text check (ig_username is null or length(ig_username) <= 60);
alter table public.instagram_signups add column if not exists ig_name text check (ig_name is null or length(ig_name) <= 120);
alter table public.instagram_signups add column if not exists first_name text check (first_name is null or length(first_name) <= 80);
alter table public.instagram_signups add column if not exists last_name text check (last_name is null or length(last_name) <= 80);
alter table public.instagram_signups add column if not exists phone text check (phone is null or length(phone) <= 30);
alter table public.instagram_signups add column if not exists delivery text check (delivery is null or delivery in ('envio', 'retiro'));
alter table public.instagram_signups add column if not exists address text check (address is null or length(address) <= 200);
alter table public.instagram_signups add column if not exists comuna text check (comuna is null or length(comuna) <= 80);
alter table public.instagram_signups add column if not exists region text check (region is null or length(region) <= 80);
