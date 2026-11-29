-- =============================================================
-- Migración: cerrar sesión en todos los dispositivos
-- Correr en: Supabase Dashboard → SQL Editor → New query → Run
-- =============================================================
-- Las sesiones son cookies firmadas de 30 días. Hasta ahora no había forma de
-- cortar una robada sin cambiar AUTH_SECRET (y sacar a todos los clientes).
-- Con esta columna, "Cerrar sesión en todos los dispositivos" (Mi cuenta) y el
-- cambio de contraseña guardan la hora del corte, y la API rechaza toda sesión
-- emitida antes (api/_lib.js → requireAuth / sesionVigente).
-- Sin la migración el sitio sigue funcionando igual, solo sin esa opción.
-- =============================================================

ALTER TABLE public.app_users
  ADD COLUMN IF NOT EXISTS sesiones_desde TIMESTAMPTZ;
