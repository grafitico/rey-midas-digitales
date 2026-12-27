// Servidor Node para las funciones /api/* fuera de Vercel (Banahosting, cPanel
// "Setup Node.js App"). Vercel ejecutaba cada archivo de api/ como una función
// con req.query, req.body y res.status().json(); este servidor hace lo mismo
// para que el código de api/ corra sin cambios.
//
// Apache sirve la tienda (archivos estáticos) y le pasa a este proceso solo
// las rutas /api/*. El arranque lo hace server/start.cjs (Passenger, el que usa
// cPanel, necesita un archivo CommonJS como "startup file").

import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Ninguna llamada a un servicio externo (Supabase, Groq, Google, PlayStation…)
// puede esperar para siempre. Si una no trae su propio tiempo límite, se le
// pone uno. Sin esto, cuando un servicio dejaba de contestar, cada visita
// dejaba un proceso esperando; el hosting tiene un tope de procesos y al
// llenarse toda la API contestaba 503 (y la tienda no mostraba el perfil).
const FETCH_TIMEOUT_MS = 12000;
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) =>
  nativeFetch(input, init.signal ? init : { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });

// Tope para cada consulta a la API: si a los 30 s no terminó, se contesta 504
// y se libera la conexión (la tarea puede seguir de fondo, pero ya no ocupa
// un lugar del hosting).
const REQUEST_TIMEOUT_MS = 30000;
// api/chat.js y api/featured-prices.js leen featured-games.json desde process.cwd().
process.chdir(ROOT);
const API_DIR = path.join(ROOT, "api");

// Mismas reescrituras que vercel.json.
const ALIASES = { "auth-google": "auth" };
// Solo se exponen estos (nada de _lib.js ni otros helpers).
const ROUTES = new Set([
  "analytics", "auth", "bundles", "chat", "clients", "cover", "featured-prices",
  "avisos", "newsletter", "tarjeta", "og", "purchases", "rawg", "ranking", "revendedores", "scrape", "searcade", "telegram-webhook",
]);
const MAX_BODY = 1024 * 1024; // 1 MB
const STARTED = new Date().toISOString();

const handlers = new Map();
async function loadHandler(name) {
  if (!handlers.has(name)) {
    const mod = await import(pathToFileURL(path.join(API_DIR, `${name}.js`)).href);
    handlers.set(name, mod.default);
  }
  return handlers.get(name);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error("Body demasiado grande"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Igual que Vercel: JSON y formularios llegan ya parseados en req.body.
function parseBody(raw, contentType = "") {
  if (!raw) return undefined;
  if (contentType.includes("application/json")) { try { return JSON.parse(raw); } catch { return raw; } }
  if (contentType.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(raw));
  return raw;
}

function addVercelHelpers(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => {
    if (res.writableEnded || res.headersSent) { if (!res.writableEnded) res.end(); return res; } // ya respondió (p. ej. el tope de 30 s)
    if (!res.getHeader("Content-Type")) res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
    return res;
  };
  res.send = (body) => {
    if (res.writableEnded) return res;
    if (body !== null && typeof body === "object" && !Buffer.isBuffer(body)) return res.json(body);
    res.end(body);
    return res;
  };
  res.redirect = (a, b) => {
    const [code, url] = typeof a === "number" ? [a, b] : [307, a];
    res.statusCode = code;
    res.setHeader("Location", url);
    res.end();
    return res;
  };
}

// Registro en memoria de las últimas visitas de vista previa (robots de redes y
// cualquier ruta de la tienda que llegue acá), para ver qué reciben de verdad
// WhatsApp, Telegram y Facebook: /api/og-log. Sin IPs ni datos de clientes.
const PREVIEW_LOG = [];
const PREVIEW_UA = /facebookexternalhit|facebot|WhatsApp|Twitterbot|Slackbot|Discordbot|TelegramBot|LinkedInBot|Pinterest|redditbot|SkypeUriPreview|Viber|Iframely|Embedly|vkShare|meta-external/i;
function logPreview(req, res, url) {
  const t0 = Date.now();
  res.on("finish", () => {
    PREVIEW_LOG.push({
      t: new Date(t0).toISOString(),
      ms: Date.now() - t0,
      m: req.method,
      url: (req.url || "").slice(0, 200),
      ua: String(req.headers["user-agent"] || "").slice(0, 160),
      st: res.statusCode,
      len: res.getHeader("Content-Length") || null,
      pais: req.headers["cf-ipcountry"] || null,
      range: req.headers.range || null,
    });
    if (PREVIEW_LOG.length > 150) PREVIEW_LOG.splice(0, PREVIEW_LOG.length - 150);
  });
}

let inFlight = 0; // consultas en curso en esta copia de la app

export const server = http.createServer(async (req, res) => {
  addVercelHelpers(res);
  inFlight++;
  res.on("close", () => { inFlight--; });
  const watchdog = setTimeout(() => {
    if (res.writableEnded) return;
    console.error(`[server] ${req.method} ${req.url}: sin respuesta en ${REQUEST_TIMEOUT_MS / 1000} s, se corta (504)`);
    if (!res.headersSent) { res.statusCode = 504; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.end(JSON.stringify({ error: "El servidor tardó demasiado" })); }
    else res.end();
  }, REQUEST_TIMEOUT_MS);
  res.on("close", () => clearTimeout(watchdog));
  try {
    const url = new URL(req.url, `https://${req.headers.host || "localhost"}`);
    if (/^\/(api\/)?og-log\/?$/.test(url.pathname)) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ desde: STARTED, visitas: PREVIEW_LOG.slice().reverse() });
    }
    if (!/^\/api\//.test(url.pathname) || /^\/api\/og\b/.test(url.pathname) || PREVIEW_UA.test(String(req.headers["user-agent"] || ""))) {
      logPreview(req, res, url);
    }
    // Passenger puede entregar la ruta con o sin el prefijo /api.
    const parts = url.pathname.replace(/^\/+/, "").split("/");
    const isApi = parts[0] === "api";
    if (isApi) parts.shift();
    let name = ALIASES[parts[0]] || parts[0];
    req.query = Object.fromEntries(url.searchParams);
    // Una ruta de la tienda (no /api/...) solo llega acá porque deploy/.htaccess
    // le mandó un robot de redes sociales: Passenger entrega la dirección
    // ORIGINAL de la petición, no la reescrita a /api/og. Se arma la vista previa
    // de esa página.
    if (!isApi && !ROUTES.has(name)) {
      name = "og";
      req.query = { path: url.pathname };
    }
    if (!ROUTES.has(name)) return res.status(404).json({ error: "No encontrado" });

    if (req.method !== "GET" && req.method !== "HEAD") {
      req.body = parseBody(await readBody(req), req.headers["content-type"] || "");
    }
    const handler = await loadHandler(name);
    await handler(req, res);
    if (!res.writableEnded) res.end();
  } catch (e) {
    console.error(`[server] ${req.method} ${req.url}:`, e);
    if (!res.headersSent) res.status(e.status || 500).json({ error: "Error del servidor" });
    else if (!res.writableEnded) res.end();
  }
});

const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`[server] API escuchando en ${port}`));

// ── Que ninguna copia vieja quede viva ─────────────────────────────────────
// Banahosting encontró ~100 procesos de copias viejas de esta app (algunas de
// hacía 4 días): al reiniciar, la copia vieja seguía esperando consultas
// colgadas y nunca se cerraba, hasta llenar el tope de procesos de la cuenta.
// 1) Si el hosting pide cerrar (SIGTERM/SIGINT), se cierra en orden y, si algo
//    la traba, a los 10 s igual.
// 2) Si tmp/restart.txt cambió después de que esta copia arrancó (hubo un
//    reinicio y ya hay una copia nueva), se cierra apenas no tenga consultas
//    en curso (o a los 2 minutos, pase lo que pase).
const RESTART_FILE = path.join(ROOT, "tmp", "restart.txt");
const restartStamp = () => { try { return fs.statSync(RESTART_FILE).mtimeMs; } catch { return 0; } };
const bornWith = restartStamp();
let closing = false;
function shutdown(reason) {
  if (closing) return;
  closing = true;
  console.error(`[server] cerrando esta copia (${reason})`);
  server.close(() => process.exit(0));
  server.closeIdleConnections?.();
  setTimeout(() => process.exit(0), 10000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
let replacedAt = 0;
setInterval(() => {
  if (closing || restartStamp() === bornWith) return;
  replacedAt ||= Date.now();
  if (inFlight === 0 || Date.now() - replacedAt > 120000) shutdown("hay una versión nueva de la app");
}, 15000).unref();
