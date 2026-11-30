// Cruce entre los juegos del carrito y los cupos libres del inventario
// (datosInventario en api/purchases.js). Es la misma regla que usa la tienda
// en app.js (invTitleKey / comboInStock): si cambia una, cambiar la otra.
const EDICION = new Set(("standard standar estandar edition edicion edition deluxe ultimate digital gold " +
  "premium complete completa definitive definitiva juego del ano game of the year goty launch lanzamiento " +
  "version ps4 ps5 playstation playstation4 playstation5 y and de la el the for para cross gen bundle " +
  "exclusivo exclusive xbox series xs").split(" "));

export function invTitleKey(t) {
  return String(t ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[™®©]/g, "")
    .replace(/\bgta\b/g, "grand theft auto")
    .replace(/\bcod\b/g, "call of duty")
    .replace(/\brdr\s*2\b/g, "red dead redemption 2")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\([^)]*$/, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim().split(/\s+/).filter(w => w && !EDICION.has(w)).join(" ");
}

// Suma los cupos de los juegos del inventario que corresponden a ese título.
// El título del catálogo puede tener palabras DE MÁS que el del inventario,
// nunca de menos ("Black Ops" no es "Black Ops II").
// Xbox y PlayStation van aparte: "Mortal Kombat 1" puede estar en una cuenta
// de cada una y sus cupos no se suman (antes una secundaria PS hacía ver
// "inmediata" la secundaria Xbox).
export function cuposDe(juegos, titulo, xbox = false) {
  const key = invTitleKey(titulo);
  if (!key) return null;
  const m = new Map();
  for (const j of juegos || []) {
    const k = invTitleKey(j.juego);
    if (!k || (j.plataforma === "Xbox") !== xbox) continue;
    const p = m.get(k) || { ps4: 0, ps5: 0, xbox: 0, sec: 0, sec_ps4: 0, sec_ps5: 0 };
    for (const c of Object.keys(p)) p[c] += j[c] || 0;
    m.set(k, p);
  }
  let inv = m.get(key);
  if (!inv) for (const [k, v] of m) if (key.startsWith(k + " ")) { inv = v; break; }
  return inv || null;
}

// "inmediata" si hay cupo listo para esa modalidad y consola; si no:
// principal → "pedido" (hay que comprar la licencia), secundaria → "sin-secundaria".
// consola (opcional, la del perfil del cliente): un cliente de PS5 puede usar
// el cupo PS5 de un juego de PS4; uno de PS4 solo cupos PS4.
export function entregaDe(juegos, { title, platform, modality }, consola = "") {
  const pl = String(platform || "");
  const inv = cuposDe(juegos, title, /xbox/i.test(pl));
  const c = String(consola || "").toUpperCase();
  const xbox = /xbox/i.test(pl);
  let ps5 = pl.includes("PS5"), ps4 = pl.includes("PS4");
  if (c === "PS5" && !xbox) { ps5 = ps5 || ps4; ps4 = false; }
  else if (c === "PS4" && !xbox) { ps5 = false; }
  if (modality === "secundaria") {
    const hay = inv && (xbox ? inv.sec > 0 : (ps5 && inv.sec_ps5 > 0) || (ps4 && inv.sec_ps4 > 0) || (!ps4 && !ps5 && inv.sec > 0));
    return hay ? "inmediata" : "sin-secundaria";
  }
  const hay = inv && (xbox ? inv.xbox > 0 : (ps5 && inv.ps5 > 0) || (ps4 && inv.ps4 > 0));
  return hay ? "inmediata" : "pedido";
}

// Bundles de la web en el carrito: id "bundle:BPS005" (o Xbox "bundle:BXB001"). Solo se venden como
// principal; hay cupo si una cuenta enlazada ("Web: BPS005") tiene una
// principal libre de alguna de las consolas del ítem.
export const esBundle = item => /^bundle:/i.test(String(item?.id || ""));
export const bundleIdDe = item => String(item?.id || "").replace(/^bundle:/i, "").toUpperCase();
export function entregaItem(datos, item, consola = "") {
  if (!esBundle(item)) return entregaDe(datos?.juegos || [], item, consola);
  if (item.modality === "secundaria") return "sin-secundaria";
  const inv = datos?.bundles?.[bundleIdDe(item)];
  const c = String(consola || "").toUpperCase();
  const pl = String(item.platform || "");
  // Bundle Xbox (BXB001): cupo de Principal; un cliente de PS no lo puede usar.
  if (/xbox/i.test(pl)) return inv && inv.xbox > 0 && (c === "" || c === "XBOX") ? "inmediata" : "pedido";
  const p5 = pl.includes("PS5") && c !== "PS4", p4 = pl.includes("PS4") && c !== "PS5";
  const hay = inv && ((p5 && inv.ps5 > 0) || (p4 && inv.ps4 > 0));
  return hay ? "inmediata" : "pedido";
}
