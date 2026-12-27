-- =============================================================
-- Migración: panel de revendedores (reymidascr.com/revendedores/)
-- Correr en: Supabase Dashboard → SQL Editor → New query → Run
-- =============================================================
-- Negocio APARTE de la tienda: no se relaciona con app_users, purchases ni
-- cuentas (sin Cofre, ranking ni inventario). Los revendedores se registran,
-- el dueño los aprueba y carga cada venta; la garantía son 30 días desde
-- "inicio". Solo la API (clave de servicio) lee y escribe estas tablas.
-- Se puede correr más de una vez.
-- =============================================================

CREATE TABLE IF NOT EXISTS public.revendedores (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre          TEXT NOT NULL,
  email           TEXT NOT NULL UNIQUE,
  password_hash   TEXT NOT NULL,
  whatsapp        TEXT NOT NULL,
  pais            TEXT NOT NULL,
  negocio         TEXT,
  plataforma      TEXT,
  estado          TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aprobado', 'rechazado', 'suspendido')),
  descuento       NUMERIC(5,2) NOT NULL DEFAULT 60 CHECK (descuento >= 0 AND descuento < 100),
  nota            TEXT,
  sesiones_desde  TIMESTAMPTZ,
  aprobado_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.reventas (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  revendedor_id   UUID NOT NULL REFERENCES public.revendedores(id) ON DELETE RESTRICT,
  juego           TEXT NOT NULL,
  plataforma      TEXT NOT NULL,
  correo          TEXT NOT NULL,
  pais            TEXT NOT NULL,
  precio_ps       NUMERIC(10,2) NOT NULL CHECK (precio_ps > 0),
  descuento       NUMERIC(5,2) NOT NULL CHECK (descuento >= 0 AND descuento < 100),
  total           NUMERIC(10,2) NOT NULL CHECK (total >= 0),
  metodo_pago     TEXT,
  pagado          BOOLEAN NOT NULL DEFAULT TRUE,
  inicio          DATE NOT NULL,
  garantia_dias   INTEGER NOT NULL DEFAULT 30 CHECK (garantia_dias BETWEEN 1 AND 365),
  nota            TEXT,
  anulada_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS reventas_revendedor ON public.reventas (revendedor_id, inicio DESC);

ALTER TABLE public.revendedores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reventas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revendedores, public.reventas FROM anon, authenticated;
