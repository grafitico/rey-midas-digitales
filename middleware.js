// Edge Middleware (Vercel): prerender para bots/crawlers (WhatsApp, Facebook,
// Google, Telegram, etc.). Corre en el runtime Edge, así que NO cuenta contra
// el límite de Serverless Functions del plan. Los humanos pasan de largo y
// reciben el SPA estático (index.html) como siempre.
//
// Para los bots inyectamos <title>, meta tags, canonical y JSON-LD en el
// index.html según la ruta, leyendo los JSON del catálogo vía fetch (archivos
// estáticos servidos por el CDN). Así los previews y el SEO funcionan aunque
// el contenido se pinte con JS en el cliente.

export const config = {
  matcher: [
    "/",
    "/producto/:path*",
    "/reserva/:path*",
    "/plataforma/:path*",
    "/bundles/:path*",
    "/ofertas",
    "/playstation-plus",
    "/game-pass",
    "/vip",
    "/reservaciones",
    "/resenas",
    "/faq",
    "/como-comprar",
    "/garantia",
    "/nosotros",
    "/terminos",
    "/privacidad",
  ],
};

const BASE = "https://reymidascr.com";

export const BOT_RE = /facebookexternalhit|facebot|WhatsApp|Twitterbot|Slackbot|Slack-ImgProxy|Discordbot|TelegramBot|LinkedInBot|Pinterest|redditbot|Googlebot|Google-InspectionTool|Storebot-Google|bingbot|DuckDuckBot|Applebot|Embedly|Iframely|vkShare|baiduspider|YandexBot|Quora Link Preview|Skype|Viber|bitlybot|flipboard|tumblr|nuzzel|outbrain/i;

// ---- Precios: espejo de CONFIG.pricing en app.js ----
const EXCHANGE = 530;
const MIN_CRC = 1000;
const TABLE = [
  [5, 1500, 1000], [10, 3500, 2000], [15, 4500, 2750], [20, 6000, 3500], [25, 7250, 4750], [30, 9500, 6000],
  [40, 15000, 7500], [50, 18000, 11000], [60, 25500, 13500], [70, 27500, 16000],
  [80, 33500, 18000],
];
// Juegos SOLO PS5 (platform === "PS5"): máx. 3 ventas (2 principales + 1
// secundaria) → piso sobre la inversión real (precio PSN con impuestos).
// Espejo de ps5Only en app.js.
const PS5_ONLY = { taxFactor: 1.04, principalPct: 0.65, secundariaPct: 0.35 };
// Xbox: solo 2 ventas por licencia (Principal y Segundo plano) y precios de
// la tienda de EE. UU. → piso sobre la inversión real para que las 2 ventas
// la recuperen con ganancia (02/12/2026). Espejo en middleware.js y api/chat.js.
const XBOX = { taxFactor: 1.04, principalPct: 0.65, secundariaPct: 0.55 };
// Principal PlayStation siempre por debajo del oficial de playstation.com.
const UNDER_OFICIAL = { highCRC: 30000, highRebaja: 5000, midCRC: 12000, midRebaja: 3500, cheapPct: 0.25 };
const roundTo500 = (n) => Math.round(n / 500) * 500;
function interpolateCRC(usd, colIdx) {
  if (!usd || usd <= 0) return 0;
  const col = (r) => r[colIdx + 1];
  const last = TABLE.length - 1;
  if (usd <= TABLE[0][0]) {
    const t = (usd - TABLE[0][0]) / (TABLE[1][0] - TABLE[0][0]);
    return Math.max(0, roundTo500(col(TABLE[0]) + t * (col(TABLE[1]) - col(TABLE[0]))));
  }
  if (usd >= TABLE[last][0]) {
    const t = (usd - TABLE[last - 1][0]) / (TABLE[last][0] - TABLE[last - 1][0]);
    return roundTo500(col(TABLE[last - 1]) + t * (col(TABLE[last]) - col(TABLE[last - 1])));
  }
  for (let i = 0; i < TABLE.length - 1; i++) {
    if (usd >= TABLE[i][0] && usd <= TABLE[i + 1][0]) {
      const t = (usd - TABLE[i][0]) / (TABLE[i + 1][0] - TABLE[i][0]);
      return roundTo500(col(TABLE[i]) + t * (col(TABLE[i + 1]) - col(TABLE[i])));
    }
  }
  return 0;
}
function ps5OnlyFloorCRC(usd, platform, pct) {
  if (String(platform).trim() !== "PS5" || !usd || usd <= 0) return 0;
  return roundTo500(usd * EXCHANGE * PS5_ONLY.taxFactor * pct);
}
function xboxFloorCRC(usd, platform, pct) {
  if (!/Xbox/i.test(String(platform)) || !usd || usd <= 0) return 0;
  return roundTo500(usd * EXCHANGE * XBOX.taxFactor * pct);
}
function officialCapCRC(usd, platform) {
  if (!/PS/i.test(platform) || !usd || usd <= 0) return Infinity;
  const oficial = usd * EXCHANGE;
  const rebaja = oficial >= UNDER_OFICIAL.highCRC ? UNDER_OFICIAL.highRebaja
    : oficial >= UNDER_OFICIAL.midCRC ? UNDER_OFICIAL.midRebaja
    : Math.max(roundTo500(oficial * UNDER_OFICIAL.cheapPct), 500);
  return Math.max(roundTo500(oficial) - rebaja, 0);
}
function principalCRC(usd, platform = "") {
  if (!usd || usd <= 0) return 0;
  const base = /PS|Xbox/i.test(platform)
    ? interpolateCRC(usd, 0)
    : Math.round(usd * EXCHANGE * 0.75);
  const floor = Math.max(ps5OnlyFloorCRC(usd, platform, PS5_ONLY.principalPct),
    xboxFloorCRC(usd, platform, XBOX.principalPct));
  const cap = officialCapCRC(usd, platform);
  return Math.max(Math.min(Math.max(base, floor), cap), MIN_CRC);
}
function formatCRC(n) {
  // Formato es-CR sin depender de Intl (datos de locale limitados en Edge).
  return "₡" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

// ---- Datos (cache por instancia del Edge) ----
let _data = null;
async function loadData(origin) {
  if (_data) return _data;
  const j = async (p) => { try { const r = await fetch(origin + p); return r.ok ? await r.json() : null; } catch { return null; } };
  const [featuredRaw, xboxRaw, coversRaw, reservasRaw, faqRaw] = await Promise.all([
    j("/featured-games.json"), j("/xbox-catalog.json"), j("/covers.json"), j("/reservaciones.json"), j("/faq.json"),
  ]);
  const featured = (featuredRaw || {}).games || [];
  const xbox = ((xboxRaw || {}).games || []).filter(g => g && !g._placeholder);
  const covers = ((coversRaw || {}).covers) || {};
  const reservas = (reservasRaw || {}).items || [];
  const faqs = (faqRaw || {}).faqs || [];

  const games = {};
  for (const g of featured) if (g && g.id) games[g.id] = { ...g, imageUrl: g.imageUrl || covers[g.id] || "" };
  for (const g of xbox) if (g && g.id) games[g.id] = g;
  const reservaMap = {};
  for (const r of reservas) if (r && r.id) reservaMap[r.id] = r;

  _data = { games, reservaMap, faqs };
  return _data;
}

// ---- Helpers HTML ----
function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
// Portadas de Sony/Microsoft/Nintendo: se sirven desde reymidascr.com
// (/api/cover?img=) en vez de su servidor. WhatsApp a veces no lograba bajar
// la imagen directo de la tienda y la vista previa salía sin foto; las de
// SEARCADE, servidas desde el propio dominio, siempre salían.
const TIENDA_IMG = /^https:\/\/(image\.api\.playstation\.com|store-images\.s-microsoft\.com|store-images\.microsoft\.com|www\.nintendo\.com|assets\.nintendo\.(com|eu))\//i;
function absImg(src) {
  if (!src) return BASE + "/assets/og-share.jpg"; // 1200×630, la que muestran grande WhatsApp y Facebook
  if (TIENDA_IMG.test(src)) return `${BASE}/api/cover?img=${encodeURIComponent(src)}`;
  return /^https?:\/\//.test(src) ? src : (BASE + src);
}
function setName(html, name, content) {
  const re = new RegExp(`(<meta name="${name}" content=")[^"]*(">)`);
  return re.test(html) ? html.replace(re, `$1${esc(content)}$2`) : html;
}
function setProp(html, prop, content) {
  const re = new RegExp(`(<meta property="${prop}" content=")[^"]*(">)`);
  return re.test(html) ? html.replace(re, `$1${esc(content)}$2`) : html;
}
export function applyMeta(html, m) {
  let out = html;
  if (m.title) {
    out = out.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(m.title)}</title>`);
    out = setProp(out, "og:title", m.title);
    out = setName(out, "twitter:title", m.title);
  }
  if (m.description) {
    out = setName(out, "description", m.description);
    out = setProp(out, "og:description", m.description);
    out = setName(out, "twitter:description", m.description);
  }
  const img = absImg(m.image);
  out = setProp(out, "og:image", img);
  out = setName(out, "twitter:image", img);
  // Medidas de la imagen: sin ellas Facebook/WhatsApp suelen no mostrarla la
  // primera vez que se comparte un enlace. Portadas de tienda: 400×400
  // (api/og.js las pide a ese tamaño); la imagen propia: 1200×630.
  const size = !m.image ? [1200, 630] : m.imageSize;
  if (size) {
    out = setProp(out, "og:image:width", String(size[0]));
    out = setProp(out, "og:image:height", String(size[1]));
  } else {
    // Medida desconocida (imagen de otro sitio): mejor no declarar una falsa.
    out = out.replace(/\s*<meta property="og:image:(width|height)" content="[^"]*">/g, "");
  }
  if (m.imageAlt || m.title) out = setProp(out, "og:image:alt", m.imageAlt || m.title);
  if (m.ogType) out = setProp(out, "og:type", m.ogType);
  const inject = [];
  if (m.url) {
    out = setProp(out, "og:url", m.url);
    inject.push(`  <link rel="canonical" href="${esc(m.url)}">`);
  }
  if (m.jsonld) {
    inject.push(`  <script type="application/ld+json">${JSON.stringify(m.jsonld).replace(/</g, "\\u003c")}</script>`);
  }
  if (inject.length) out = out.replace("</head>", inject.join("\n") + "\n</head>");
  return out;
}

const STATIC_PAGES = {
  "/ofertas": ["Ofertas y descuentos | Rey Midas Digitales", "Juegos digitales en oferta para PS5, PS4, Xbox y Switch en Costa Rica. Descuentos reales, entrega inmediata por WhatsApp."],
  "/playstation-plus": ["PlayStation Plus en Costa Rica | Rey Midas Digitales", "Membresías PlayStation Plus al mejor precio en Costa Rica. Entrega inmediata por WhatsApp."],
  "/game-pass": ["Xbox Game Pass en Costa Rica | Rey Midas Digitales", "Xbox Game Pass al mejor precio en Costa Rica. Entrega inmediata por WhatsApp."],
  "/ranking": ["🏆 Ranking de embajadores | Rey Midas Digitales", "Invitá a tus amigos, sumá puntos y ganá juegos cada mes en Rey Midas Digitales."],
  "/entrega-inmediata": ["⚡ Entrega inmediata | Rey Midas Digitales", "Juegos de PS5, PS4 y Xbox listos para entregar al instante en cuenta principal o secundaria. Costa Rica."],
  "/cofre": ["Cofre de Oro del Rey Midas | Juego gratis con tus compras", "Juntá monedas con tus compras y canjealas por juegos gratis en Rey Midas Digitales."],
  "/resenas": ["Reseñas de clientes | Rey Midas Digitales", "Lo que dicen nuestros clientes de Rey Midas Digitales."],
  "/faq": ["Preguntas frecuentes | Rey Midas Digitales", "Resolvé tus dudas sobre cómo comprar juegos digitales en Costa Rica."],
  "/como-comprar": ["Cómo comprar e instalar | Rey Midas Digitales", "Guía paso a paso para comprar e instalar tus juegos digitales en Costa Rica."],
  "/garantia": ["Garantía | Rey Midas Digitales", "Conocé la garantía de Rey Midas Digitales en tus compras de juegos digitales."],
  "/nosotros": ["Sobre nosotros | Rey Midas Digitales", "Conocé a Rey Midas Digitales, tu tienda de juegos digitales en Costa Rica."],
  "/terminos": ["Términos y condiciones | Rey Midas Digitales", "Términos y condiciones de Rey Midas Digitales."],
  "/privacidad": ["Política de privacidad | Rey Midas Digitales", "Política de privacidad de Rey Midas Digitales."],
};

export function buildMeta(pathname, data) {
  const clean = (pathname.replace(/\/+$/, "")) || "/";
  const url = BASE + (clean === "/" ? "/" : clean);
  const parts = clean.split("/").filter(Boolean).map(p => { try { return decodeURIComponent(p); } catch { return p; } });

  if (parts[0] === "producto" && parts[1]) {
    const g = data.games[parts[1]];
    if (!g) return { url };
    const principal = principalCRC(Number(g.priceUSD) || 0, g.platform || "");
    const desc = `Comprá ${g.title} para ${g.platform} en Costa Rica.${principal ? ` Desde ${formatCRC(principal)}.` : ""} Entrega inmediata por WhatsApp.`;
    const jsonld = {
      "@context": "https://schema.org",
      "@type": "Product",
      "name": g.title,
      "description": `Juego digital ${g.title} para ${g.platform}. Entrega inmediata por WhatsApp en Costa Rica.`,
      ...(g.imageUrl ? { "image": g.imageUrl } : {}),
      "brand": { "@type": "Brand", "name": String(g.platform || "").startsWith("Xbox") ? "Xbox" : "PlayStation" },
      ...(principal ? { "offers": {
        "@type": "Offer",
        "priceCurrency": "CRC",
        "price": String(principal),
        "availability": g.comingSoon ? "https://schema.org/PreOrder" : "https://schema.org/InStock",
        "seller": { "@type": "Organization", "name": "Rey Midas Digitales" },
      } } : {}),
    };
    return { title: `${g.title} — Rey Midas Digitales`, description: desc, image: g.imageUrl, url, jsonld, ogType: "product" };
  }

  if (parts[0] === "reserva" && parts[1]) {
    const r = data.reservaMap[parts[1]];
    if (!r) return { url };
    const desc = `Reservá ${r.title} para ${r.platform} en Costa Rica.${r.deposit ? ` Depósito desde ${formatCRC(r.deposit)}.` : ""} Asegurá tu copia para el día de lanzamiento.`;
    return { title: `Reservá ${r.title} — Rey Midas Digitales`, description: desc, image: r.imageUrl || "", url, ogType: "product" };
  }

  // Bundles: /ps-bundle/BPS034, /xbox-bundle/…, /bundle/… (Nintendo no: su archivo pesa 2 MB).
  if (/^(ps-bundle|xbox-bundle|bundle)$/.test(parts[0]) && parts[1]) {
    const tipo = parts[0] === "xbox-bundle" ? "xbox" : "ps";
    const b = data.bundles?.[tipo]?.[parts[1]];
    if (!b) return { url };
    const nombres = (b.games || []).map(x => String(x.name || x).trim()).filter(Boolean);
    const precio = Number(b.priceCRC_principal || b.priceCRC) || 0;
    const desc = `${nombres.length} juegos: ${nombres.slice(0, 4).join(", ")}${nombres.length > 4 ? " y más" : ""}.${precio ? ` Desde ${formatCRC(precio)}.` : ""} Entrega inmediata por WhatsApp.`;
    return { title: `${b.title || "Bundle"} — Rey Midas Digitales`, description: desc, image: b.coverUrl || "", url, ogType: "product" };
  }

  // Bundles de Nintendo Switch (/nintendo/<id>): índice chico de og-index.json.
  if (parts[0] === "nintendo" && parts[1]) {
    const b = data.nintendo?.[parts[1]];
    if (!b) return { url };
    const juegos = b.d ? `${b.n} DLC` : b.n === 1 ? "1 juego" : `${b.n} juegos`;
    const aviso = b.d ? `Solo DLC, no incluye ${b.n === 1 ? "el juego" : "los juegos"}` : "";
    const desc = `${aviso ? `⚠️ ${aviso}. ` : ""}${juegos}: ${b.j.join(", ")}${b.n > b.j.length ? " y más" : ""}. ${formatCRC(b.p)}. Cuenta de Nintendo Switch, entrega por WhatsApp.`;
    return { title: `${b.d ? "SOLO DLC" : "Bundle"} Nintendo Switch: ${b.j[0]}${b.n > 1 ? ` y ${b.n - 1} más` : ""} — Rey Midas Digitales`, description: desc, image: b.c || "", url, ogType: "product" };
  }

  if (parts[0] === "plataforma" && parts[1]) {
    const p = parts[1];
    return {
      title: `Juegos ${p} en Costa Rica | Rey Midas Digitales`,
      description: `Catálogo de juegos digitales para ${p} en Costa Rica. Cuenta principal y secundaria, entrega inmediata por WhatsApp.`,
      url,
    };
  }

  if (parts[0] === "combo") {
    const precio = Number(parts[1]) || 0;
    return {
      title: precio ? `3X1 Combo: 3 juegos por ${formatCRC(precio)} | Rey Midas Digitales` : "3X1 Combo: armá tu combo de 3 juegos | Rey Midas Digitales",
      description: precio
        ? `Elegí 3 juegos de PS5, PS4 o Xbox en cuenta principal por ${formatCRC(precio)} y envianos tu pedido por WhatsApp.`
        : "Elegí 3 juegos de PS5, PS4 o Xbox en cuenta principal por ₡5.000, ₡7.500 o ₡10.000 y envianos tu pedido por WhatsApp.",
      url,
    };
  }

  if (parts[0] === "bundles") {
    const p = parts[1] || "";
    return { title: `Bundles ${p} | Rey Midas Digitales`.replace(/\s+\|/, " |"), description: `Paquetes y combos de juegos digitales ${p} en Costa Rica. Más juegos por menos.`, url };
  }

  if (STATIC_PAGES[clean]) {
    const [title, description] = STATIC_PAGES[clean];
    const m = { title, description, url };
    if (clean === "/faq" && data.faqs.length) {
      m.jsonld = {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "mainEntity": data.faqs.map(f => ({ "@type": "Question", "name": f.q, "acceptedAnswer": { "@type": "Answer", "text": f.a } })),
      };
    }
    return m;
  }

  if (clean === "/") {
    return {
      url,
      jsonld: {
        "@context": "https://schema.org",
        "@type": "Organization",
        "name": "Rey Midas Digitales",
        "url": BASE,
        "logo": BASE + "/assets/logo.png",
        "telephone": "+50661468733",
        "areaServed": "CR",
      },
    };
  }

  return { url };
}

export default async function middleware(request) {
  const ua = request.headers.get("user-agent") || "";
  if (!BOT_RE.test(ua)) return; // humano -> continúa al SPA estático

  const url = new URL(request.url);
  try {
    const [htmlRes, data] = await Promise.all([
      fetch(url.origin + "/index.html"),
      loadData(url.origin),
    ]);
    let html = await htmlRes.text();
    const meta = buildMeta(url.pathname, data);
    if (meta) html = applyMeta(html, meta);
    return new Response(html, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=300, s-maxage=3600",
        "x-prerender": "1",
      },
    });
  } catch {
    return; // ante cualquier fallo, servir el SPA normal
  }
}
