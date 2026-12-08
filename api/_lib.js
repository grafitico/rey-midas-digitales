// Helpers compartidos por los endpoints de auth y datos.
// Usa Supabase solo como base de datos vía REST API + service_role key.
// Nada de Supabase Auth, nada de magic links, nada de SMTP.

import crypto from "crypto";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// AUTH_SECRET firma los tokens de sesión. Si no está seteado, lo derivamos
// determinísticamente del service_role key (que ya es secreto).
const AUTH_SECRET = process.env.AUTH_SECRET
  ? Buffer.from(process.env.AUTH_SECRET)
  : (SERVICE_KEY ? crypto.createHash("sha256").update(SERVICE_KEY).digest() : null);

export function checkConfig() {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    const err = new Error("Servidor mal configurado: faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en Vercel.");
    err.status = 500;
    throw err;
  }
}

// ===== Cifrado en reposo de credenciales de cuentas de juego =====
// account_password y verifier_codes (api/purchases.js) son las credenciales
// reales de las cuentas de PSN/Xbox que se venden: si Supabase se filtra, no
// deben quedar legibles en texto plano. Se cifran con AES-256-GCM usando
// ACCOUNT_SECRET (cualquier string largo y random, se hashea a 32 bytes).
// Si ACCOUNT_SECRET no está configurado, se guarda/lee tal cual (texto
// plano) para no romper nada — mismo patrón tolerante que el resto del
// proyecto. decryptSecret() además reconoce texto plano heredado (filas
// guardadas antes de configurar ACCOUNT_SECRET) y lo devuelve sin tocar.
// Para migrar filas viejas a cifrado: scripts/encrypt-existing-accounts.mjs.
const ACCOUNT_KEY = process.env.ACCOUNT_SECRET
  ? crypto.createHash("sha256").update(process.env.ACCOUNT_SECRET).digest()
  : null;
const ENC_PREFIX = "enc:v1:";

export function encryptSecret(plain) {
  if (!ACCOUNT_KEY || plain == null || plain === "") return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", ACCOUNT_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

export function decryptSecret(value) {
  if (typeof value !== "string" || !value.startsWith(ENC_PREFIX)) return value; // vacío o texto plano heredado
  if (!ACCOUNT_KEY) return value; // sin clave no se puede descifrar: se devuelve el valor cifrado tal cual
  try {
    const buf = Buffer.from(value.slice(ENC_PREFIX.length), "base64");
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", ACCOUNT_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return value; // clave rotada/corrupto: no reventar la respuesta, devolver tal cual
  }
}

export async function sb(path, options = {}) {
  checkConfig();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `Supabase error ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// Supabase devuelve como máximo 1000 filas por consulta (aunque se pida
// limit=20000). Para listas completas (ventas, cuentas) se lee por páginas,
// con "id" como desempate para que el orden sea estable entre páginas.
export async function sbAll(path, page = 1000) {
  let base = path.replace(/([?&])limit=\d+(&|$)/, "$1").replace(/[?&]$/, "");
  if (/[?&]order=/.test(base)) base = base.replace(/([?&]order=[^&]*)/, "$1,id.asc");
  else base += `${base.includes("?") ? "&" : "?"}order=id.asc`;
  const out = [];
  for (let off = 0; off < 200000; off += page) {
    const rows = await sb(`${base}&limit=${page}&offset=${off}`);
    if (!Array.isArray(rows)) return rows;
    out.push(...rows);
    if (rows.length < page) break;
  }
  return out;
}

// Devuelve el count total de una query sin transferir filas.
// Usa el header Content-Range que Supabase retorna con Prefer: count=exact.
export async function sbCount(path) {
  checkConfig();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Prefer": "count=exact",
      "Range": "0-0",
    },
  });
  const range = res.headers.get("content-range") || "";
  const match = range.match(/\/(\d+)$/);
  return match ? parseInt(match[1], 10) : 0;
}

// ===== Password hashing (scrypt) =====
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith("scrypt$")) return false;
  const [, saltB64, hashB64] = stored.split("$");
  try {
    const salt = Buffer.from(saltB64, "base64");
    const expected = Buffer.from(hashB64, "base64");
    const actual = crypto.scryptSync(password, salt, 64);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

// ===== Tokens HMAC =====
function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function b64urlDecode(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Buffer.from(s, "base64");
}

// Genérico: firma cualquier payload con expiración opcional. Lo usan tanto
// las cookies de sesión (makeSessionToken) como el "state" anti-CSRF del
// login con Google (api/auth-google.js) — no hace falta guardar el state
// en ningún lado, alcanza con que la firma y el exp den bien al volver.
export function signPayload(payload) {
  if (!AUTH_SECRET) throw new Error("AUTH_SECRET no configurado");
  const head = b64url(JSON.stringify(payload));
  const sig = b64url(crypto.createHmac("sha256", AUTH_SECRET).update(head).digest());
  return `${head}.${sig}`;
}

export function makeSessionToken(userId) {
  const now = Date.now();
  return signPayload({
    sub: userId,
    exp: Math.floor(now / 1000) + 60 * 60 * 24 * 30, // 30 días
    iat: Math.floor(now / 1000),
    iatms: now, // para comparar con sesiones_desde (ver sesionVigente)
  });
}

export function verifyToken(token) {
  if (!token || !AUTH_SECRET) return null;
  const [head, sig] = token.split(".");
  if (!head || !sig) return null;
  const expected = b64url(crypto.createHmac("sha256", AUTH_SECRET).update(head).digest());
  // Comparación en tiempo constante: no deja adivinar la firma midiendo tiempos.
  const a = Buffer.from(String(sig)), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(b64urlDecode(head).toString("utf8"));
    if (payload.exp && Math.floor(Date.now() / 1000) > payload.exp) return null;
    return payload;
  } catch { return null; }
}

// ===== Sesión vía cookie httpOnly =====
// El token de sesión viaja en una cookie HttpOnly: el JavaScript del navegador
// NO puede leerla, así que un XSS no puede robar la sesión con localStorage.
// SameSite=Lax evita además que valga para CSRF desde otro sitio.
const SESSION_COOKIE = "rmd_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 días (igual que la expiración del token)

export function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Lee el token de la cookie de sesión y, como respaldo, del header
// Authorization (compatibilidad con clientes que aún manden Bearer).
export function getSessionToken(req) {
  const fromCookie = parseCookies(req)[SESSION_COOKIE];
  if (fromCookie) return fromCookie;
  const auth = req.headers.authorization || "";
  return auth.replace(/^Bearer\s+/i, "");
}

export function setSessionCookie(res, token) {
  res.setHeader("Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE}`);
}

export function clearSessionCookie(res) {
  res.setHeader("Set-Cookie",
    `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
}

// Cuántas opciones de columnas de requireAuth saltar porque faltan migraciones.
// Se vuelve a probar cada 10 min, por si la migración se corrió mientras tanto.
let columnasAuth = 0, columnasAuthT = 0;

export async function requireAuth(req) {
  const token = getSessionToken(req);
  const payload = verifyToken(token);
  // Los accesos del asistente (scope) NO son sesiones de usuario: solo sirven
  // donde se pide requireStaff. Así no abren el panel ni cuentas de clientes.
  if (!payload || payload.scope) {
    const err = new Error("Sesión inválida o expirada");
    err.status = 401;
    throw err;
  }
  // phone/console (migración add_client_fields.sql) viajan para saber si el
  // cliente completó sus datos; sesiones_desde (add_sesiones_desde.sql) corta
  // las sesiones viejas. Si alguna columna no existe, se sigue sin ella.
  const base = "id,email,full_name,is_admin,customer_number";
  let users;
  if (columnasAuth && Date.now() - columnasAuthT > 10 * 60 * 1000) columnasAuth = 0;
  const opciones = [`${base},phone,console,sesiones_desde`, `${base},phone,console`, base].slice(columnasAuth);
  for (const [i, cols] of opciones.entries()) {
    try {
      users = await sb(`app_users?id=eq.${payload.sub}&select=${cols}`);
      break;
    } catch (err) {
      if (cols === base || !/phone|console|sesiones_desde|does not exist|42703|PGRST204/i.test(`${err.message || ""} ${err?.data?.code || ""}`)) throw err;
      // Columna que no existe: se recuerda (hasta que el proceso se reinicie)
      // para no repetir la consulta fallida en cada pedido.
      columnasAuth = Math.min(columnasAuth + i + 1, 2);
      columnasAuthT = Date.now();
    }
  }
  const user = users[0];
  if (!user) {
    const err = new Error("Usuario no encontrado");
    err.status = 401;
    throw err;
  }
  // "Cerrar sesión en todos los dispositivos" (o cambio de contraseña): toda
  // sesión emitida antes de sesiones_desde deja de valer.
  if (!sesionVigente(payload, user)) {
    const err = new Error("Sesión inválida o expirada");
    err.status = 401;
    throw err;
  }
  delete user.sesiones_desde;
  return user;
}

export function sesionVigente(payload, user) {
  if (!user?.sesiones_desde) return true;
  const desde = Date.parse(user.sesiones_desde);
  // iatms (milisegundos) lo traen las sesiones nuevas; las viejas solo iat (s).
  const emitida = payload?.iatms || (payload?.iat || 0) * 1000;
  return !(desde > 0) || emitida >= desde;
}

// Corta todas las sesiones del usuario emitidas hasta ahora. Devuelve false si
// falta la migración add_sesiones_desde.sql (la columna no existe).
export async function cortarSesiones(userId) {
  try {
    await sb(`app_users?id=eq.${userId}`, { method: "PATCH", body: JSON.stringify({ sesiones_desde: new Date().toISOString() }) });
    columnasAuth = 0; // la columna existe (migración recién corrida): volver a leerla
    return true;
  } catch (err) {
    if (/sesiones_desde|does not exist|42703|PGRST204/i.test(`${err.message || ""} ${err?.data?.code || ""}`)) return false;
    throw err;
  }
}

export async function requireAdmin(req) {
  const user = await requireAuth(req);
  if (!user.is_admin) {
    const err = new Error("Solo administradores pueden hacer esto");
    err.status = 403;
    throw err;
  }
  return user;
}

// ===== Acceso del asistente (permisos limitados) =====
// Un admin lo crea en el panel (pestaña Asistente): es un token firmado con
// scope "asistente" y el id de una fila de asistente_accesos
// (migrations/add_asistente.sql). Revocar = marcar revoked_at en esa fila, y el
// token deja de servir al instante. Solo lo aceptan las acciones que llaman a
// requireStaff (ver api/purchases.js).
export const ASSISTANT_SCOPE = "asistente";
const ASSISTANT_DAYS = 30; // 90 hasta el 08/12/2026

export function makeAssistantToken(accessId) {
  const now = Math.floor(Date.now() / 1000);
  return signPayload({ scope: ASSISTANT_SCOPE, tid: accessId, iat: now, exp: now + ASSISTANT_DAYS * 24 * 3600 });
}
export function assistantExpiry() {
  return new Date(Date.now() + ASSISTANT_DAYS * 24 * 3600 * 1000).toISOString();
}

export async function requireAssistant(req) {
  const payload = verifyToken(getSessionToken(req));
  const deny = (msg = "Acceso del asistente inválido, vencido o revocado") => { const e = new Error(msg); e.status = 401; return e; };
  if (!payload || payload.scope !== ASSISTANT_SCOPE || !/^[0-9a-f-]{36}$/i.test(String(payload.tid || ""))) throw deny();
  let rows;
  try {
    rows = await sb(`asistente_accesos?id=eq.${payload.tid}&revoked_at=is.null&select=id`);
  } catch { throw deny(); }
  if (!rows.length) throw deny();
  return { assistant: true, tid: payload.tid };
}

// Admin o asistente. Devuelve { admin: true, user } o { assistant: true, tid }.
export async function requireStaff(req) {
  const payload = verifyToken(getSessionToken(req));
  if (payload?.scope) return await requireAssistant(req);
  const user = await requireAdmin(req);
  return { admin: true, user };
}

export function handleError(res, err) {
  const status = err.status || 500;
  res.status(status).json({ error: err.message });
}

export async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", c => { data += c; });
    req.on("end", () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

// ---- Límites de uso (en memoria del proceso) ----
// IP real del cliente. Detrás de Cloudflare viene en cf-connecting-ip, pero
// ese encabezado lo puede inventar cualquiera que le pegue directo al hosting
// (sin pasar por Cloudflare). Apache anota quién se conectó de verdad en
// X-RM-Peer (deploy/.htaccess; pisa lo que mande el cliente): solo si esa
// conexión es de Cloudflare se cree cf-connecting-ip; si no, vale la del que
// se conectó. Sin X-RM-Peer (local, pruebas) queda como antes. (08/12/2026)
const CF_V4 = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18",
  "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17",
  "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
const CF_V6 = ["2400:cb00", "2606:4700", "2803:f800", "2405:b500", "2405:8100", "2c0f:f248"]; // /32
const ip4num = ip => ip.split(".").reduce((n, x) => n * 256 + Number(x), 0);
export function esDeCloudflare(ip) {
  ip = String(ip || "").trim().toLowerCase().replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    const n = ip4num(ip);
    return CF_V4.some(c => { const [b, bits] = c.split("/"); const size = 2 ** (32 - Number(bits)); return Math.floor(n / size) === Math.floor(ip4num(b) / size); });
  }
  if (!ip.includes(":")) return false;
  const g = ip.split(":");
  const pre = `${(g[0] || "").padStart(4, "0")}:${(g[1] || "").padStart(4, "0")}`;
  if (CF_V6.some(p => pre === p.split(":").map(x => x.padStart(4, "0")).join(":"))) return true;
  return /^2a06:98c[0-7]$/.test(pre.slice(0, 9)); // 2a06:98c0::/29
}
export function clientIp(req) {
  const h = req.headers || {};
  const cf = String(h["cf-connecting-ip"] || "").trim();
  const peer = String(h["x-rm-peer"] || "").trim();
  if (peer && /^[0-9a-f.:]+$/i.test(peer)) return esDeCloudflare(peer) && cf ? cf : peer.replace(/^::ffff:/i, "");
  return String(cf || String(h["x-forwarded-for"] || "").split(",")[0] || req.socket?.remoteAddress || "?").trim();
}

// Límite por IP (por minuto y por hora) y global por hora. check(ip) devuelve
// null si puede pasar o { retryAfter (s), global }. No usa la base de datos: si
// el hosting corre varios procesos, cada uno cuenta aparte (suficiente para
// frenar abusos).
export function createRateLimiter({ perMinute = Infinity, perHour = Infinity, globalPerHour = Infinity } = {}) {
  const HOUR = 3600000, MINUTE = 60000;
  const hits = new Map();
  let global = [];
  return function check(ip, now = Date.now()) {
    global = global.filter(t => now - t < HOUR);
    const mine = (hits.get(ip) || []).filter(t => now - t < HOUR);
    const lastMinute = mine.filter(t => now - t < MINUTE);
    if (global.length >= globalPerHour) return { retryAfter: Math.ceil((global[0] + HOUR - now) / 1000), global: true };
    if (lastMinute.length >= perMinute) return { retryAfter: Math.ceil((lastMinute[0] + MINUTE - now) / 1000), global: false };
    if (mine.length >= perHour) return { retryAfter: Math.ceil((mine[0] + HOUR - now) / 1000), global: false };
    mine.push(now);
    hits.set(ip, mine);
    global.push(now);
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] >= HOUR) hits.delete(k);
    }
    return null;
  };
}

// ── Datos obligatorios del cliente ──────────────────────────────────────────
// Nombre, dos apellidos, celular de Costa Rica y consola. Los usan el registro
// y "completar datos" (cuentas de Google o viejas que no los tienen).
export const CONSOLES = ["PS5", "PS4", "XBOX", "NINTENDO"];

const cleanName = s => String(s || "").replace(/\s+/g, " ").trim().slice(0, 60);

// Devuelve { full_name, phone, console } o lanza un error 400 con el motivo.
export function validateClientData(body) {
  const fail = msg => { const e = new Error(msg); e.status = 400; throw e; };
  const nombre = cleanName(body.first_name);
  const ap1 = cleanName(body.last_name1);
  const ap2 = cleanName(body.last_name2);
  const letters = /^[\p{L}][\p{L}' .-]*$/u;
  if (!nombre || !letters.test(nombre)) fail("Ingresá tu nombre");
  if (!ap1 || !letters.test(ap1)) fail("Ingresá tu primer apellido");
  if (!ap2 || !letters.test(ap2)) fail("Ingresá tu segundo apellido");
  let digits = String(body.phone || "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("506")) digits = digits.slice(3);
  if (!/^[2-8]\d{7}$/.test(digits)) fail("Ingresá un número de celular válido de 8 dígitos (ej. 8888-8888)");
  const consoleVal = String(body.console || "").toUpperCase().trim();
  if (!CONSOLES.includes(consoleVal)) fail("Elegí tu consola");
  return {
    full_name: `${nombre} ${ap1} ${ap2}`,
    phone: `${digits.slice(0, 4)}-${digits.slice(4)}`,
    console: consoleVal,
  };
}

// ¿Le faltan datos obligatorios a este usuario? (los admins no se frenan)
export function missingClientData(user) {
  if (!user || user.is_admin) return false;
  const words = String(user.full_name || "").trim().split(/\s+/).filter(Boolean);
  return words.length < 3 || !user.phone || !user.console;
}
