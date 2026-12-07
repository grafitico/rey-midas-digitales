-- Verificación en dos pasos de los administradores (07/12/2026, api/_2fa.js).
-- totp_secret = secreto de la app de autenticación (cifrado con ACCOUNT_SECRET).
-- Vacío = sin verificación en dos pasos (el login sigue como antes).
--
-- Si el admin pierde el celular y no puede entrar, se apaga desde acá:
--   UPDATE public.app_users SET totp_secret = NULL WHERE email = 'correo-del-admin';
ALTER TABLE public.app_users ADD COLUMN IF NOT EXISTS totp_secret text;
