-- =============================================================
-- Migración: Tarjeta del Rey (saldo prepago y tarjetas de regalo)
-- Correr en: Supabase Dashboard → SQL Editor → New query → Run
-- =============================================================
-- El cliente compra saldo (SINPE) en tarjetas de ₡7 500 a ₡50 000, con premio
-- por recarga (api/tarjeta.js → TABLA_TARJETA). Paga con el saldo desde el
-- carrito; el pedido queda pendiente hasta que el dueño lo entrega o lo
-- cancela (y el saldo vuelve). Las tarjetas de regalo son códigos RMD-XXXX-XXXX
-- que se canjean en la cuenta. El saldo solo sirve para comprar en la tienda:
-- no se retira ni se pasa a otro cliente.
--
-- El saldo es la suma de los movimientos. Todo movimiento pasa por
-- tarjeta_mover(), que bloquea al cliente mientras revisa y anota: así dos
-- pagos a la vez no pueden gastar el mismo saldo.
-- Solo la API (clave de servicio) lee y escribe estas tablas.
-- =============================================================

CREATE TABLE IF NOT EXISTS public.tarjeta_regalos (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo        TEXT NOT NULL UNIQUE,
  monto         INTEGER NOT NULL CHECK (monto > 0),
  bono          INTEGER NOT NULL DEFAULT 0 CHECK (bono >= 0),
  estado        TEXT NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'canjeado', 'anulado')),
  para          TEXT,
  mensaje       TEXT,
  canjeado_por  UUID REFERENCES public.app_users(id) ON DELETE SET NULL,
  canjeado_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tarjeta_pedidos (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  items         JSONB NOT NULL,
  total         INTEGER NOT NULL CHECK (total > 0),
  pagado_saldo  INTEGER NOT NULL CHECK (pagado_saldo > 0),
  resto         INTEGER NOT NULL DEFAULT 0 CHECK (resto >= 0),
  estado        TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'entregado', 'cancelado')),
  nota          TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resuelto_at   TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.tarjeta_movimientos (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  tipo        TEXT NOT NULL CHECK (tipo IN ('recarga', 'bono', 'compra', 'reembolso', 'regalo', 'ajuste')),
  monto       INTEGER NOT NULL,
  saldo       INTEGER NOT NULL,
  nota        TEXT,
  pedido_id   UUID REFERENCES public.tarjeta_pedidos(id) ON DELETE SET NULL,
  regalo_id   UUID REFERENCES public.tarjeta_regalos(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS tarjeta_mov_usuario ON public.tarjeta_movimientos (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tarjeta_pedidos_estado ON public.tarjeta_pedidos (estado, created_at DESC);
CREATE INDEX IF NOT EXISTS tarjeta_pedidos_usuario ON public.tarjeta_pedidos (user_id, created_at DESC);

-- Anota un movimiento y devuelve el saldo nuevo. Falla con SALDO_INSUFICIENTE
-- si el saldo quedaría negativo.
CREATE OR REPLACE FUNCTION public.tarjeta_mover(
  p_user UUID, p_monto INTEGER, p_tipo TEXT,
  p_nota TEXT DEFAULT NULL, p_pedido UUID DEFAULT NULL, p_regalo UUID DEFAULT NULL
) RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_saldo INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tarjeta:' || p_user::text));
  SELECT COALESCE(SUM(monto), 0) INTO v_saldo FROM public.tarjeta_movimientos WHERE user_id = p_user;
  IF v_saldo + p_monto < 0 THEN
    RAISE EXCEPTION 'SALDO_INSUFICIENTE';
  END IF;
  INSERT INTO public.tarjeta_movimientos (user_id, tipo, monto, saldo, nota, pedido_id, regalo_id)
  VALUES (p_user, p_tipo, p_monto, v_saldo + p_monto, p_nota, p_pedido, p_regalo);
  RETURN v_saldo + p_monto;
END;
$$;

REVOKE ALL ON FUNCTION public.tarjeta_mover(UUID, INTEGER, TEXT, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tarjeta_mover(UUID, INTEGER, TEXT, TEXT, UUID, UUID) TO service_role;

ALTER TABLE public.tarjeta_regalos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarjeta_pedidos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarjeta_movimientos ENABLE ROW LEVEL SECURITY;
