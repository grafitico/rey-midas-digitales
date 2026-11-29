-- =============================================================
-- Migración: regalar una Tarjeta del Rey a otro cliente (por su código RM)
-- Correr en: Supabase Dashboard → SQL Editor → New query → Run
-- (después de add_tarjeta_rey.sql)
-- =============================================================
-- Un cliente compra una tarjeta NUEVA para otro cliente: elige el RM del amigo,
-- el monto y un mensaje, y paga por SINPE. El pedido queda "pendiente" hasta
-- que el dueño confirma el pago en Admin → 👑 Tarjeta; ahí se acredita al amigo
-- (con el premio de la tabla) y le llega el aviso 🔔. Nadie pasa su propio
-- saldo a otro: cada regalo es plata nueva.
-- Solo la API (clave de servicio) lee y escribe esta tabla.
-- =============================================================

CREATE TABLE IF NOT EXISTS public.tarjeta_envios (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  de_user_id    UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  para_user_id  UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  monto         INTEGER NOT NULL CHECK (monto > 0),
  bono          INTEGER NOT NULL DEFAULT 0 CHECK (bono >= 0),
  mensaje       TEXT,
  estado        TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'acreditado', 'cancelado')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resuelto_at   TIMESTAMPTZ,
  CHECK (de_user_id <> para_user_id)
);

CREATE INDEX IF NOT EXISTS tarjeta_envios_estado ON public.tarjeta_envios (estado, created_at DESC);
CREATE INDEX IF NOT EXISTS tarjeta_envios_de ON public.tarjeta_envios (de_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tarjeta_envios_para ON public.tarjeta_envios (para_user_id, created_at DESC);

ALTER TABLE public.tarjeta_envios ENABLE ROW LEVEL SECURITY;
