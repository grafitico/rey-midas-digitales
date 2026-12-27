// Panel de revendedores (reymidascr.com/revendedores/). Es un negocio aparte de
// la tienda: cuentas, ventas y precios propios (migrations/add_revendedores.sql).
// No usa app_users, purchases, el inventario ni la tabla de precios.
//
// Precio: lo que cuesta el juego en playstation.com (US$, lo escribe el dueño)
// menos el descuento del revendedor (60 % por defecto). El total lo calcula
// siempre el servidor.
// Garantía: 30 días desde "inicio" (fecha de Costa Rica).
//
// POST /api/revendedores
//   Revendedor (cookie propia rv_session, token con scope "revendedor", que no
//   abre nada de la tienda):
//     registro | entrar | salir | yo
//   Dueño (sesión de admin de la tienda, con su verificación en dos pasos):
//     admin | estado | clave | venta-guardar | venta-anular
import crypto from "crypto";
import {
  sb, sbAll, checkConfig, readJson, hashPassword, verifyPassword, signPayload, verifyToken,
  parseCookies, requireAdmin, clientIp, createRateLimiter,
} from "./_lib.js";

export const DESCUENTO = 60;
export const GARANTIA_DIAS = 30;
const PLATAFORMAS = ["PS5", "PS4", "PS5/PS4"];
const SCOPE = "revendedor";
const COOKIE = "rv_session";
const DURA = 60 * 60 * 24 * 30;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const fallo = (msg, status = 400) => Object.assign(new Error(msg), { status });
const texto = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, max);
const correoDe = (v, msg) => {
  const c = String(v || "").trim().toLowerCase();
  if (c.length > 160 || !EMAIL.test(c)) throw fallo(msg);
  return c;
};
const idDe = v => { if (!UUID.test(String(v || ""))) throw fallo("Identificador inválido"); return v; };

const faltaMigracion = err =>
  /revendedores|reventas/i.test(`${err?.message || ""}`) && /does not exist|could not find|42P01|42703|PGRST20[45]/i.test(`${err?.message || ""} ${err?.data?.code || ""}`);

// ── Cuentas puras (con pruebas) ──
export const totalCon = (precio, descuento) => Math.round(Math.round(precio * 100) * (100 - descuento) / 100) / 100;
export const hoyCR = (ahora = Date.now()) => new Date(ahora - 6 * 3600000).toISOString().slice(0, 10); // Costa Rica: UTC−6 todo el año
export function garantiaDe(venta, hoy = hoyCR()) {
  const vence = Date.parse(`${venta.inicio}T00:00:00Z`) + venta.garantia_dias * 86400000;
  return { vence: new Date(vence).toISOString().slice(0, 10), dias_restantes: Math.round((vence - Date.parse(`${hoy}T00:00:00Z`)) / 86400000) };
}
const conGarantia = v => ({ ...v, precio_ps: Number(v.precio_ps), descuento: Number(v.descuento), total: Number(v.total), ...garantiaDe(v) });

const limiteRegistro = createRateLimiter({ perMinute: 3, perHour: 10, globalPerHour: 100 });
const limiteEntrarIp = createRateLimiter({ perMinute: 10, perHour: 60 });
const limiteEntrarCorreo = createRateLimiter({ perMinute: 5, perHour: 20 });
function frenar(lim, clave) {
  const r = lim(clave);
  if (r) throw fallo("Demasiados intentos seguidos. Probá de nuevo en un rato.", 429);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  res.setHeader("Cache-Control", "no-store");
  try {
    checkConfig();
    const body = (await readJson(req)) || {};
    const accion = ACCIONES[body.action];
    if (!accion || !Object.hasOwn(ACCIONES, body.action)) throw fallo("Acción desconocida");
    res.status(200).json(await accion(req, res, body));
  } catch (err) {
    if (faltaMigracion(err)) return res.status(503).json({ error: "El panel de revendedores todavía no está activo. Probá más tarde.", falta_migracion: true });
    if (!err.status || err.data) console.error("[revendedores]", err);
    // Los errores de la base no se muestran tal cual.
    if (err.data || !err.status) return res.status(500).json({ error: "No pudimos completar la acción. Probá de nuevo." });
    res.status(err.status).json({ error: err.message });
  }
}

const ACCIONES = {
  registro, entrar, salir, yo,
  admin, estado, clave, "venta-guardar": ventaGuardar, "venta-anular": ventaAnular,
};

// ── Revendedor ──
const cookie = (res, valor, dura) =>
  res.setHeader("Set-Cookie", `${COOKIE}=${valor}; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=${dura}`);

function abrirSesion(res, id) {
  const ahora = Date.now();
  cookie(res, encodeURIComponent(signPayload({ scope: SCOPE, sub: id, iatms: ahora, exp: Math.floor(ahora / 1000) + DURA })), DURA);
}

async function sesion(req) {
  const p = verifyToken(parseCookies(req)[COOKIE]);
  if (!p || p.scope !== SCOPE || !UUID.test(String(p.sub || ""))) throw fallo("Iniciá sesión", 401);
  const r = (await sb(`revendedores?id=eq.${p.sub}&select=*`))[0];
  if (!r || (r.sesiones_desde && p.iatms < Date.parse(r.sesiones_desde))) throw fallo("Iniciá sesión", 401);
  return r;
}

// Lo que ve el revendedor: nunca la nota interna del dueño.
async function perfil(r) {
  const activo = r.estado === "aprobado";
  const conVentas = activo || r.estado === "suspendido"; // suspendido: sigue viendo sus garantías
  const ventas = conVentas
    ? await sbAll(`reventas?revendedor_id=eq.${r.id}&anulada_at=is.null&select=id,juego,plataforma,correo,pais,precio_ps,descuento,total,metodo_pago,pagado,inicio,garantia_dias&order=inicio.desc`)
    : [];
  return {
    revendedor: { nombre: r.nombre, email: r.email, pais: r.pais, estado: r.estado, descuento: activo ? Number(r.descuento) : null },
    ventas: ventas.map(conGarantia),
  };
}

async function registro(req, res, body) {
  frenar(limiteRegistro, clientIp(req));
  const nombre = texto(body.nombre, 100);
  if (nombre.length < 3) throw fallo("Ingresá tu nombre completo");
  const email = correoDe(body.email, "Ingresá un correo válido");
  const clavePlana = String(body.password || "");
  if (clavePlana.length < 8 || clavePlana.length > 200) throw fallo("La contraseña debe tener al menos 8 caracteres");
  const pais = texto(body.pais, 60);
  if (!pais) throw fallo("Elegí tu país");
  const numero = String(body.whatsapp || "").replace(/\D/g, "");
  if (numero.length < 9 || numero.length > 15) throw fallo("Ingresá tu WhatsApp con el código de país (ej. +506 8888 8888)");
  if (!PLATAFORMAS.includes(body.plataforma)) throw fallo("Elegí la plataforma que vendés");
  if ((await sb(`revendedores?email=eq.${encodeURIComponent(email)}&select=id`)).length) throw fallo("Ya hay una cuenta con ese correo. Iniciá sesión.", 409);
  let r;
  try {
    [r] = await sb("revendedores", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ nombre, email, password_hash: hashPassword(clavePlana), whatsapp: `+${numero}`, pais, negocio: texto(body.negocio, 100) || null, plataforma: body.plataforma, descuento: DESCUENTO }),
    });
  } catch (err) {
    if (err?.data?.code === "23505") throw fallo("Ya hay una cuenta con ese correo. Iniciá sesión.", 409);
    throw err;
  }
  abrirSesion(res, r.id);
  return perfil(r);
}

async function entrar(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase().slice(0, 160);
  frenar(limiteEntrarIp, clientIp(req));
  frenar(limiteEntrarCorreo, email);
  const r = email ? (await sb(`revendedores?email=eq.${encodeURIComponent(email)}&select=*`))[0] : null;
  if (!r || !verifyPassword(String(body.password || ""), r.password_hash)) throw fallo("Correo o contraseña incorrectos", 401);
  abrirSesion(res, r.id);
  return perfil(r);
}

async function salir(_req, res) { cookie(res, "", 0); return { ok: true }; }
async function yo(req) { return perfil(await sesion(req)); }

// ── Dueño ──
const CAMPOS_ADMIN = "id,nombre,email,whatsapp,pais,negocio,plataforma,estado,descuento,nota,aprobado_at,created_at";

async function admin(req) {
  await requireAdmin(req);
  const [revendedores, ventas] = await Promise.all([
    sbAll(`revendedores?select=${CAMPOS_ADMIN}&order=created_at.desc`),
    sbAll("reventas?select=*&order=inicio.desc"),
  ]);
  return { hoy: hoyCR(), garantia_dias: GARANTIA_DIAS, revendedores: revendedores.map(r => ({ ...r, descuento: Number(r.descuento) })), ventas: ventas.map(conGarantia) };
}

function descuentoDe(v) {
  const d = Number(v);
  if (v === "" || v == null || !(d >= 0 && d < 100)) throw fallo("El descuento va de 0 a 99 %");
  return Math.round(d * 100) / 100;
}

// Aprobar, rechazar, suspender y cambiar descuento o nota.
async function estado(req, _res, body) {
  await requireAdmin(req);
  const id = idDe(body.id);
  const cambios = {};
  if (body.estado !== undefined) {
    if (!["aprobado", "rechazado", "suspendido"].includes(body.estado)) throw fallo("Estado inválido");
    cambios.estado = body.estado;
    if (body.estado === "aprobado") cambios.aprobado_at = new Date().toISOString();
  }
  if (body.descuento !== undefined) cambios.descuento = descuentoDe(body.descuento);
  if (body.nota !== undefined) cambios.nota = texto(body.nota, 500) || null;
  if (!Object.keys(cambios).length) throw fallo("No hay cambios");
  const filas = await sb(`revendedores?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(cambios) });
  if (!filas.length) throw fallo("No existe ese revendedor", 404);
  return { ok: true };
}

// Olvidó la contraseña: se genera una nueva, se muestra una vez y se cierran sus sesiones.
async function clave(req, _res, body) {
  await requireAdmin(req);
  const nueva = crypto.randomBytes(9).toString("base64url");
  const filas = await sb(`revendedores?id=eq.${idDe(body.id)}`, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ password_hash: hashPassword(nueva), sesiones_desde: new Date().toISOString() }),
  });
  if (!filas.length) throw fallo("No existe ese revendedor", 404);
  return { ok: true, clave: nueva };
}

async function ventaGuardar(req, _res, body) {
  await requireAdmin(req);
  const revId = idDe(body.revendedor_id);
  const juego = texto(body.juego, 160);
  if (!juego) throw fallo("Falta el juego");
  if (!PLATAFORMAS.includes(body.plataforma)) throw fallo("Elegí la plataforma");
  const correo = correoDe(body.correo, "Ingresá el correo a activar");
  const pais = texto(body.pais, 60);
  if (!pais) throw fallo("Elegí el país");
  const precio = Math.round(Number(body.precio_ps) * 100) / 100;
  if (!(precio > 0 && precio < 10000)) throw fallo("Ingresá el precio de playstation.com en dólares");
  const descuento = descuentoDe(body.descuento);
  const inicio = String(body.inicio || "");
  const t = Date.parse(`${inicio}T00:00:00Z`);
  if (!/^20\d\d-\d\d-\d\d$/.test(inicio) || !(t > 0) || new Date(t).toISOString().slice(0, 10) !== inicio) throw fallo("Fecha de inicio inválida");
  const dias = Number(body.garantia_dias);
  if (!Number.isInteger(dias) || dias < 1 || dias > 365) throw fallo("Los días de garantía van de 1 a 365");

  const rev = (await sb(`revendedores?id=eq.${revId}&select=id,estado`))[0];
  if (!rev) throw fallo("No existe ese revendedor", 404);
  if (!body.id && rev.estado !== "aprobado") throw fallo("Primero aprobá a este revendedor");
  const fila = {
    revendedor_id: revId, juego, plataforma: body.plataforma, correo, pais, precio_ps: precio, descuento,
    total: totalCon(precio, descuento), metodo_pago: texto(body.metodo_pago, 60) || null, pagado: body.pagado !== false,
    inicio, garantia_dias: dias, nota: texto(body.nota, 500) || null,
  };
  const filas = await sb(body.id ? `reventas?id=eq.${idDe(body.id)}` : "reventas", {
    method: body.id ? "PATCH" : "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(fila),
  });
  if (!filas.length) throw fallo("No existe esa venta", 404);
  return { ok: true, venta: conGarantia(filas[0]) };
}

// Anular no borra: la venta queda marcada y se puede recuperar.
async function ventaAnular(req, _res, body) {
  await requireAdmin(req);
  const filas = await sb(`reventas?id=eq.${idDe(body.id)}`, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ anulada_at: body.deshacer ? null : new Date().toISOString() }),
  });
  if (!filas.length) throw fallo("No existe esa venta", 404);
  return { ok: true };
}
