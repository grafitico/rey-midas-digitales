// Ranking de embajadores (migrations/add_ranking.sql): reglas y registro de
// puntos. Lo usan api/ranking.js (visitas, tabla, panel), api/auth.js
// (registro de un invitado) y api/purchases.js (compra de un invitado).
import crypto from "crypto";
import { sb, sbAll } from "./_lib.js";

export const PUNTOS = { visita: 1, registro: 10, compra: 50 };
export const TOPE_VISITAS_DIA = 30;      // puntos por visitas que un embajador suma por día
// Requisitos de cada premio (01/12/2026): en noviembre se ganaba con 30
// puntos sin ninguna venta, así que desde diciembre cada lugar pide puntos,
// invitados registrados y ventas a invitados en el mes:
//   1.º 100 pts + 3 ventas · 2.º 90 pts + 3 registros + 2 ventas · 3.º 50 pts + 3 registros + 1 venta
// Noviembre 2026 y antes se cierran con las reglas que estaban publicadas (30 pts).
const REGLAS_NUEVAS_DESDE = "2026-12";
export function reglasDe(mes) {
  if (String(mes) >= REGLAS_NUEVAS_DESDE) return { lugares: [
    { minimo: 100, registros: 0, compras: 3 },
    { minimo: 90, registros: 3, compras: 2 },
    { minimo: 50, registros: 3, compras: 1 },
  ] };
  return { lugares: [0, 1, 2].map(() => ({ minimo: 30, registros: 0, compras: 0 })) };
}
// Registros que no cuentan (desde diciembre 2026): de un mismo embajador,
// solo vale el PRIMER invitado de cada conexión (prefijo de IP de la huella),
// y no vale un invitado que se llama igual que otro anterior o que el propio
// embajador. Se mira toda la historia del embajador, no solo el mes. Se
// calcula al sumar (no al registrarse) porque con Google el nombre llega
// después, en "completar datos".
export const filtraRegistros = mes => String(mes) >= REGLAS_NUEVAS_DESDE;
export const normNombre = n => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[^a-zñ ]/g, " ").replace(/\s+/g, " ").trim();
// registros: los de UN embajador (cualquier mes). → Map(id del evento → motivo)
export function registrosQueNoCuentan(registros, nombreDe, nombreEmbajador) {
  const out = new Map(), ips = new Map(), noms = new Map();
  const ne = normNombre(nombreEmbajador);
  if (ne.length >= 5) noms.set(ne, "el embajador");
  for (const r of [...registros].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    const ip = r.visitante ? String(r.visitante).slice(0, 16) : "";
    const nombre = nombreDe(r.user_id) || "";
    const nom = normNombre(nombre);
    const quien = nombre || "otro invitado";
    if (ip && ips.has(ip)) out.set(r.id, `misma conexión que ${ips.get(ip)}`);
    else if (nom.length >= 5 && noms.has(nom)) out.set(r.id, `se llama igual que ${noms.get(nom)}`);
    if (ip && !ips.has(ip)) ips.set(ip, quien);
    if (nom.length >= 5 && !noms.has(nom)) noms.set(nom, quien);
  }
  return out;
}
const trozos = (l, n) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n));
// Para los registros de un mes (de uno o varios embajadores): cuáles no
// cuentan, mirando también los registros de meses anteriores.
export async function registrosInvalidos(mes, regsMes) {
  if (!regsMes.length) return new Map();
  const refs = [...new Set(regsMes.map(r => r.ref_user_id))];
  const previos = [];
  for (const t of trozos(refs, 50)) {
    previos.push(...await sbAll(`ranking_eventos?tipo=eq.registro&anulado=eq.false&mes=lt.${mes}&ref_user_id=in.(${t.join(",")})&select=id,ref_user_id,user_id,visitante,created_at&limit=100000`));
  }
  const todos = [...previos, ...regsMes];
  const ids = [...new Set([...refs, ...todos.map(r => r.user_id).filter(Boolean)])];
  const nombre = new Map();
  for (const t of trozos(ids, 100)) for (const u of await sb(`app_users?id=in.(${t.join(",")})&select=id,full_name`)) nombre.set(u.id, u.full_name || "");
  const delMes = new Set(regsMes.map(r => r.id));
  const out = new Map();
  for (const ref of refs) {
    const m = registrosQueNoCuentan(todos.filter(r => r.ref_user_id === ref), id => nombre.get(id), nombre.get(ref));
    for (const [id, motivo] of m) if (delMes.has(id)) out.set(id, motivo);
  }
  return out;
}

export const cumple = (f, req) => f.puntos >= req.minimo && (f.registro || 0) >= req.registros && (f.compra || 0) >= req.compras;
// Premios del mes: cada lugar, en orden, es para el de más puntos (filas ya
// ordenadas) que cumple sus requisitos y no ganó un lugar mejor. Un lugar sin
// nadie que cumpla queda desierto. → [{ lugar: 1..3, fila }]
export function ganadoresDe(filas, reglas) {
  const usados = new Set(), out = [];
  reglas.lugares.forEach((req, i) => {
    const f = filas.find(x => !usados.has(x.id) && cumple(x, req));
    if (f) { usados.add(f.id); out.push({ lugar: i + 1, fila: f }); }
  });
  return out;
}
export const NIVELES = [
  { nombre: "Rey Midas", desde: 300 },
  { nombre: "Oro", desde: 150 },
  { nombre: "Plata", desde: 50 },
  { nombre: "Bronce", desde: 10 },
];
export const PREMIOS = [
  "Un bundle a elegir de la lista de Bundles",
  "Un juego a elegir de Entrega inmediata",
  "1 mes de TV por streaming",
];

export function nivelDe(puntos) {
  return NIVELES.find(n => puntos >= n.desde)?.nombre || "Recluta";
}

// Mes del ranking en hora de Costa Rica (UTC−6): "2026-11".
export function mesDe(fecha = new Date()) {
  const d = new Date(new Date(fecha).getTime() - 6 * 3600 * 1000);
  return d.toISOString().slice(0, 7);
}

// "RM-0083", "rm0083", "83" → 83
export function numeroDeCodigo(codigo) {
  const n = parseInt(String(codigo || "").replace(/^\s*rm[-\s]*/i, "").replace(/\D/g, ""), 10);
  return n > 0 && n < 10000000 ? n : 0;
}
export function codigoDe(n) {
  return n ? `RM${String(n).padStart(4, "0")}` : "";
}

// La tabla todavía no existe (migración sin correr): el resto del sitio sigue.
export function rankingMissing(err) {
  const t = `${err?.message || ""} ${err?.data?.message || ""} ${err?.data?.code || ""}`;
  return /ranking_eventos|referido_por/i.test(t) && /does not exist|could not find|PGRST20[45]|42P01|42703/i.test(t);
}

export async function usuarioPorCodigo(codigo) {
  const n = numeroDeCodigo(codigo);
  if (!n) return null;
  return (await sb(`app_users?customer_number=eq.${n}&select=id,customer_number,full_name`))[0] || null;
}

// Huella anónima de quien abre el enlace: no se guarda la IP. Son 32
// caracteres: los primeros 16 salen SOLO de la IP (huellaIp) y los otros 16 de
// IP + dispositivo. El dispositivo (vid) lo manda el navegador y se puede
// inventar: por eso los topes por persona se cuentan con el prefijo de la IP.
const sal = () => process.env.AUTH_SECRET || process.env.ACCOUNT_SECRET || "rey-midas";
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
export function huellaIp(ip) {
  return sha(`${sal()}|ip|${ip}`).slice(0, 16);
}
export function huella(ip, dispositivo) {
  return huellaIp(ip) + sha(`${sal()}|${ip}|${dispositivo || ""}`).slice(0, 16);
}

// Puntos que una misma conexión (IP) le puede dar a un embajador: visitas en
// 24 h y registros en el mes. En Costa Rica muchas casas y celulares comparten
// IP, así que no es 1; pero un script desde una sola IP ya no llena el ranking.
export const VISITAS_POR_IP_DIA = 3;
export const REGISTROS_POR_IP_MES = 2;

// Un cliente nuevo se registró con el código (o el enlace) de otro: +10 al que
// invitó. Nunca rompe el registro: ante cualquier problema, se omite.
// ip: la del que se registra. Desde una misma IP, solo REGISTROS_POR_IP_MES
// registros por mes suman para el mismo embajador (cuentas falsas en serie);
// el invitado queda igual enlazado, así su compra sí suma +50.
export async function registrarInvitado(nuevo, codigo, ip = "") {
  try {
    const ref = await usuarioPorCodigo(codigo);
    if (!ref || ref.id === nuevo.id) return false;
    await sb(`app_users?id=eq.${nuevo.id}`, { method: "PATCH", body: JSON.stringify({ referido_por: ref.id }) });
    const mes = mesDe();
    const visitante = ip ? huella(ip, "registro") : null;
    if (visitante) {
      const previos = await sb(`ranking_eventos?ref_user_id=eq.${ref.id}&tipo=eq.registro&mes=eq.${mes}&visitante=like.${huellaIp(ip)}*&select=id&limit=${REGISTROS_POR_IP_MES}`);
      if (previos.length >= REGISTROS_POR_IP_MES) return false;
    }
    await sb(`ranking_eventos`, { method: "POST", body: JSON.stringify({
      ref_user_id: ref.id, tipo: "registro", puntos: PUNTOS.registro, mes, user_id: nuevo.id, visitante,
    }) });
    return true;
  } catch (err) {
    if (!rankingMissing(err) && err?.data?.code !== "23505") console.error("[ranking] registro:", err.message);
    return false;
  }
}

// Venta a un cliente invitado: +50 al que lo invitó (una vez por venta). Los
// canjes del Cofre de Oro no cuentan. Nunca rompe la venta.
export async function registrarCompra({ purchaseId, userId, esCanje }) {
  if (!purchaseId || !userId || esCanje) return false;
  try {
    const u = (await sb(`app_users?id=eq.${userId}&select=id,referido_por`))[0];
    if (!u?.referido_por || u.referido_por === userId) return false;
    await sb(`ranking_eventos`, { method: "POST", body: JSON.stringify({
      ref_user_id: u.referido_por, tipo: "compra", puntos: PUNTOS.compra, mes: mesDe(), user_id: userId, purchase_id: purchaseId,
    }) });
    return true;
  } catch (err) {
    if (!rankingMissing(err) && err?.data?.code !== "23505") console.error("[ranking] compra:", err.message);
    return false;
  }
}

// ===== Revisión de un embajador (Admin → 🏆 Ranking → 🔍 Revisar) =====
// Arma el detalle de un mes a partir de sus eventos, sus invitados y las
// compras de esos invitados, y marca lo que parece trampa. No guarda nada.
// Las conexiones se muestran como "A", "B"… (prefijo de IP de la huella):
// nunca se ve la IP. Una misma conexión puede ser una casa o un celular
// compartido, por eso son alertas para revisar, no anulaciones automáticas.
const DIA_CR = iso => new Date(new Date(iso).getTime() - 6 * 3600 * 1000).toISOString().slice(0, 10);
const baseCorreo = e => String(e || "").toLowerCase().split("@")[0].replace(/[\d._+-]/g, "");
const soloDigitos = t => String(t || "").replace(/\D/g, "").slice(-8);
export function analizarEmbajador({ ref, eventos, usuarios, compras, mes, noCuentan = new Map() }) {
  // Registros que no cuentan (misma conexión o mismo nombre): desde diciembre
  // se descuentan; en meses anteriores solo se avisa.
  const fuera = filtraRegistros(mes) ? noCuentan : new Map();
  const conexiones = new Map(); // prefijo de IP → letra
  const letra = v => {
    if (!v) return "";
    const k = String(v).slice(0, 16);
    if (!conexiones.has(k)) {
      const i = conexiones.size;
      conexiones.set(k, i < 26 ? String.fromCharCode(65 + i) : `Z${i - 25}`);
    }
    return conexiones.get(k);
  };
  const ev = [...eventos].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  ev.forEach(e => letra(e.visitante));
  const vigentes = ev.filter(e => !e.anulado && !fuera.has(e.id));
  const puntos = vigentes.reduce((s, e) => s + (e.puntos || 0), 0);
  const anulados = ev.filter(e => e.anulado).reduce((s, e) => s + (e.puntos || 0), 0);

  const visitas = ev.filter(e => e.tipo === "visita");
  const regs = ev.filter(e => e.tipo === "registro");
  const comps = ev.filter(e => e.tipo === "compra");

  const porDiaMap = new Map();
  for (const v of visitas) {
    const d = DIA_CR(v.created_at);
    const x = porDiaMap.get(d) || { dia: d, visitas: 0, conexiones: new Set(), anuladas: 0 };
    x.visitas++; x.conexiones.add(letra(v.visitante)); if (v.anulado) x.anuladas++;
    porDiaMap.set(d, x);
  }
  const porDia = [...porDiaMap.values()].map(x => ({ dia: x.dia, visitas: x.visitas, conexiones: x.conexiones.size, anuladas: x.anuladas }));

  const porConexion = new Map();
  for (const e of ev) {
    const l = letra(e.visitante);
    if (!l) continue;
    const x = porConexion.get(l) || { conexion: l, visitas: 0, registros: 0, dias: new Set(), personas: new Set() };
    if (e.tipo === "visita") { x.visitas++; x.dias.add(DIA_CR(e.created_at)); x.personas.add(e.visitante); }
    if (e.tipo === "registro") x.registros++;
    porConexion.set(l, x);
  }
  const conex = [...porConexion.values()]
    .map(x => ({ conexion: x.conexion, visitas: x.visitas, registros: x.registros, dias: x.dias.size, dispositivos: x.personas.size }))
    .sort((a, b) => b.visitas + b.registros * 10 - (a.visitas + a.registros * 10));

  const rutasMap = new Map();
  for (const v of visitas) { const r = v.ruta || "/"; rutasMap.set(r, (rutasMap.get(r) || 0) + 1); }
  const rutas = [...rutasMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([ruta, n]) => ({ ruta, n }));

  const userMap = new Map(usuarios.map(u => [u.id, u]));
  const comprasDe = new Map();
  for (const c of compras) { const l = comprasDe.get(c.user_id) || []; l.push(c); comprasDe.set(c.user_id, l); }
  const regDe = new Map(regs.map(r => [r.user_id, r]));
  const ids = [...new Set([...regs.map(r => r.user_id), ...usuarios.filter(u => u.referido_por === ref.id).map(u => u.id)])].filter(Boolean);
  const invitados = ids.map(id => {
    const u = userMap.get(id) || {};
    const r = regDe.get(id);
    const cs = comprasDe.get(id) || [];
    return {
      id, nombre: u.full_name || "", codigo: codigoDe(u.customer_number), email: u.email || "",
      telefono: u.phone || "", consola: u.console || "", registrado: u.created_at || r?.created_at || "",
      conexion: r ? letra(r.visitante) : "", puntos: r && !r.anulado && !fuera.has(r.id) ? r.puntos : 0,
      sin_puntos: !r ? "Se registró con su enlace pero no sumó (tope por conexión o de otro mes)" : r.anulado ? "Anulado"
        : noCuentan.has(r.id) ? `${fuera.has(r.id) ? "No cuenta" : "Con la regla de diciembre no contaría"}: ${noCuentan.get(r.id)}` : "",
      compras: cs.length, monto: cs.reduce((s, c) => s + (Number(c.amount) || 0), 0),
    };
  }).sort((a, b) => String(a.registrado).localeCompare(String(b.registrado)));

  const alertas = [];
  const aviso = (nivel, texto) => alertas.push({ nivel, texto });
  if (noCuentan.size) aviso(fuera.size ? "alta" : "media", fuera.size
    ? `${noCuentan.size} ${noCuentan.size === 1 ? "registro no cuenta" : "registros no cuentan"} (misma conexión que otro invitado o mismo nombre): no suman puntos ni registros.`
    : `${noCuentan.size} ${noCuentan.size === 1 ? "registro no contaría" : "registros no contarían"} con la regla de diciembre (misma conexión o mismo nombre). Este mes se contó; si querés, anulalos.`);
  // Registros desde una misma conexión.
  const regPorCon = new Map();
  for (const r of regs) { const l = letra(r.visitante); if (l) regPorCon.set(l, (regPorCon.get(l) || 0) + 1); }
  for (const [l, n] of regPorCon) if (n >= 2) aviso("alta", `${n} invitados se registraron desde la misma conexión (${l}). Puede ser una familia, o cuentas hechas por la misma persona.`);
  // Registros seguidos.
  const ordenados = invitados.filter(i => i.registrado).map(i => ({ ...i, t: new Date(i.registrado).getTime() }));
  for (let i = 1; i < ordenados.length; i++) {
    const min = (ordenados[i].t - ordenados[i - 1].t) / 60000;
    if (min >= 0 && min < 15) aviso("media", `${ordenados[i - 1].nombre || ordenados[i - 1].email} y ${ordenados[i].nombre || ordenados[i].email} se registraron con ${Math.round(min)} min de diferencia.`);
  }
  // Correos o teléfonos parecidos entre invitados o con el embajador.
  const personas = [{ nombre: `${ref.full_name || "el embajador"} (embajador)`, email: ref.email, telefono: ref.phone }, ...invitados];
  for (let i = 0; i < personas.length; i++) for (let j = i + 1; j < personas.length; j++) {
    const a = personas[i], b = personas[j];
    const ta = soloDigitos(a.telefono), tb = soloDigitos(b.telefono);
    if (ta.length >= 8 && ta === tb) aviso("alta", `${a.nombre || a.email} y ${b.nombre || b.email} tienen el mismo teléfono.`);
    const ca = baseCorreo(a.email), cb = baseCorreo(b.email);
    if (ca.length >= 4 && ca === cb) aviso("alta", `Correos casi iguales: ${a.email} y ${b.email}.`);
  }
  // Invitados que nunca compraron ni completaron sus datos.
  const sinNada = invitados.filter(i => !i.compras && !i.telefono);
  if (sinNada.length) aviso("media", `${sinNada.length} ${sinNada.length === 1 ? "invitado no tiene" : "invitados no tienen"} teléfono ni compras.`);
  const sinCompra = invitados.filter(i => !i.compras);
  if (invitados.length && sinCompra.length === invitados.length) aviso("baja", "Ningún invitado ha comprado todavía (lo normal en un registro real es que compre en algún momento).");
  // Visitas concentradas.
  const top = conex[0];
  if (visitas.length >= 5 && top && top.visitas / visitas.length > 0.4) aviso("media", `El ${Math.round(top.visitas / visitas.length * 100)}% de las visitas vienen de una sola conexión (${top.conexion}).`);
  const diasTope = porDia.filter(d => d.visitas >= TOPE_VISITAS_DIA);
  if (diasTope.length) aviso("media", `${diasTope.length} ${diasTope.length === 1 ? "día llegó" : "días llegaron"} al tope de ${TOPE_VISITAS_DIA} visitas.`);
  if (anulados) aviso("baja", `Ya hay ${anulados} puntos anulados este mes.`);
  if (!alertas.length) aviso("ok", "No se ve nada raro: visitas repartidas, registros desde conexiones distintas y sin datos repetidos.");

  return {
    mes,
    embajador: { nombre: ref.full_name || "", codigo: codigoDe(ref.customer_number), email: ref.email || "", telefono: ref.phone || "", desde: ref.created_at || "" },
    resumen: {
      puntos, anulados, visitas: visitas.length, visitas_puntos: visitas.filter(v => !v.anulado).length,
      registros: regs.length, compras: comps.length, conexiones: conexiones.size,
      requisitos: (() => {
        const f = { puntos, registro: regs.filter(x => !x.anulado && !fuera.has(x.id)).length, compra: comps.filter(x => !x.anulado).length };
        const lugares = reglasDe(mes).lugares;
        return { lugares, registros_validos: f.registro, compras_validas: f.compra, mejor_lugar: lugares.findIndex(req => cumple(f, req)) + 1 || null };
      })(),
      puntos_por: { visitas: vigentes.filter(e => e.tipo === "visita").reduce((s, e) => s + e.puntos, 0), registros: vigentes.filter(e => e.tipo === "registro").reduce((s, e) => s + e.puntos, 0), compras: vigentes.filter(e => e.tipo === "compra").reduce((s, e) => s + e.puntos, 0) },
    },
    alertas, invitados, por_dia: porDia, conexiones: conex, rutas,
  };
}
