-- Un mismo correo puede ser una cuenta de PlayStation y otra de Xbox (o
-- Nintendo): la cuenta se identifica por correo + plataforma (30/11/2026).
-- Antes el índice único era solo por correo y no dejaba registrar la segunda.
DROP INDEX IF EXISTS public.cuentas_correo_key;
CREATE UNIQUE INDEX IF NOT EXISTS cuentas_correo_plataforma_key
  ON public.cuentas (lower(trim(correo)), plataforma);
