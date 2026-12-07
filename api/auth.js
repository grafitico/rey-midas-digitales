// Endpoint de autenticación. Maneja login, info de sesión,
// cambio de contraseña y bootstrap del primer admin.
//
// POST /api/auth con { action: "login" | "me" | "change-password" | "bootstrap" | "logout" | "logout-all", ... }
//
// El login con Google (googleFlow, más abajo) vive en este mismo archivo —
// no en api/auth-google.js aparte — porque el plan Hobby de Vercel tope a
// 12 Serverless Functions por deploy y ya estábamos justo en el límite.
// vercel.json tiene un rewrite de /api/auth-google -> /api/auth para que la
// URL de redirect que se registra en Google Cloud Console no cambie.

import { nuevoSecreto, verificarTotp, uriTotp, totpMissing } from "./_2fa.js";
import crypto from "crypto";
import {
  sb, hashPassword, verifyPassword, makeSessionToken,
  requireAuth, requireAdmin, handleError, readJson, checkConfig,
  setSessionCookie, clearSessionCookie, signPayload, verifyToken, encryptSecret, decryptSecret,
  validateClientData, missingClientData, parseCookies, clientIp, createRateLimiter, cortarSesiones,
} from "./_lib.js";
import { registrarInvitado } from "./_ranking.js";

export default async function handler(req, res) {
  if (req.method === "GET") return await googleFlow(req, res);
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  try {
    checkConfig();
    const body = await readJson(req);
    const action = body.action;
    if (action === "login") return await login(req, res, body);
    if (action === "register") return await register(req, res, body);
    if (action === "me") return await me(req, res);
    if (action === "complete-profile") return await completeProfile(req, res, body);
    if (action === "change-password") return await changePassword(req, res, body);
    if (action === "bootstrap") return await bootstrap(req, res, body);
    if (action === "logout") return logout(req, res);
    if (action === "logout-all") return await logoutAll(req, res);
    if (action === "has-users") return await hasUsers(req, res);
    if (action === "login-2fa") return await login2fa(req, res, body);
    if (action === "2fa-estado") return await dosPasosEstado(req, res);
    if (action === "2fa-iniciar") return await dosPasosIniciar(req, res);
    if (action === "2fa-activar") return await dosPasosActivar(req, res, body);
    if (action === "2fa-desactivar") return await dosPasosDesactivar(req, res, body);
    return res.status(400).json({ error: "Acción desconocida" });
  } catch (err) {
    handleError(res, err);
  }
}

// Bloqueo por fuerza bruta: tras MAX_ATTEMPTS fallos seguidos, la cuenta queda
// bloqueada LOCK_MINUTES. Requiere la migración add_login_rate_limit.sql
// (columnas failed_attempts/locked_until en app_users); si todavía no corrió,
// las columnas no existen y el login sigue funcionando SIN límite de intentos
// (mismo patrón tolerante que sbWithAmount/selectClients en el resto del API).
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

// PATCH best-effort: si failed_attempts/locked_until todavía no existen en la
// tabla (migración sin correr), no rompe el login — solo no hay rate limit.
async function patchAttemptsBestEffort(userId, patch) {
  try {
    await sb(`app_users?id=eq.${userId}`, { method: "PATCH", body: JSON.stringify(patch) });
  } catch (err) {
    if (!/failed_attempts|locked_until|does not exist/i.test(err.message || "")) throw err;
  }
}

async function login(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!email || !password) {
    return res.status(400).json({ error: "Email y contraseña son requeridos" });
  }
  const users = await sb(`app_users?email=eq.${encodeURIComponent(email)}&select=*`);
  const user = users[0];

  if (user?.locked_until && new Date(user.locked_until) > new Date()) {
    return res.status(429).json({ error: "Demasiados intentos fallidos. Probá de nuevo en unos minutos." });
  }

  if (!user || !verifyPassword(password, user.password_hash)) {
    if (user) {
      const attempts = (user.failed_attempts || 0) + 1;
      const patch = { failed_attempts: attempts };
      if (attempts >= MAX_ATTEMPTS) {
        patch.locked_until = new Date(Date.now() + LOCK_MINUTES * 60 * 1000).toISOString();
      }
      await patchAttemptsBestEffort(user.id, patch);
    }
    return res.status(401).json({ error: "Email o contraseña incorrectos" });
  }

  // Admin con verificación en dos pasos: la contraseña sola no abre sesión.
  // Se devuelve un pase de 5 minutos que solo sirve para login-2fa.
  if (user.is_admin && user.totp_secret) {
    return res.status(200).json({ needs_2fa: true, ticket: ticketDosPasos(user.id) });
  }

  if (user.failed_attempts || user.locked_until) {
    await patchAttemptsBestEffort(user.id, { failed_attempts: 0, locked_until: null });
  }
  enviarSesion(res, user);
}

function enviarSesion(res, user) {
  const token = makeSessionToken(user.id);
  setSessionCookie(res, token); // sesión en cookie HttpOnly, no en localStorage
  res.status(200).json({
    user: {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      is_admin: user.is_admin,
      customer_number: user.customer_number,
      phone: user.phone || null,
      console: user.console || null,
      needs_profile: missingClientData(user),
    },
  });
}

// Alta de cuenta de cliente por el propio usuario (sin admin de por medio).
// Mismo patrón tolerante que api/clients.js create(): phone/console solo
// viajan al insert si vienen con valor, para no romper si la migración
// add_client_fields.sql todavía no corrió. El número de cliente lo asigna
// solo la secuencia de la tabla (app_users_customer_number_seq).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Altas por IP: frena cuentas falsas en serie (spam y puntos del ranking) sin
// molestar a una familia que se registra junta.
const limiteRegistros = createRateLimiter({ perMinute: 3, perHour: 10, globalPerHour: 300 });

async function register(req, res, body) {
  const lim = limiteRegistros(clientIp(req));
  if (lim) {
    res.setHeader("Retry-After", String(lim.retryAfter));
    return res.status(429).json({ error: "Demasiados registros seguidos desde esta conexión. Probá de nuevo en un rato." });
  }
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!email || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Ingresá un email válido" });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: "La contraseña debe tener al menos 6 caracteres" });
  }
  // Nombre, dos apellidos, celular y consola son obligatorios.
  const data = validateClientData(body);
  const existing = await sb(`app_users?email=eq.${encodeURIComponent(email)}&select=id`);
  if (existing.length) {
    return res.status(400).json({ error: "Ya existe una cuenta con ese email. Iniciá sesión." });
  }
  const insert = {
    email,
    password_hash: hashPassword(password),
    is_admin: false,
    ...data,
  };
  const inserted = await sb(`app_users`, {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(insert),
  });
  const user = inserted[0];
  // Ranking: código de invitación escrito en el formulario, o el del enlace con
  // el que llegó (cookie rmd_ref que pone la tienda al abrir un ?r=).
  await registrarInvitado(user, body.codigo_invitacion || parseCookies(req).rmd_ref, clientIp(req));
  const token = makeSessionToken(user.id);
  setSessionCookie(res, token); // sesión en cookie HttpOnly, no en localStorage
  res.status(200).json({
    user: {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      is_admin: false,
      customer_number: user.customer_number,
      phone: user.phone,
      console: user.console,
      needs_profile: false,
    },
  });
}

// Completar los datos obligatorios (cuentas creadas con Google o antes de que
// fueran obligatorios). Solo el propio usuario, con sesión iniciada.
async function completeProfile(req, res, body) {
  const user = await requireAuth(req);
  const data = validateClientData(body);
  await sb(`app_users?id=eq.${user.id}`, { method: "PATCH", body: JSON.stringify(data) });
  const updated = { ...user, ...data };
  res.status(200).json({ user: { ...updated, needs_profile: missingClientData(updated) } });
}

async function me(req, res) {
  const user = await requireAuth(req);
  res.status(200).json({ user: { ...user, needs_profile: missingClientData(user) } });
}

function logout(req, res) {
  clearSessionCookie(res);
  res.status(200).json({ ok: true });
}

// Cierra la sesión en TODOS los dispositivos (también en este): toda cookie
// emitida hasta ahora deja de valer. Sirve si se perdió un celular o se
// sospecha que alguien entró con la cuenta.
async function logoutAll(req, res) {
  const user = await requireAuth(req);
  if (!(await cortarSesiones(user.id))) {
    return res.status(503).json({ error: "Falta activar esta función: corré migrations/add_sesiones_desde.sql en Supabase (SQL Editor → New query → Run)." });
  }
  clearSessionCookie(res);
  res.status(200).json({ ok: true });
}

async function changePassword(req, res, body) {
  const user = await requireAuth(req);
  const password = String(body.password || "");
  if (password.length < 6) {
    return res.status(400).json({ error: "La contraseña debe tener al menos 6 caracteres" });
  }
  await sb(`app_users?id=eq.${user.id}`, {
    method: "PATCH",
    body: JSON.stringify({ password_hash: hashPassword(password) }),
  });
  // Contraseña nueva: se cierran las demás sesiones y esta sigue con una cookie nueva.
  if (await cortarSesiones(user.id)) setSessionCookie(res, makeSessionToken(user.id));
  res.status(200).json({ ok: true });
}

// Devuelve si ya existe algún usuario registrado (sin forzar un 403 en el cliente).
// Reemplaza el hack de "bootstrap dummy" que ensuciaba la consola del navegador.
async function hasUsers(req, res) {
  const existing = await sb(`app_users?select=id&limit=1`);
  return res.status(200).json({ usersExist: existing.length > 0 });
}

// Solo funciona si NO hay usuarios todavía. Sirve para crear el primer admin.
async function bootstrap(req, res, body) {
  const existing = await sb(`app_users?select=id&limit=1`);
  if (existing.length > 0) {
    return res.status(403).json({ error: "Ya hay usuarios. El bootstrap está deshabilitado." });
  }
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const fullName = body.full_name ? String(body.full_name).trim() : null;
  if (!email || password.length < 6) {
    return res.status(400).json({ error: "Email y contraseña (6+ caracteres) son requeridos" });
  }
  const inserted = await sb(`app_users`, {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      email,
      password_hash: hashPassword(password),
      is_admin: true,
      full_name: fullName,
    }),
  });
  const user = inserted[0];
  const token = makeSessionToken(user.id);
  setSessionCookie(res, token); // sesión en cookie HttpOnly, no en localStorage
  res.status(200).json({
    user: { id: user.id, email: user.email, full_name: user.full_name, is_admin: true },
  });
}

// ===== Login / registro con "Continuar con Google" =====
// OAuth2 directo (Authorization Code, todo por GET + redirects) — nada de
// Supabase Auth ni del SDK JS de Google. Así no hace falta tocar la CSP:
// es navegación normal del navegador, no fetch cross-origin desde el cliente.
// Requiere GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en Vercel — setup en
// GOOGLE-LOGIN-SETUP.md.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_REDIRECT_URI = "https://reymidascr.com/api/auth-google";

function redirect(res, path) {
  res.writeHead(302, { Location: path });
  res.end();
}

async function googleFlow(req, res) {
  try {
    checkConfig();
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      return redirect(res, "/login?google_error=" + encodeURIComponent("El login con Google todavía no está configurado."));
    }
    const { code, state, error } = req.query;
    if (error) {
      return redirect(res, "/login?google_error=" + encodeURIComponent("Cancelaste el acceso con Google."));
    }
    if (!code) return startGoogleFlow(res);
    return await finishGoogleFlow(req, res, String(code), state);
  } catch (err) {
    console.error("[auth-google]", err);
    return redirect(res, "/login?google_error=" + encodeURIComponent("No pudimos conectar con Google. Probá de nuevo."));
  }
}

function startGoogleFlow(res) {
  // State firmado y con expiración corta: no hace falta guardarlo en ningún
  // lado, con verificar la firma al volver alcanza para el anti-CSRF.
  const state = signPayload({ n: crypto.randomBytes(8).toString("hex"), exp: Math.floor(Date.now() / 1000) + 600 });
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  redirect(res, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}

async function finishGoogleFlow(req, res, code, state) {
  if (!verifyToken(state)) {
    return redirect(res, "/login?google_error=" + encodeURIComponent("El enlace de Google venció, probá de nuevo."));
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      redirect_uri: GOOGLE_REDIRECT_URI,
      grant_type: "authorization_code",
    }),
  });
  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || tokenData.error || "Google no devolvió un token válido");
  }

  const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const profile = await profileRes.json();
  if (!profileRes.ok || !profile.email) {
    throw new Error("Google no devolvió el email de la cuenta");
  }
  if (profile.email_verified === false) {
    return redirect(res, "/login?google_error=" + encodeURIComponent("Esa cuenta de Google no tiene el email verificado."));
  }

  const email = String(profile.email).trim().toLowerCase();
  const existing = await sb(`app_users?email=eq.${encodeURIComponent(email)}&select=*`);
  let user = existing[0];
  // Admin con verificación en dos pasos: Google tampoco alcanza solo.
  if (user?.is_admin && user.totp_secret) {
    return redirect(res, `/login?dosfa=${encodeURIComponent(ticketDosPasos(user.id))}`);
  }
  let isNew = false;
  if (!user) {
    isNew = true;
    const inserted = await sb(`app_users`, {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        email,
        // Contraseña al azar: esta cuenta solo entra por Google, nadie la usa.
        password_hash: hashPassword(crypto.randomBytes(32).toString("hex")),
        is_admin: false,
        full_name: profile.name || null,
      }),
    });
    user = inserted[0];
    await registrarInvitado(user, parseCookies(req).rmd_ref, clientIp(req)); // ranking: llegó por un enlace ?r=
  }

  const token = makeSessionToken(user.id);
  setSessionCookie(res, token);
  const dest = user.is_admin ? "/admin" : "/mi-cuenta";
  redirect(res, `${dest}?google=${isNew ? "nuevo" : "ok"}`);
}

// ===== Verificación en dos pasos de los admin (api/_2fa.js, 07/12/2026) =====
// Pase entre la contraseña (o Google) y el código: firmado, 5 minutos, con
// scope "2fa" (requireAuth rechaza todo token con scope: no abre sesión).
const TICKET_2FA = "2fa";
function ticketDosPasos(userId) {
  const ahora = Math.floor(Date.now() / 1000);
  return signPayload({ scope: TICKET_2FA, sub: userId, exp: ahora + 300 });
}

async function login2fa(req, res, body) {
  const p = verifyToken(String(body.ticket || ""));
  if (!p || p.scope !== TICKET_2FA || !/^[0-9a-f-]{36}$/i.test(String(p.sub || ""))) {
    return res.status(401).json({ error: "El ingreso venció. Volvé a poner tu contraseña." });
  }
  const user = (await sb(`app_users?id=eq.${p.sub}&select=*`))[0];
  if (!user?.is_admin || !user.totp_secret) return res.status(401).json({ error: "El ingreso venció. Volvé a poner tu contraseña." });
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    return res.status(429).json({ error: "Demasiados intentos fallidos. Probá de nuevo en unos minutos." });
  }
  if (!verificarTotp(decryptSecret(user.totp_secret), body.codigo, user.id)) {
    const attempts = (user.failed_attempts || 0) + 1;
    const patch = { failed_attempts: attempts };
    if (attempts >= MAX_ATTEMPTS) patch.locked_until = new Date(Date.now() + LOCK_MINUTES * 60 * 1000).toISOString();
    await patchAttemptsBestEffort(user.id, patch);
    return res.status(401).json({ error: "Código incorrecto o vencido. Mirá el código nuevo en la app." });
  }
  if (user.failed_attempts || user.locked_until) await patchAttemptsBestEffort(user.id, { failed_attempts: 0, locked_until: null });
  enviarSesion(res, user);
}

async function secretoDe(userId) {
  try {
    const u = (await sb(`app_users?id=eq.${userId}&select=totp_secret`))[0];
    return { ok: true, secreto: u?.totp_secret ? decryptSecret(u.totp_secret) : "" };
  } catch (err) {
    if (totpMissing(err)) return { ok: false };
    throw err;
  }
}
const faltaMigracion2fa = res => res.status(409).json({ error: "Falta activar esta función: corré migrations/add_admin_2fa.sql en Supabase (SQL Editor → New query → Run)." });

async function dosPasosEstado(req, res) {
  const user = await requireAdmin(req);
  const s = await secretoDe(user.id);
  res.status(200).json({ activo: !!s.secreto, falta_migracion: !s.ok });
}

// Paso 1: un secreto nuevo para cargar en la app. No se guarda todavía: viaja
// en un pase firmado de 10 minutos hasta que el admin confirme un código.
async function dosPasosIniciar(req, res) {
  const user = await requireAdmin(req);
  const s = await secretoDe(user.id);
  if (!s.ok) return faltaMigracion2fa(res);
  if (s.secreto) return res.status(409).json({ error: "La verificación en dos pasos ya está activa." });
  const secreto = nuevoSecreto();
  const ahora = Math.floor(Date.now() / 1000);
  const pase = signPayload({ scope: "2fa-setup", sub: user.id, s: secreto, exp: ahora + 600 });
  res.status(200).json({ secreto, uri: uriTotp(secreto, user.email), pase });
}

// Paso 2: el código de la app confirma que quedó bien cargada; recién ahí se
// guarda (cifrado) y se cierran las demás sesiones del admin.
async function dosPasosActivar(req, res, body) {
  const user = await requireAdmin(req);
  const p = verifyToken(String(body.pase || ""));
  if (!p || p.scope !== "2fa-setup" || p.sub !== user.id || !p.s) return res.status(400).json({ error: "Pasaron más de 10 minutos. Empezá de nuevo." });
  if (!verificarTotp(p.s, body.codigo, user.id)) return res.status(400).json({ error: "Ese código no coincide. Revisá que la hora del celular esté bien y probá con el código nuevo." });
  try {
    await sb(`app_users?id=eq.${user.id}`, { method: "PATCH", body: JSON.stringify({ totp_secret: encryptSecret(p.s) }) });
  } catch (err) {
    if (totpMissing(err)) return faltaMigracion2fa(res);
    throw err;
  }
  if (await cortarSesiones(user.id)) setSessionCookie(res, makeSessionToken(user.id));
  res.status(200).json({ ok: true });
}

async function dosPasosDesactivar(req, res, body) {
  const user = await requireAdmin(req);
  const s = await secretoDe(user.id);
  if (!s.ok) return faltaMigracion2fa(res);
  if (!s.secreto) return res.status(200).json({ ok: true });
  if (!verificarTotp(s.secreto, body.codigo, user.id)) return res.status(400).json({ error: "Código incorrecto. Para apagarla hace falta un código de la app." });
  await sb(`app_users?id=eq.${user.id}`, { method: "PATCH", body: JSON.stringify({ totp_secret: null }) });
  res.status(200).json({ ok: true });
}
