-- Prende la seguridad por filas (RLS) en TODAS las tablas del esquema public
-- (07/12/2026). La web nunca usa la clave pública "anon" de Supabase: todo
-- pasa por la API con la clave service_role, que se salta RLS, así que nada
-- deja de funcionar. Lo que cambia: si algún día se filtra la clave anon (o
-- la URL del proyecto con ella), con RLS prendido y sin políticas NO se puede
-- leer ni escribir ninguna tabla directo (antes app_users y purchases, con
-- las contraseñas de las cuentas, quedaban abiertas: supabase-schema.sql las
-- tenía con RLS apagado).
--
-- Se puede correr las veces que haga falta (también después de crear tablas
-- nuevas). Supabase → SQL Editor → New query → pegar → Run.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;

-- Además, que las claves anon/authenticated no tengan permisos sobre las
-- tablas (doble candado: aunque alguien agregue una política por error).
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
-- (La única función con poder, tarjeta_mover, ya está cerrada a anon en
-- add_tarjeta_rey.sql.)

-- Para revisar: todas deberían decir rowsecurity = true.
SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;
