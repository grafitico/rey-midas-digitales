-- =============================================================
-- Migración: ajustes de la tienda (interruptor de la entrega automática)
-- Correr en: Supabase Dashboard → SQL Editor → New query → Run
-- =============================================================
-- clave "entrega_auto": true/false. Con true, lo que se paga 100 % con la
-- Tarjeta del Rey y tiene cupo listo (⚡) se entrega solo: la venta se carga
-- sola y el cliente la ve en Mis compras. Se cambia en Admin → 👑 Tarjeta.
-- Sin esta tabla, la entrega automática queda apagada.
-- Solo la API (clave de servicio) lee y escribe esta tabla.
-- =============================================================

CREATE TABLE IF NOT EXISTS public.tienda_ajustes (
  clave       TEXT PRIMARY KEY,
  valor       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.tienda_ajustes (clave, valor) VALUES ('entrega_auto', 'false')
ON CONFLICT (clave) DO NOTHING;

ALTER TABLE public.tienda_ajustes ENABLE ROW LEVEL SECURITY;
