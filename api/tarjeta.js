// Tarjeta del Rey: saldo prepago y tarjetas de regalo (migrations/add_tarjeta_rey.sql).
//
// POST /api/tarjeta
//   { action: "tabla" }                           público: montos y premios
//   { action: "mia" }                             cliente: saldo, movimientos y pedidos
//   { action: "canjear", codigo }                 cliente: canjea una tarjeta de regalo
//   { action: "pagar", items }                    cliente: paga el carrito con su saldo
//                                                 (si no alcanza, usa lo que hay y el resto va por SINPE)
//   admin:
//   { action: "admin" }                           saldos, pedidos y regalos
//   { action: "recargar", rm, monto, nota? }      acredita una tarjeta de la tabla (+ su premio)
//   { action: "ajustar", rm, monto, nota }        suma o resta a mano (corrección)
//   { action: "regalo-crear", monto, para?, mensaje? } genera un código de regalo
//   { action: "regalo-anular", id }
//   { action: "pedido", id, estado }              "entregado" o "cancelado" (devuelve el saldo)
//   Regalar a otro cliente (migrations/add_tarjeta_envios.sql): el cliente compra
//   una tarjeta NUEVA para otro (no pasa su saldo); paga por SINPE y el dueño confirma.
//   { action: "destinatario", rm }                cliente: nombre corto del RM (para confirmar)
//   { action: "regalar", rm, monto, mensaje? }    cliente: pide el regalo (queda pendiente de pago)
//   { action: "regalo-cancelar", id }             cliente: cancela su pedido de regalo sin pagar
//   { action: "envio", id, estado }               admin: "acreditado" (pago recibido) o "cancelado"
//   { action: "entrega-auto", activa? }           admin: lee o cambia el interruptor de la ⚡ entrega automática
//   { action: "pedido-auto", id, consola? }        admin: "⚡ Entregar automático" un pedido pendiente (busca cupo y carga la venta)
//
// El saldo solo sirve para comprar en la tienda: no se retira ni se transfiere.
import crypto from "crypto";
import { sb, sbAll, requireAuth, requireAdmin, handleError, readJson, checkConfig, clientIp, createRateLimiter } from "./_lib.js";
import { entregaItem, esBundle } from "./_inventario.js";
import { datosInventario } from "./purchases.js";
import { entregaAutoActiva, cambiarEntregaAuto, entregarAuto, deshacerEntregas } from "./_entrega.js";

// Montos que se venden y su premio por recarga (lo que se suma al saldo gratis).
export const TABLA_TARJETA = [
  { monto: 7500, bono: 0 },
  { monto: 10000, bono: 500 },
  { monto: 20000, bono: 1500 },
  { monto: 30000, bono: 3000 },
  { monto: 50000, bono: 6000 },
];
const UUID = /^[0-9a-f-]{36}$/i;
const limiteCanje = createRateLimiter({ perMinute: 5, perHour: 20, globalPerHour: 1000 });
const limitePago = createRateLimiter({ perMinute: 5, perHour: 30, globalPerHour: 2000 });
const limiteDestinatario = createRateLimiter({ perMinute: 10, perHour: 60, globalPerHour: 3000 });
const MAX_REGALOS_PENDIENTES = 5;

export function tarjetaMissing(err) {
  const t = `${err?.message || ""} ${err?.data?.message || ""} ${err?.data?.code || ""}`;
  return /tarjeta_/i.test(t) && /does not exist|could not find|PGRST20[0-9]|42P01|42883|42703/i.test(t);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    checkConfig();
    const body = await readJson(req);
    const a = body.action;
    if (a === "tabla") return res.status(200).json({ tabla: TABLA_TARJETA });
    if (a === "mia") return await mia(req, res);
    if (a === "canjear") return await canjear(req, res, body);
    if (a === "pagar") return await pagar(req, res, body);
    if (a === "admin") return await admin(req, res);
    if (a === "recargar") return await recargar(req, res, body);
    if (a === "ajustar") return await ajustar(req, res, body);
    if (a === "regalo-crear") return await regaloCrear(req, res, body);
    if (a === "regalo-anular") return await regaloAnular(req, res, body);
    if (a === "pedido") return await resolverPedido(req, res, body);
    if (a === "destinatario") return await destinatario(req, res, body);
    if (a === "regalar") return await regalar(req, res, body);
    if (a === "regalo-cancelar") return await regaloCancelar(req, res, body);
    if (a === "envio") return await resolverEnvio(req, res, body);
    if (a === "entrega-auto") return await ajusteEntregaAuto(req, res, body);
    if (a === "pedido-auto") return await pedidoAuto(req, res, body);
    return res.status(400).json({ error: "Acción desconocida" });
  } catch (err) {
    if (tarjetaMissing(err)) return res.status(503).json({ error: "La Tarjeta del Rey todavía no está activa: corré migrations/add_tarjeta_rey.sql en Supabase (SQL Editor → New query → Run).", falta_migracion: true });
    handleError(res, err);
  }
}

// ---- Saldo ----
async function saldoDe(userId) {
  const filas = await sbAll(`tarjeta_movimientos?user_id=eq.${userId}&select=monto`);
  return filas.reduce((s, f) => s + (f.monto || 0), 0);
}

// Anota un movimiento (atómico, en la base). Devuelve el saldo nuevo.
export async function mover(userId, monto, tipo, { nota = null, pedido = null, regalo = null } = {}) {
  try {
    return await sb(`rpc/tarjeta_mover`, { method: "POST", body: JSON.stringify({ p_user: userId, p_monto: monto, p_tipo: tipo, p_nota: nota, p_pedido: pedido, p_regalo: regalo }) });
  } catch (err) {
    if (/SALDO_INSUFICIENTE/.test(`${err.message} ${err?.data?.message || ""}`)) {
      const e = new Error("No te alcanza el saldo.");
      e.status = 409; e.code = "SALDO_INSUFICIENTE";
      throw e;
    }
    throw err;
  }
}

const fmt = n => "₡" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

// Aviso en el buzón 🔔 del cliente. Si el buzón no está activo, se omite.
async function avisar(userId, titulo, cuerpo, enlace = "/mi-cuenta", boton = "Ver mi tarjeta") {
  try {
    await sb(`avisos`, { method: "POST", body: JSON.stringify({ titulo, cuerpo, enlace, boton, icono: "👑", user_id: userId }) });
  } catch { /* sin migración del buzón: no pasa nada */ }
}

async function usuarioPorRm(rm) {
  const n = parseInt(String(rm || "").replace(/\D/g, ""), 10);
  const u = n > 0 ? (await sb(`app_users?customer_number=eq.${n}&select=id,full_name,customer_number,email`))[0] : null;
  if (!u) { const e = new Error(`No hay cliente con el código RM-${String(n || 0).padStart(4, "0")}.`); e.status = 404; throw e; }
  return u;
}

// ---- Cliente ----
async function mia(req, res) {
  const user = await requireAuth(req);
  const movimientos = await sb(`tarjeta_movimientos?user_id=eq.${user.id}&select=id,tipo,monto,saldo,nota,created_at&order=created_at.desc&limit=40`);
  const pedidos = await sb(`tarjeta_pedidos?user_id=eq.${user.id}&select=id,items,total,pagado_saldo,resto,estado,created_at&order=created_at.desc&limit=10`);
  const envios = await enviosDe(user.id);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ saldo: await saldoDe(user.id), movimientos, pedidos, tabla: TABLA_TARJETA, ...envios });
}

const CODIGO_RE = /^RMD-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
export function normalizarCodigo(c) {
  const s = String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const cuerpo = s.startsWith("RMD") ? s.slice(3) : s;
  return cuerpo.length === 8 ? `RMD-${cuerpo.slice(0, 4)}-${cuerpo.slice(4)}` : "";
}

async function canjear(req, res, body) {
  const user = await requireAuth(req);
  const lim = limiteCanje(clientIp(req));
  if (lim) { res.setHeader("Retry-After", String(lim.retryAfter)); return res.status(429).json({ error: "Demasiados intentos. Probá de nuevo en un rato." }); }
  const codigo = normalizarCodigo(body.codigo);
  if (!CODIGO_RE.test(codigo)) return res.status(400).json({ error: "Ese código no tiene el formato RMD-XXXX-XXXX." });
  // Se marca canjeado solo si estaba activo: dos canjes a la vez no pasan los dos.
  const marcadas = await sb(`tarjeta_regalos?codigo=eq.${codigo}&estado=eq.activo&select=id,monto,bono`, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ estado: "canjeado", canjeado_por: user.id, canjeado_at: new Date().toISOString() }),
  });
  const r = marcadas[0];
  if (!r) return res.status(404).json({ error: "Ese código no existe o ya fue canjeado." });
  let saldo = await mover(user.id, r.monto, "regalo", { nota: `Tarjeta de regalo ${codigo}`, regalo: r.id });
  if (r.bono) saldo = await mover(user.id, r.bono, "bono", { nota: `Premio de la tarjeta ${codigo}`, regalo: r.id });
  await avisar(user.id, `Canjeaste una Tarjeta del Rey de ${fmt(r.monto)}`, `Se sumaron ${fmt(r.monto + r.bono)} a tu saldo${r.bono ? ` (incluye ${fmt(r.bono)} de premio)` : ""}. Tu saldo ahora: ${fmt(saldo)}.`);
  res.status(200).json({ ok: true, acreditado: r.monto + r.bono, saldo });
}

// Ítems del carrito: lo justo para que el dueño sepa qué entregar. El precio de
// cada uno lo calcula la tienda; el dueño confirma al entregar (el pedido queda
// pendiente) y puede cancelarlo, con lo que el saldo vuelve.
const texto = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
export function limpiarItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 20) return null;
  const out = [];
  for (const i of items) {
    const precio = Math.round(Number(i?.priceCRC));
    const modality = i?.modality === "secundaria" ? "secundaria" : i?.modality === "principal" ? "principal" : null;
    if (!modality || !Number.isFinite(precio) || precio < 1000 || precio > 500000) return null;
    const title = texto(i.title, 200);
    if (!title) return null;
    out.push({ id: texto(i.id, 120), title, platform: texto(i.platform, 30), modality, priceCRC: precio });
  }
  return out;
}

async function pagar(req, res, body) {
  const user = await requireAuth(req);
  const lim = limitePago(clientIp(req));
  if (lim) { res.setHeader("Retry-After", String(lim.retryAfter)); return res.status(429).json({ error: "Demasiados intentos. Probá de nuevo en un rato." }); }
  const items = limpiarItems(body.items);
  if (!items) return res.status(400).json({ error: "El carrito no es válido. Recargá la página." });
  // Consola del perfil; si el perfil no tiene (p. ej. cuentas de admin), la
  // que eligió en el carrito.
  const consola = ["PS5", "PS4", "XBOX"].includes(String(user.console || "").toUpperCase())
    ? String(user.console).toUpperCase()
    : (["PS5", "PS4", "XBOX"].includes(String(body.consola || "").toUpperCase()) ? String(body.consola).toUpperCase() : "");
  // Cada juego queda marcado con cómo se entrega: ⚡ con cupo listo o 🕐 por
  // pedido (1 a 3 h). Una secundaria sin cupo no se cobra: casi nunca hay.
  let datos = null;
  try { datos = await datosInventario(); } catch (err) { console.error("[tarjeta] inventario:", err.message); }
  for (const i of items) {
    i.entrega = datos ? entregaItem(datos, i, consola) : (i.modality === "secundaria" ? "sin-secundaria" : "pedido");
    if (i.entrega === "sin-secundaria") {
      return res.status(409).json({ error: esBundle(i)
        ? `"${i.title}" se vende solo como cuenta principal.`
        : `No hay secundaria disponible de "${i.title}" en este momento, solo principal. Cambiala a principal o consultanos por WhatsApp.`, sin_secundaria: i.id });
    }
  }
  const total = items.reduce((s, i) => s + i.priceCRC, 0);
  const saldo = await saldoDe(user.id);
  const usar = Math.min(saldo, total);
  if (usar <= 0) return res.status(409).json({ error: "Tu Tarjeta del Rey no tiene saldo." });
  // Doble toque / doble envío: un pedido igual del mismo cliente en los
  // últimos 2 minutos no se cobra otra vez.
  const firma = firmaItems(items);
  const hace2 = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const recientes = () => sb(`tarjeta_pedidos?user_id=eq.${user.id}&created_at=gte.${encodeURIComponent(hace2)}&estado=neq.cancelado&select=id,items,created_at&order=created_at.asc&limit=20`);
  if ((await recientes()).some(p => firmaItems(p.items) === firma)) {
    return res.status(409).json({ error: "Ya pagaste este mismo pedido hace un momento. Revisá Mi cuenta.", duplicado: true });
  }
  const pedido = (await sb(`tarjeta_pedidos`, {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ user_id: user.id, items, total, pagado_saldo: usar, resto: total - usar }),
  }))[0];
  // Si dos envíos iguales llegaron a la vez, los dos pasaron el control de
  // arriba: vale el pedido más viejo (las dos solicitudes llegan a la misma
  // respuesta) y el otro se anula ANTES de cobrar.
  const iguales = (await recientes()).filter(p => firmaItems(p.items) === firma)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
  if (iguales.length > 1 && iguales[0].id !== pedido.id) {
    await sb(`tarjeta_pedidos?id=eq.${pedido.id}`, { method: "PATCH", body: JSON.stringify({ estado: "cancelado", nota: "Duplicado (doble toque): no se cobró", resuelto_at: new Date().toISOString() }) });
    return res.status(409).json({ error: "Ya pagaste este mismo pedido hace un momento. Revisá Mi cuenta.", duplicado: true });
  }
  let nuevo;
  try {
    nuevo = await mover(user.id, -usar, "compra", { nota: `Pedido ${pedido.id.slice(0, 8).toUpperCase()}`, pedido: pedido.id });
  } catch (err) {
    // Otro pago gastó el saldo en el medio: el pedido no vale.
    await sb(`tarjeta_pedidos?id=eq.${pedido.id}`, { method: "PATCH", body: JSON.stringify({ estado: "cancelado", nota: "Sin saldo al pagar", resuelto_at: new Date().toISOString() }) }).catch(() => {});
    throw err;
  }
  const cod = pedido.id.slice(0, 8).toUpperCase();
  // ⚡ Entrega automática: solo si se pagó TODO con saldo y está encendida.
  let entregados = [], estadoPedido = "pendiente";
  if (total === usar) {
    let activa = false;
    try { activa = await entregaAutoActiva(); } catch (err) { console.error("[entrega-auto] ajustes:", err.message); }
    if (activa) {
      await entregarAuto({ ...user, console: consola }, items, cod);
      entregados = items.filter(i => i.auto?.ok);
      if (entregados.length) {
        const todos = entregados.length === items.length;
        if (todos) estadoPedido = "entregado";
        await sb(`tarjeta_pedidos?id=eq.${pedido.id}`, { method: "PATCH", body: JSON.stringify({ items, ...(todos ? { estado: "entregado", resuelto_at: new Date().toISOString(), nota: "⚡ Entrega automática" } : {}) }) });
        await avisarAdmins(`⚡ Venta automática: ${entregados.map(i => `${i.title} ${i.auto.modality === "secundaria" ? "Secundaria" : "Principal"} ${i.auto.platform}`).join(", ")}`,
          `${alias(user.full_name)} (${rmDe(user.customer_number)}) pagó ${fmt(entregados.reduce((s, i) => s + i.priceCRC, 0))} con saldo. Pedido ${cod}.${todos ? "" : " Quedan juegos por entregar a mano."}`);
      } else if (items.some(i => i.auto)) {
        await sb(`tarjeta_pedidos?id=eq.${pedido.id}`, { method: "PATCH", body: JSON.stringify({ items }) });
      }
    }
  }
  if (entregados.length) {
    await avisar(user.id, `⚡ ¡Listo! ${entregados.length === 1 ? "Tu juego ya está" : "Tus juegos ya están"} en Mis compras`,
      `${entregados.map(i => i.title).join(", ")}: entrá a Mi cuenta para ver el correo, la contraseña y tus códigos.${entregados.length < items.length ? " Los demás te los entregamos por WhatsApp (de 1 a 3 horas máximo)." : ""} Saldo: ${fmt(nuevo)}.`, "/mi-cuenta", "Ver mis compras");
  } else {
    await avisar(user.id, `Pagaste ${fmt(usar)} con tu Tarjeta del Rey`, `Pedido ${cod}: ${items.length} juego(s).${total - usar ? ` Faltan ${fmt(total - usar)} por SINPE.` : ""} Te escribimos por WhatsApp para entregarte. Saldo: ${fmt(nuevo)}.`);
  }
  res.status(200).json({ ok: true, pedido: { id: pedido.id, codigo: cod, total, pagado_saldo: usar, resto: total - usar, estado: estadoPedido,
    entregados: entregados.map(i => ({ id: i.id, title: i.title, modality: i.auto.modality, platform: i.auto.platform })) }, saldo: nuevo });
}

// Admin: entregar con un toque un pedido pendiente (lo que la entrega
// automática no pudo, o se pagó con el interruptor apagado). Misma lógica que
// la automática: cupo de la consola, precio del servidor, último cupo seguro.
// El admin confirma el SINPE del resto, si lo hay.
async function pedidoAuto(req, res, body) {
  await requireAdmin(req);
  if (!UUID.test(String(body.id || ""))) return res.status(400).json({ error: "Pedido inválido" });
  const p = (await sb(`tarjeta_pedidos?id=eq.${body.id}&select=id,user_id,items,estado,pagado_saldo,resto`))[0];
  if (!p) return res.status(404).json({ error: "Ese pedido no existe." });
  if (p.estado !== "pendiente") return res.status(409).json({ error: "Ese pedido ya no está pendiente." });
  const cliente = (await sb(`app_users?id=eq.${p.user_id}&select=id,full_name,customer_number,console`))[0];
  if (!cliente) return res.status(404).json({ error: "El cliente de ese pedido ya no existe." });
  const val = c => ["PS5", "PS4", "XBOX"].includes(String(c || "").toUpperCase()) ? String(c).toUpperCase() : "";
  const consola = val(cliente.console) || val(body.consola);
  const items = p.items || [];
  const faltan = items.filter(i => !i.auto?.ok);
  await entregarAuto({ ...cliente, console: consola }, faltan, p.id.slice(0, 8).toUpperCase());
  const todos = items.every(i => i.auto?.ok);
  // Solo si sigue pendiente (que nadie lo haya cancelado mientras tanto).
  const guardado = await sb(`tarjeta_pedidos?id=eq.${p.id}&estado=eq.pendiente&select=id`, { method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ items, ...(todos ? { estado: "entregado", resuelto_at: new Date().toISOString(), nota: "⚡ Entrega automática (desde Admin)" } : {}) }) });
  const nuevos = faltan.filter(i => i.auto?.ok);
  if (!guardado.length) { await deshacerEntregas(nuevos); return res.status(409).json({ error: "El pedido cambió mientras tanto; no se entregó." }); }
  if (nuevos.length) {
    await avisar(cliente.id, `⚡ ¡Listo! ${nuevos.length === 1 ? "Tu juego ya está" : "Tus juegos ya están"} en Mis compras`,
      `${nuevos.map(i => i.title).join(", ")}: entrá a Mi cuenta para ver el correo, la contraseña y tus códigos.`, "/mi-cuenta", "Ver mis compras");
  }
  res.status(200).json({ ok: true, entregados: nuevos.length, todos, items: items.map(i => ({ title: i.title, auto: i.auto || null })) });
}

const rmDe = n => `RM-${String(n || 0).padStart(4, "0")}`;
async function avisarAdmins(titulo, cuerpo) {
  try {
    const admins = await sb(`app_users?is_admin=eq.true&select=id`);
    for (const a of admins) await avisar(a.id, titulo, cuerpo, "/admin", "Ver en Admin");
  } catch (err) { console.error("[entrega-auto] aviso admin:", err.message); }
}

async function ajusteEntregaAuto(req, res, body) {
  await requireAdmin(req);
  if (typeof body.activa === "boolean") {
    try { await cambiarEntregaAuto(body.activa); }
    catch (err) {
      if (/tienda_ajustes/i.test(`${err.message} ${err?.data?.message || ""}`)) return res.status(503).json({ error: "Falta activar esta función: corré migrations/add_entrega_auto.sql en Supabase (SQL Editor → New query → Run).", falta_migracion: true });
      throw err;
    }
  }
  const activa = await entregaAutoActiva();
  res.status(200).json({ activa: activa === true, falta_migracion: activa === null });
}

const firmaItems = items => (items || []).map(i => `${i.id}|${i.modality}|${i.priceCRC}`).sort().join(",");

// ---- Admin ----
async function admin(req, res) {
  await requireAdmin(req);
  const movs = await sbAll(`tarjeta_movimientos?select=user_id,monto,tipo,created_at`);
  const por = new Map();
  for (const m of movs) {
    const t = por.get(m.user_id) || { user_id: m.user_id, saldo: 0, recargado: 0, gastado: 0, ultimo: m.created_at };
    t.saldo += m.monto;
    if (m.tipo === "recarga" || m.tipo === "regalo") t.recargado += m.monto;
    if (m.tipo === "compra") t.gastado -= m.monto;
    if (m.tipo === "reembolso") t.gastado -= m.monto;
    if (m.created_at > t.ultimo) t.ultimo = m.created_at;
    por.set(m.user_id, t);
  }
  const ids = [...por.keys()];
  const users = ids.length ? await sb(`app_users?id=in.(${ids.join(",")})&select=id,full_name,customer_number,email`) : [];
  const um = new Map(users.map(u => [u.id, u]));
  const saldos = [...por.values()].map(s => ({ ...s, cliente: um.get(s.user_id) || null })).sort((a, b) => b.saldo - a.saldo);
  const pedidos = await sb(`tarjeta_pedidos?select=id,items,total,pagado_saldo,resto,estado,nota,created_at,resuelto_at,app_users(full_name,customer_number,phone,console)&order=created_at.desc&limit=60`);
  const regalos = await sb(`tarjeta_regalos?select=id,codigo,monto,bono,estado,para,mensaje,canjeado_at,created_at,app_users(full_name,customer_number)&order=created_at.desc&limit=60`);
  const circulante = saldos.reduce((s, x) => s + Math.max(0, x.saldo), 0);
  const sinCanjear = regalos.filter(r => r.estado === "activo").reduce((s, r) => s + r.monto + r.bono, 0);
  let envios = [];
  try {
    const filas = await sb(`tarjeta_envios?select=id,de_user_id,para_user_id,monto,bono,mensaje,estado,created_at,resuelto_at&order=created_at.desc&limit=60`);
    const ids = [...new Set(filas.flatMap(e => [e.de_user_id, e.para_user_id]))];
    const us = ids.length ? await sb(`app_users?id=in.(${ids.join(",")})&select=id,full_name,customer_number,phone`) : [];
    const m = new Map(us.map(u => [u.id, u]));
    envios = filas.map(e => ({ ...e, de: m.get(e.de_user_id) || null, para: m.get(e.para_user_id) || null }));
  } catch (err) {
    if (!tarjetaMissing(err)) throw err; // sin add_tarjeta_envios.sql: la lista va vacía
  }
  res.status(200).json({ tabla: TABLA_TARJETA, saldos, pedidos, regalos, envios, circulante, regalos_sin_canjear: sinCanjear });
}

function deLaTabla(monto) {
  const t = TABLA_TARJETA.find(x => x.monto === parseInt(monto, 10));
  if (!t) { const e = new Error("Ese monto no está en la tabla de la Tarjeta del Rey."); e.status = 400; throw e; }
  return t;
}

async function recargar(req, res, body) {
  await requireAdmin(req);
  const t = deLaTabla(body.monto);
  const u = await usuarioPorRm(body.rm);
  const nota = texto(body.nota, 200) || null;
  let saldo = await mover(u.id, t.monto, "recarga", { nota: nota || `Tarjeta de ${fmt(t.monto)}` });
  if (t.bono) saldo = await mover(u.id, t.bono, "bono", { nota: `Premio por recargar ${fmt(t.monto)}` });
  await avisar(u.id, `Recargaste tu Tarjeta del Rey: +${fmt(t.monto + t.bono)}`, `Tarjeta de ${fmt(t.monto)}${t.bono ? ` + ${fmt(t.bono)} de premio` : ""}. Tu saldo ahora: ${fmt(saldo)}. Ya podés pagar tus juegos desde el carrito.`, "/carrito", "Ir a comprar");
  res.status(200).json({ ok: true, cliente: u.full_name, acreditado: t.monto + t.bono, saldo });
}

async function ajustar(req, res, body) {
  await requireAdmin(req);
  const monto = parseInt(body.monto, 10);
  const nota = texto(body.nota, 200);
  if (!monto || Math.abs(monto) > 500000) return res.status(400).json({ error: "Monto inválido" });
  if (!nota) return res.status(400).json({ error: "Escribí el motivo del ajuste." });
  const u = await usuarioPorRm(body.rm);
  const saldo = await mover(u.id, monto, "ajuste", { nota });
  res.status(200).json({ ok: true, cliente: u.full_name, saldo });
}

// Código sin letras que se confunden (0/O, 1/I/L).
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function codigoNuevo() {
  const b = crypto.randomBytes(8);
  const c = [...b].map(x => ALFABETO[x % ALFABETO.length]).join("");
  return `RMD-${c.slice(0, 4)}-${c.slice(4)}`;
}

async function regaloCrear(req, res, body) {
  await requireAdmin(req);
  const t = deLaTabla(body.monto);
  for (let i = 0; i < 5; i++) {
    try {
      const r = (await sb(`tarjeta_regalos`, {
        method: "POST", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ codigo: codigoNuevo(), monto: t.monto, bono: t.bono, para: texto(body.para, 60) || null, mensaje: texto(body.mensaje, 160) || null }),
      }))[0];
      return res.status(200).json({ ok: true, regalo: r });
    } catch (err) {
      if (err?.data?.code !== "23505") throw err; // código repetido (rarísimo): otro
    }
  }
  res.status(500).json({ error: "No se pudo generar el código. Probá de nuevo." });
}

async function regaloAnular(req, res, body) {
  await requireAdmin(req);
  if (!UUID.test(String(body.id || ""))) return res.status(400).json({ error: "Tarjeta inválida" });
  const r = await sb(`tarjeta_regalos?id=eq.${body.id}&estado=eq.activo&select=id`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ estado: "anulado" }) });
  if (!r.length) return res.status(409).json({ error: "Esa tarjeta ya fue canjeada o anulada." });
  res.status(200).json({ ok: true });
}

async function resolverPedido(req, res, body) {
  await requireAdmin(req);
  if (!UUID.test(String(body.id || ""))) return res.status(400).json({ error: "Pedido inválido" });
  const estado = body.estado === "cancelado" ? "cancelado" : body.estado === "entregado" ? "entregado" : null;
  if (!estado) return res.status(400).json({ error: "Estado inválido" });
  // Un pedido entregado SOLO por la entrega automática también se puede
  // cancelar (deshacer): se borran sus ventas automáticas y vuelve el saldo.
  const actual = (await sb(`tarjeta_pedidos?id=eq.${body.id}&select=id,estado,items`))[0];
  if (!actual) return res.status(404).json({ error: "Ese pedido no existe." });
  const conAuto = (actual.items || []).some(i => i.auto?.ok);
  const puede = actual.estado === "pendiente" || (actual.estado === "entregado" && conAuto && estado === "cancelado");
  if (!puede) return res.status(409).json({ error: "Ese pedido ya no está pendiente." });
  // Solo si sigue en el estado leído: así el saldo no se devuelve dos veces.
  const p = (await sb(`tarjeta_pedidos?id=eq.${body.id}&estado=eq.${actual.estado}&select=id,user_id,pagado_saldo,items`, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ estado, nota: texto(body.nota, 200) || null, resuelto_at: new Date().toISOString() }),
  }))[0];
  if (!p) return res.status(409).json({ error: "Ese pedido ya no está pendiente." });
  let saldo = null, ventasBorradas = 0;
  const cod = p.id.slice(0, 8).toUpperCase();
  if (estado === "cancelado") {
    if (conAuto) {
      const items = await deshacerEntregas(p.items);
      ventasBorradas = items.borradas || 0;
      await sb(`tarjeta_pedidos?id=eq.${p.id}`, { method: "PATCH", body: JSON.stringify({ items }) });
    }
    saldo = await mover(p.user_id, p.pagado_saldo, "reembolso", { nota: `Pedido ${cod} cancelado`, pedido: p.id });
    await avisar(p.user_id, `Te devolvimos ${fmt(p.pagado_saldo)} a tu Tarjeta del Rey`, `El pedido ${cod} se canceló y el saldo volvió a tu tarjeta. Saldo: ${fmt(saldo)}.`);
  } else {
    await avisar(p.user_id, `Tu pedido ${cod} fue entregado`, "¡Gracias por comprar con tu Tarjeta del Rey! Revisá los datos de tu cuenta en Mi cuenta.", "/mi-cuenta", "Ver mis compras");
  }
  res.status(200).json({ ok: true, saldo, ventas_borradas: ventasBorradas });
}

// ---- Regalar a otro cliente ----
// Nombre corto para mostrar a otro cliente: "Ana M." (nunca el correo ni el apellido completo).
export function alias(nombre) {
  const p = String(nombre || "").trim().split(/\s+/).filter(Boolean);
  if (!p.length) return "Cliente";
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  return p[1] ? `${cap(p[0])} ${p[1].charAt(0).toUpperCase()}.` : cap(p[0]);
}
const codigoEnvio = id => `REG-${String(id).slice(0, 6).toUpperCase()}`;

async function enviosDe(userId) {
  try {
    const filas = await sb(`tarjeta_envios?or=(de_user_id.eq.${userId},para_user_id.eq.${userId})&select=id,de_user_id,para_user_id,monto,bono,mensaje,estado,created_at&order=created_at.desc&limit=30`);
    const ids = [...new Set(filas.flatMap(e => [e.de_user_id, e.para_user_id]))];
    const us = ids.length ? await sb(`app_users?id=in.(${ids.join(",")})&select=id,full_name,customer_number`) : [];
    const m = new Map(us.map(u => [u.id, u]));
    const vista = e => ({ id: e.id, codigo: codigoEnvio(e.id), monto: e.monto, bono: e.bono, mensaje: e.mensaje, estado: e.estado, created_at: e.created_at,
      de: alias(m.get(e.de_user_id)?.full_name), para: alias(m.get(e.para_user_id)?.full_name), para_rm: m.get(e.para_user_id)?.customer_number || null });
    return {
      regalos_enviados: filas.filter(e => e.de_user_id === userId).map(vista),
      // Los recibidos se ven recién cuando el pago se confirmó.
      regalos_recibidos: filas.filter(e => e.para_user_id === userId && e.estado === "acreditado").map(vista),
    };
  } catch (err) {
    if (tarjetaMissing(err)) return { regalos_enviados: [], regalos_recibidos: [], envios_inactivos: true };
    throw err;
  }
}

async function buscarDestinatario(req, user, rm) {
  const n = parseInt(String(rm || "").replace(/\D/g, ""), 10);
  if (!(n > 0)) { const e = new Error("Escribí el código RM de la persona (ej. RM-0083)."); e.status = 400; throw e; }
  const u = (await sb(`app_users?customer_number=eq.${n}&select=id,full_name,customer_number`))[0];
  if (!u) { const e = new Error(`No hay ningún cliente con el código RM-${String(n).padStart(4, "0")}.`); e.status = 404; throw e; }
  if (u.id === user.id) { const e = new Error("Ese es tu propio código. Para cargarte saldo, recargá tu tarjeta."); e.status = 400; throw e; }
  return u;
}

async function destinatario(req, res, body) {
  const user = await requireAuth(req);
  const lim = limiteDestinatario(clientIp(req));
  if (lim) { res.setHeader("Retry-After", String(lim.retryAfter)); return res.status(429).json({ error: "Demasiadas búsquedas. Probá de nuevo en un rato." }); }
  const u = await buscarDestinatario(req, user, body.rm);
  res.status(200).json({ alias: alias(u.full_name), rm: u.customer_number });
}

async function regalar(req, res, body) {
  const user = await requireAuth(req);
  const lim = limiteDestinatario(clientIp(req));
  if (lim) { res.setHeader("Retry-After", String(lim.retryAfter)); return res.status(429).json({ error: "Demasiados intentos. Probá de nuevo en un rato." }); }
  const t = deLaTabla(body.monto);
  const u = await buscarDestinatario(req, user, body.rm);
  const pendientes = await sb(`tarjeta_envios?de_user_id=eq.${user.id}&estado=eq.pendiente&select=id&limit=${MAX_REGALOS_PENDIENTES}`);
  if (pendientes.length >= MAX_REGALOS_PENDIENTES) return res.status(409).json({ error: "Ya tenés varios regalos esperando el pago. Pagalos o cancelalos antes de pedir otro." });
  const e = (await sb(`tarjeta_envios`, {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ de_user_id: user.id, para_user_id: u.id, monto: t.monto, bono: t.bono, mensaje: texto(body.mensaje, 160) || null }),
  }))[0];
  res.status(200).json({ ok: true, envio: { id: e.id, codigo: codigoEnvio(e.id), monto: t.monto, bono: t.bono, para: alias(u.full_name), para_rm: u.customer_number } });
}

async function regaloCancelar(req, res, body) {
  const user = await requireAuth(req);
  if (!UUID.test(String(body.id || ""))) return res.status(400).json({ error: "Regalo inválido" });
  const r = await sb(`tarjeta_envios?id=eq.${body.id}&de_user_id=eq.${user.id}&estado=eq.pendiente&select=id`, {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ estado: "cancelado", resuelto_at: new Date().toISOString() }),
  });
  if (!r.length) return res.status(409).json({ error: "Ese regalo ya no se puede cancelar." });
  res.status(200).json({ ok: true });
}

async function resolverEnvio(req, res, body) {
  await requireAdmin(req);
  if (!UUID.test(String(body.id || ""))) return res.status(400).json({ error: "Regalo inválido" });
  const estado = body.estado === "acreditado" ? "acreditado" : body.estado === "cancelado" ? "cancelado" : null;
  if (!estado) return res.status(400).json({ error: "Estado inválido" });
  // Solo si sigue pendiente: así no se acredita dos veces.
  const e = (await sb(`tarjeta_envios?id=eq.${body.id}&estado=eq.pendiente&select=id,de_user_id,para_user_id,monto,bono,mensaje`, {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ estado, resuelto_at: new Date().toISOString() }),
  }))[0];
  if (!e) return res.status(409).json({ error: "Ese regalo ya no está pendiente." });
  const us = await sb(`app_users?id=in.(${e.de_user_id},${e.para_user_id})&select=id,full_name`);
  const de = alias(us.find(u => u.id === e.de_user_id)?.full_name), para = alias(us.find(u => u.id === e.para_user_id)?.full_name);
  const cod = codigoEnvio(e.id);
  if (estado === "cancelado") {
    await avisar(e.de_user_id, `Se canceló tu regalo ${cod}`, `El regalo de ${fmt(e.monto)} para ${para} no se completó. Si ya pagaste, escribinos por WhatsApp.`, "/tarjeta", "Ver la Tarjeta del Rey");
    return res.status(200).json({ ok: true });
  }
  let saldo = await mover(e.para_user_id, e.monto, "regalo", { nota: `Regalo de ${de} (${cod})` });
  if (e.bono) saldo = await mover(e.para_user_id, e.bono, "bono", { nota: `Premio del regalo ${cod}` });
  await avisar(e.para_user_id, `🎁 ${de} te regaló una Tarjeta del Rey de ${fmt(e.monto + e.bono)}`,
    `${e.mensaje ? `“${e.mensaje}”\n` : ""}Ya está en tu saldo${e.bono ? ` (incluye ${fmt(e.bono)} de premio)` : ""}. Tu saldo ahora: ${fmt(saldo)}.`, "/mi-cuenta", "Ver mi regalo");
  await avisar(e.de_user_id, `Tu regalo para ${para} ya llegó 🎁`, `Le acreditamos ${fmt(e.monto + e.bono)} en su Tarjeta del Rey. ¡Gracias por regalar con Rey Midas!`, "/mi-cuenta", "Ver mis regalos");
  res.status(200).json({ ok: true, para, acreditado: e.monto + e.bono });
}
