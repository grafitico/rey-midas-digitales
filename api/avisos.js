// Buzón de avisos de la tienda (migrations/add_avisos.sql).
//
// POST /api/avisos
//   { action: "mios" }                      cliente con sesión: sus avisos y cuántos no leyó
//   { action: "leer" }                      cliente: marca todo como leído (abrió el buzón)
//   { action: "admin" }                     admin: todos los avisos
//   { action: "crear", titulo, cuerpo?, enlace?, boton?, icono?, rm?, dias? }
//                                           admin: aviso para todos, o para un cliente (rm)
//   { action: "quitar", id }                admin: lo saca del buzón (no se borra)
import { sb, requireAuth, requireAdmin, handleError, readJson, checkConfig } from "./_lib.js";

const MAX_AVISOS = 30;            // los que ve un cliente
const VENTANA_DIAS = 60;          // y de los últimos 60 días
const UUID = /^[0-9a-f-]{36}$/i;

export function avisosMissing(err) {
  const t = `${err?.message || ""} ${err?.data?.message || ""} ${err?.data?.code || ""}`;
  return /avisos/i.test(t) && /does not exist|could not find|PGRST20[45]|42P01|42703/i.test(t);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    checkConfig();
    const body = await readJson(req);
    if (body.action === "mios") return await mios(req, res);
    if (body.action === "leer") return await leer(req, res);
    if (body.action === "admin") return await admin(req, res);
    if (body.action === "crear") return await crear(req, res, body);
    if (body.action === "quitar") return await quitar(req, res, body);
    return res.status(400).json({ error: "Acción desconocida" });
  } catch (err) {
    if (avisosMissing(err)) return res.status(503).json({ error: "El buzón todavía no está activo: corré migrations/add_avisos.sql en Supabase (SQL Editor → New query → Run).", falta_migracion: true });
    handleError(res, err);
  }
}

const CAMPOS = "id,titulo,cuerpo,enlace,boton,icono,user_id,created_at,expira";

async function mios(req, res) {
  const user = await requireAuth(req);
  const desde = new Date(Date.now() - VENTANA_DIAS * 86400000).toISOString();
  const ahora = new Date().toISOString();
  const filtro = `and=(or(user_id.is.null,user_id.eq.${user.id}),or(expira.is.null,expira.gt."${ahora}"))`;
  const filas = await sb(`avisos?activo=eq.true&created_at=gte.${desde}&${encodeURI(filtro)}&select=${CAMPOS}&order=created_at.desc&limit=${MAX_AVISOS}`);
  const yo = (await sb(`app_users?id=eq.${user.id}&select=avisos_leidos_hasta`))[0] || {};
  const leidos = Date.parse(yo.avisos_leidos_hasta || "") || 0;
  const avisos = filas.map(a => ({ ...a, para_mi: !!a.user_id, user_id: undefined, nuevo: Date.parse(a.created_at) > leidos }));
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ avisos, no_leidos: avisos.filter(a => a.nuevo).length });
}

async function leer(req, res) {
  const user = await requireAuth(req);
  await sb(`app_users?id=eq.${user.id}`, { method: "PATCH", body: JSON.stringify({ avisos_leidos_hasta: new Date().toISOString() }) });
  res.status(200).json({ ok: true });
}

async function admin(req, res) {
  await requireAdmin(req);
  const filas = await sb(`avisos?select=${CAMPOS},activo,app_users(full_name,customer_number)&order=created_at.desc&limit=100`);
  res.status(200).json({ avisos: filas });
}

const texto = (v, max) => String(v ?? "").replace(/\s+\n/g, "\n").trim().slice(0, max);

// Enlaces: rutas de la tienda (/ranking, /entrega-inmediata…), la propia web o
// WhatsApp. Nada de javascript: ni sitios ajenos.
export function enlaceValido(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (/^\/(?!\/)[\w\-./?=&%#]*$/.test(s)) return s;
  if (/^https:\/\/(reymidascr\.com|wa\.me|api\.whatsapp\.com)(\/|$)/i.test(s)) return s;
  return null;
}

async function crear(req, res, body) {
  await requireAdmin(req);
  const titulo = texto(body.titulo, 120);
  if (!titulo) return res.status(400).json({ error: "Falta el título" });
  const enlace = enlaceValido(body.enlace);
  if (enlace === null) return res.status(400).json({ error: "El enlace tiene que ser de la tienda (ej. /ranking) o de WhatsApp." });
  let user_id = null;
  if (body.rm) {
    const n = parseInt(String(body.rm).replace(/\D/g, ""), 10);
    const u = n > 0 ? (await sb(`app_users?customer_number=eq.${n}&select=id`))[0] : null;
    if (!u) return res.status(404).json({ error: `No hay cliente con el código RM-${String(n || 0).padStart(4, "0")}.` });
    user_id = u.id;
  }
  const dias = Math.max(0, Math.min(365, parseInt(body.dias, 10) || 0));
  const fila = {
    titulo,
    cuerpo: texto(body.cuerpo, 1000) || null,
    enlace: enlace || null,
    boton: enlace ? (texto(body.boton, 40) || "Ver") : null,
    icono: texto(body.icono, 8) || null,
    user_id,
    expira: dias ? new Date(Date.now() + dias * 86400000).toISOString() : null,
  };
  const creado = await sb(`avisos`, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(fila) });
  res.status(200).json({ ok: true, aviso: creado[0] });
}

async function quitar(req, res, body) {
  await requireAdmin(req);
  if (!UUID.test(String(body.id || ""))) return res.status(400).json({ error: "Aviso inválido" });
  await sb(`avisos?id=eq.${body.id}`, { method: "PATCH", body: JSON.stringify({ activo: false }) });
  res.status(200).json({ ok: true });
}
