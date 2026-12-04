// ⚡ Entrega automática de la Tarjeta del Rey.
// Si un pedido se pagó COMPLETO con saldo (ya verificado al recargar) y un
// juego tiene cupo listo, la venta se carga sola, igual que desde Admin
// (crearVentaInterna: contraseña, 2 códigos de la bóveda, Cofre y ranking), y
// el cliente la ve en Mis compras. Solo con el interruptor encendido
// (tienda_ajustes.entrega_auto, migrations/add_entrega_auto.sql).
//
// Se entrega solo si:
//  - el precio pagado es al menos el que calcula el servidor (api/chat.js);
//  - la consola del perfil del cliente es una de las del juego y hay cupo de
//    esa consola (PS4/PS5/Xbox; la secundaria, después de las principales);
//  - al cargarla, la cuenta no se pasa de su tope (si otra compra ganó el
//    último cupo en el mismo instante, se deshace y queda como pedido).
// Lo que no se entrega solo queda pendiente para el dueño, como antes.
import { sb } from "./_lib.js";
import { cuentasConCupo, crearVentaInterna, deshacerVentaInterna } from "./purchases.js";
import { famDe } from "./_codigos.js";
import { invTitleKey, esBundle, bundleIdDe } from "./_inventario.js";
import { juegoPorId, bundlePorId } from "./og.js";
import { principalCRC, secundariaCRC } from "./chat.js";

export function ajustesMissing(err) {
  const t = `${err?.message || ""} ${err?.data?.message || ""} ${err?.data?.code || ""}`;
  return /tienda_ajustes/i.test(t) && /does not exist|could not find|PGRST20[0-9]|42P01/i.test(t);
}

// null = falta la migración.
export async function entregaAutoActiva() {
  try {
    const r = await sb(`tienda_ajustes?clave=eq.entrega_auto&select=valor`);
    return r[0]?.valor === true;
  } catch (err) {
    if (ajustesMissing(err)) return null;
    throw err;
  }
}
export async function cambiarEntregaAuto(activa) {
  await sb(`tienda_ajustes`, {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({ clave: "entrega_auto", valor: !!activa, updated_at: new Date().toISOString() }),
  });
}

// Precio que la tienda cobra por ese juego y modalidad (null = no se puede saber).
export function precioEsperado(item) {
  if (esBundle(item)) {
    if (item.modality !== "principal") return null; // los bundles se venden solo como principal
    const b = bundlePorId(bundleIdDe(item));
    const p = b ? Number(b.priceCRC_principal ?? b.priceCRC) : 0;
    return p > 0 ? p : null;
  }
  const g = juegoPorId(item.id);
  if (!g || !(g.priceUSD > 0) || g.comingSoon) return null;
  return item.modality === "secundaria" ? secundariaCRC(g.priceUSD, g.platform) : principalCRC(g.priceUSD, g.platform);
}

function cuentaDelJuego(cuenta, item) {
  // Bundle de la web: la cuenta enlazada con "Web: BPS005" en sus notas.
  if (esBundle(item)) return !!cuenta.bundleId && cuenta.bundleId === bundleIdDe(item);
  if (cuenta.bundleId) return false; // una cuenta de bundle no se vende como juego suelto
  const xbox = /xbox/i.test(item.platform || "");
  if (xbox !== (cuenta.fam === "Xbox")) return false;
  // Nombre EXACTO (sin palabras de edición). La tienda, para mostrar ⚡, acepta
  // que el carrito tenga palabras de más ("Need for Speed Payback" ↔ "Need for
  // Speed"), pero entregar solo con esa regla daría el juego equivocado.
  const key = invTitleKey(item.title);
  if (!key) return false;
  // El año entre paréntesis distingue juegos distintos que la clave junta:
  // "Resident Evil 4 (2005)" ≠ "Resident Evil 4" (el remake).
  const anio = anioDe(item.title);
  return (cuenta.juegos || [cuenta.juego]).some(j => invTitleKey(j) === key && anioDe(j) === anio);
}

// 🔥 Remate (04/12/2026): a una cuenta a la que solo le queda la secundaria,
// la tienda se la vende a la secundaria normal − REMATE_PCT (misma cuenta que
// remateCRC en app.js). Se acepta ese precio solo si la cuenta elegida ya no
// tiene ninguna principal libre.
export const REMATE_PCT = 0.10;
export function remateDe(secNormal) {
  if (!(secNormal > 0)) return 0;
  return Math.max(Math.floor(secNormal * (1 - REMATE_PCT) / 100) * 100, Math.min(secNormal, 1000));
}
export function cuentaEnRemate(cuenta, item) {
  const l = cuenta.libres || {};
  if (/xbox/i.test(item.platform || "")) return !(l.xbox > 0);
  const pl = String(item.platform || "");
  return !((pl.includes("PS4") ? l.ps4 || 0 : 0) + (l.ps5 || 0));
}

const anioDe = t => (String(t || "").match(/\((19|20)\d{2}\)/) || [""])[0];

// Cupo a usar según la consola del cliente: { platform, modality } o null.
export function cupoPara(cuenta, item, consola) {
  const l = cuenta.libres || {};
  const pl = String(item.platform || "");
  const c = String(consola || "").toUpperCase();
  if (/xbox/i.test(pl)) {
    if (c !== "XBOX") return null;
    if (item.modality === "secundaria") return l.sec > 0 ? { platform: "Xbox", modality: "secundaria" } : null;
    return l.xbox > 0 ? { platform: "Xbox", modality: "principal" } : null;
  }
  // Un juego de PS4 también se juega en PS5: al cliente de PS5 se le da el
  // cupo PS5 de la cuenta. Al de PS4 solo le sirven juegos que digan PS4.
  if (c !== "PS5" && c !== "PS4") return null;
  if (c === "PS5" ? !(pl.includes("PS5") || pl.includes("PS4")) : !pl.includes("PS4")) return null;
  if (item.modality === "secundaria") return (c === "PS5" ? l.sec_ps5 : l.sec_ps4) > 0 ? { platform: c, modality: "secundaria" } : null;
  return (c === "PS5" ? l.ps5 : l.ps4) > 0 ? { platform: c, modality: "principal" } : null;
}

// ¿Esta venta quedó de más? Recuento con las ventas reales de la cuenta,
// después de cargarla. Si dos compras tomaron el último cupo en el mismo
// instante, gana la que se cargó primero (orden por fecha y id: las dos
// llegan a la misma respuesta) y la otra se deshace.
async function ventaSobra(correo, tipo, ventaId) {
  const pat = encodeURIComponent("*" + String(correo).trim().toLowerCase().replace(/[\\%_]/g, m => "\\" + m) + "*");
  let ventas = (await sb(`purchases?account_email=ilike.${pat}&select=id,account_email,platform,modality,created_at&limit=200`))
    .filter(v => String(v.account_email || "").trim().toLowerCase() === String(correo).trim().toLowerCase());
  const clase = v => {
    const mod = String(v.modality || "").toLowerCase(), plat = String(v.platform || "");
    if (mod === "individual" || mod === "bundle") return "full";
    if (mod.startsWith("secund")) return "sec";
    return /xbox/i.test(plat) ? "xbox" : /ps5/i.test(plat) ? "ps5" : /ps4/i.test(plat) ? "ps4" : "otra";
  };
  const mia = ventas.find(v => v.id === ventaId);
  if (!mia) return true;
  // Solo las ventas de la misma cuenta (correo + plataforma).
  ventas = ventas.filter(v => famDe(v.platform) === famDe(mia.platform));
  if (ventas.some(v => clase(v) === "full")) return true;
  const tope = { sec: 1, xbox: 1, ps5: 2, ps4: tipo === "ps5only" ? 0 : 2 }[clase(mia)] ?? 0;
  const misma = ventas.filter(v => clase(v) === clase(mia))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
  return misma.findIndex(v => v.id === ventaId) >= tope;
}

// Intenta entregar los ítems ⚡ de un pedido. Anota en cada ítem `auto`
// ({ ok: true, venta, platform, modality } o { ok: false, motivo }).
export async function entregarAuto(cliente, items, codigoPedido) {
  for (const item of items) {
    // No se mira la etiqueta ⚡/🕐 (sale de un inventario guardado hasta 10
    // min): se busca cupo con el inventario recién calculado.
    if (item.entrega === "sin-secundaria") continue;
    try {
      const esperado = precioEsperado(item);
      // Precio de remate: vale solo para una secundaria y en una cuenta sin principales libres.
      const remate = esperado != null && item.priceCRC < esperado && item.modality === "secundaria" &&
        !esBundle(item) && item.priceCRC >= remateDe(esperado);
      if (esperado == null || (item.priceCRC < esperado && !remate)) { item.auto = { ok: false, motivo: "precio" }; continue; }
      const cuentas = await cuentasConCupo();
      let elegido = null;
      for (const cu of cuentas) {
        if (!cuentaDelJuego(cu, item)) continue;
        if (remate && !cuentaEnRemate(cu, item)) continue;
        const cupo = cupoPara(cu, item, cliente.console);
        if (cupo) { elegido = { cuenta: cu, cupo }; break; }
      }
      if (!elegido) {
        const hayCuenta = cuentas.some(cu => cuentaDelJuego(cu, item));
        const hayRemate = !remate || cuentas.some(cu => cuentaDelJuego(cu, item) && cuentaEnRemate(cu, item));
        item.auto = { ok: false, motivo: !hayCuenta ? "sin-cupo" : !hayRemate ? "precio" : !cliente.console ? "sin-consola" : "consola" };
        continue;
      }
      const { cuenta, cupo } = elegido;
      const bundle = esBundle(item) ? bundlePorId(bundleIdDe(item)) : null;
      const venta = await crearVentaInterna({ id: cliente.id, customer_number: cliente.customer_number }, {
        account_email: cuenta.correo, platform: cupo.platform, modality: cupo.modality,
        game_name: bundle ? (bundle.title || `Bundle ${bundle.id}`) : (cuenta.juego || item.title), amount: item.priceCRC,
        ...(bundle?.games?.length ? { games: bundle.games.map(g => g.name || g).join("\n") } : {}),
        notes: `⚡ Entrega automática · Tarjeta del Rey · pedido ${codigoPedido} · ${item.title}`,
      });
      if (await ventaSobra(cuenta.correo, cuenta.tipo, venta.id)) {
        await deshacerVentaInterna(venta.id);
        item.auto = { ok: false, motivo: "cupo-ganado" };
        continue;
      }
      item.auto = { ok: true, venta: venta.id, platform: cupo.platform, modality: cupo.modality, juego: cuenta.juego || item.title };
    } catch (err) {
      console.error("[entrega-auto]", item.title, err.message);
      item.auto = { ok: false, motivo: "error" };
    }
  }
  return items;
}

// Devuelve los ítems marcados como deshechos; `items.borradas` dice cuántas
// ventas se borraron de verdad (para que el panel lo muestre).
export async function deshacerEntregas(items) {
  let borradas = 0;
  for (const i of items || []) if (i.auto?.ok && i.auto.venta) {
    if (await deshacerVentaInterna(i.auto.venta)) borradas++;
    else console.error("[entrega-auto] deshacer: la venta", i.auto.venta, "ya no existía");
    i.auto = { ...i.auto, ok: false, deshecha: true };
  }
  Object.defineProperty(items || [], "borradas", { value: borradas, enumerable: false });
  return items;
}
