-- =============================================================
-- Migración: buzón de avisos (campanita 🔔 de la tienda)
-- Correr en: Supabase Dashboard → SQL Editor → New query → Run
-- =============================================================
-- El dueño escribe avisos en Admin → 🔔 Avisos (ranking, entrega inmediata,
-- ofertas…), para todos los clientes o para uno solo (user_id). Los clientes
-- con sesión los ven en la campanita del menú y en /avisos.
-- "Leídos": app_users.avisos_leidos_hasta guarda hasta cuándo abrió el buzón;
-- lo más nuevo que eso cuenta como no leído.
-- Solo la API (clave de servicio) lee y escribe esta tabla.
-- =============================================================

CREATE TABLE IF NOT EXISTS public.avisos (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo      TEXT NOT NULL,
  cuerpo      TEXT,
  enlace      TEXT,
  boton       TEXT,
  icono       TEXT,
  user_id     UUID REFERENCES public.app_users(id) ON DELETE CASCADE,
  activo      BOOLEAN NOT NULL DEFAULT TRUE,
  expira      TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS avisos_recientes ON public.avisos (created_at DESC);
CREATE INDEX IF NOT EXISTS avisos_usuario ON public.avisos (user_id, created_at DESC);

ALTER TABLE public.app_users
  ADD COLUMN IF NOT EXISTS avisos_leidos_hasta TIMESTAMPTZ;

ALTER TABLE public.avisos ENABLE ROW LEVEL SECURITY;
