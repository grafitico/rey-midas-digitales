// Resolver de carátulas y fichas de juego (todo en español):
//   GET /api/cover?q=<titulo>            → Nintendo Europe Solr (carátula bundles Switch)
//   GET /api/cover?psnId=<id>            → carátula desde PS Store (destacados PS4/PS5)
//   GET /api/cover?psnId=<id>&full=1     → ficha completa de PS Store (español): descripción,
//                                          distribuidora, géneros, fecha, capturas y video
//   GET /api/cover?vandal=<titulo>       → ficha de respaldo desde vandal.elespanol.com (español)
//   GET /api/cover?img=<url>             → la imagen tal cual, desde reymidascr.com: el
//                                          botón Compartir arma la ficha en un <canvas> y
//                                          Sony/Microsoft no siempre permiten leer sus
//                                          imágenes desde otra página (CORS)

import { requireAdmin, handleError, clientIp, createRateLimiter } from "./_lib.js";
import { findNintendoCover } from "./_nintendo-cover.js";

// Caché en memoria de las carátulas de Nintendo por título (?q=).
const coverCache = new Map();
const COVER_TTL_MS = 7 * 24 * 3600 * 1000;
const COVER_CACHE_MAX = 5000;

const PSN_BASE = "https://store.playstation.com/es-cr";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const coverLimit = createRateLimiter({ perMinute: 60, perHour: 600, globalPerHour: 6000 });

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=604800, stale-while-revalidate=86400");
  if (req.method === "OPTIONS") return res.status(200).end();
  // Límite por visitante: cada consulta sale a un servicio externo (hasta 12 s)
  // y en el hosting compartido muchas a la vez agotan los procesos.
  const lim = coverLimit(clientIp(req));
  if (lim) { res.setHeader("Retry-After", String(lim.retryAfter)); return res.status(429).json({ error: "Demasiadas consultas, probá en un momento." }); }

  const imgUrl = (req.query.img || "").toString();
  if (imgUrl) return proxyImagen(imgUrl, res);

  // ── Diagnóstico: estructura real del apolloState de PSN para un título ───────
  //    /api/cover?psnDebug=<titulo>  (busca el juego, abre su producto y resume)
  // Herramienta del dueño del sitio, no la usa el frontend. Al aceptar texto
  // libre, cualquiera podía usarla para esquivar la caché de la CDN (una URL
  // distinta por cada búsqueda) y disparar scrapes en vivo gratis y sin
  // límite. Detrás de sesión de administrador.
  const psnDebug = (req.query.psnDebug || "").toString().trim();
  if (psnDebug) {
    try {
      await requireAdmin(req);
      const id = await psnSearchFirstId(psnDebug);
      if (!id) return res.status(200).json({ error: "sin match en PSN", title: psnDebug });
      const r = await fetch(`${PSN_BASE}/product/${encodeURIComponent(id)}`, {
        headers: { "User-Agent": UA, "Accept-Language": "es-CR,es;q=0.9,en;q=0.8" },
      });
      const html = r.ok ? await r.text() : "";
      return res.status(200).json({ title: psnDebug, httpOk: r.ok, ...debugPsn(html, id) });
    } catch (e) {
      return res.status(200).json({ error: e.message, title: psnDebug });
    }
  }

  // ── PS Store por PSN ID: carátula o ficha completa ──────────────────────────
  const psnId = (req.query.psnId || "").toString().trim();
  if (psnId) {
    const full = req.query.full === "1" || req.query.full === "true";
    try {
      const url = `${PSN_BASE}/product/${encodeURIComponent(psnId)}`;
      const r = await fetch(url, {
        headers: {
          "User-Agent": UA,
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "es-CR,es;q=0.9,en;q=0.8",
        },
      });
      if (!r.ok) return res.status(200).json(full ? emptyFicha(psnId) : { coverUrl: "", psnId });
      const html = await r.text();
      if (req.query.debug === "1") return res.status(200).json(debugPsn(html, psnId));
      if (full) return res.status(200).json({ ...extractPsnFicha(html, psnId), source: "psn", psnId });
      return res.status(200).json({ coverUrl: extractPsnCover(html), psnId });
    } catch (e) {
      return res.status(500).json(full ? emptyFicha(psnId) : { error: e.message, coverUrl: "", psnId });
    }
  }

  // ── Vandal (respaldo de ficha en español por título) ────────────────────────
  const vandalTitle = (req.query.vandal || "").toString().trim();
  if (vandalTitle) {
    try {
      const ficha = await fetchVandalFicha(vandalTitle);
      return res.status(200).json({ ...ficha, source: "vandal" });
    } catch (e) {
      return res.status(200).json({ ...emptyFicha(""), source: "vandal", error: e.message });
    }
  }

  // ── Ficha desde el catálogo de Microsoft (descripción ES + CAPTURAS, sin cupo) ─
  //    ?xboxId=<id>      para juegos Xbox (id directo)
  //    ?xboxSearch=<q>   para cualquier juego (PS multiplataforma) buscando por título
  const xboxId = (req.query.xboxId || "").toString().trim();
  if (xboxId) {
    try { return res.status(200).json({ ...(await xboxFichaById(xboxId)), source: "xbox" }); }
    catch (e) { return res.status(200).json({ ...emptyFicha(""), source: "xbox", error: e.message }); }
  }
  const xboxSearch = (req.query.xboxSearch || "").toString().trim();
  if (xboxSearch) {
    try {
      const id = await xboxSearchFirstId(xboxSearch);
      return res.status(200).json({ ...(id ? await xboxFichaById(id) : emptyFicha("")), source: "xbox" });
    } catch (e) { return res.status(200).json({ ...emptyFicha(""), source: "xbox", error: e.message }); }
  }

  // ── Tráiler de YouTube por título (sin API key, sin configurar nada) ────────
  const ytTitle = (req.query.youtube || "").toString().trim();
  if (ytTitle) {
    try {
      const videoId = await youtubeFirstVideo(ytTitle);
      return res.status(200).json({ videoId, embedUrl: videoId ? `https://www.youtube-nocookie.com/embed/${videoId}` : "" });
    } catch (e) {
      return res.status(200).json({ videoId: "", embedUrl: "", error: e.message });
    }
  }

  // ── Portada Nintendo por título ────────────────────────────────────────────
  // Respaldo: el robot de bundles ya guarda la carátula en nintendo-bundles.json.
  // En Banahosting no hay CDN que cachee /api/*, así que cada respuesta se
  // guarda en memoria del proceso para no volver a consultar a Nintendo.
  const raw = (req.query.q || "").toString().trim().slice(0, 200);
  if (!raw) return res.status(400).json({ error: "missing q, psnId or vandal" });

  const key = raw.toLowerCase();
  const hit = coverCache.get(key);
  if (hit && Date.now() - hit.t < COVER_TTL_MS) return res.status(200).json(hit.body);

  const { failed, ...body } = await findNintendoCover(raw);
  if (!failed) {
    if (coverCache.size >= COVER_CACHE_MAX) coverCache.delete(coverCache.keys().next().value);
    coverCache.set(key, { t: Date.now(), body });
  }
  return res.status(200).json(body);
}

// ─── PSN helpers ─────────────────────────────────────────────────────────────

function extractPsnCover(html) {
  if (!html || html.length < 500) return "";
  const cache = parseApolloState(html);
  if (!cache) return "";
  return pickPsnCover(collectAllMedia(cache));
}

function pickPsnCover(media) {
  if (!media?.length) return "";
  const byRole = (role) => media.find(m => m?.role === role && m.url)?.url;
  return (
    byRole("MASTER") ||
    byRole("GAMEHUB_COVER_ART") ||
    byRole("PORTRAIT") ||
    byRole("KEY_ART") ||
    media.find(m => m && (m.type === "IMAGE" || !m.type) && m.url)?.url ||
    ""
  );
}

function emptyFicha(psnId) {
  return { coverUrl: "", description: "", publisher: "", developer: "", genres: [], released: "", screenshots: [], videoUrl: "", psnId };
}

// Ficha completa desde la página de producto de PS Store (es-cr → todo en español).
// PSN separa Product (precio/SKU) de Concept (juego: descripción larga, capturas,
// video). Escaneamos TODO el apolloState para no depender de en cuál objeto vive
// cada dato.
function extractPsnFicha(html, psnId) {
  const out = emptyFicha(psnId);
  if (!html || html.length < 500) return out;

  // Descripción en español desde el HTML server-rendered. La galería (capturas,
  // video) la carga PSN por JS y NO está en el HTML; la descripción sí suele
  // venir en el JSON-LD (SEO) o en las meta og/twitter.
  out.description = extractMetaDescription(html);

  const cache = parseApolloState(html);
  if (!cache) return out;

  // Reunir TODA la media del apolloState (de cualquier Product/Concept).
  const media = collectAllMedia(cache);
  out.coverUrl = pickPsnCover(media);

  // Capturas: rol SCREENSHOT; si ese rol no existe, imágenes que no sean
  // carátula/fondo/logo (excluimos también la portada ya elegida).
  const nonShotRoles = new Set([
    "MASTER", "GAMEHUB_COVER_ART", "PORTRAIT", "KEY_ART", "BACKGROUND",
    "BACKGROUND_LAYER_ART", "BACKGROUND_GLOBAL_NAV", "LOGO", "BUNDLE_ART",
    "STORE_DISPLAY_CLASSIFICATION", "GAME_HUB_COVER_ART",
  ]);
  let shots = media.filter(m => m.role === "SCREENSHOT" && isImage(m)).map(m => m.url);
  if (!shots.length) {
    shots = media.filter(m => isImage(m) && m.url !== out.coverUrl && !nonShotRoles.has(m.role)).map(m => m.url);
  }
  out.screenshots = [...new Set(shots)].slice(0, 6);

  // Video de preview/gameplay (preferimos un mp4 reproducible con <video>).
  out.videoUrl = pickPsnVideo(media);

  // Metadatos: buscados en cualquier objeto del cache (Product o Concept).
  out.publisher = firstField(cache, ["publisherName", "providerName", "publisher"]) || "";
  out.developer = firstField(cache, ["developerName", "developer"]) || "";
  out.genres = normalizeGenres(firstField(cache, ["localizedGenres", "genres", "genreNames"]));
  const rel = firstField(cache, ["releaseDate", "releaseDateText"]);
  out.released = rel ? String(rel).slice(0, 10) : "";

  // Descripción larga: el string de prosa más largo del cache (vive en el Concept).
  const long = longestDescription(cache);
  if (long && long.length > out.description.length) out.description = long;

  return out;
}

function parseApolloState(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]+?)<\/script>/);
  if (!m) return null;
  try { return JSON.parse(m[1])?.props?.apolloState || null; } catch { return null; }
}

function isImage(m) {
  return !!(m && m.url && (m.type === "IMAGE" || !m.type) && !/\.(mp4|webm|m3u8)(\?|$)/i.test(m.url));
}

// Reúne todos los items de media de todos los objetos del apolloState
// (resolviendo __refs y deduplicando por URL).
function collectAllMedia(cache) {
  const all = [];
  const seen = new Set();
  for (const obj of Object.values(cache)) {
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.media)) continue;
    for (const item of obj.media) {
      const m = item?.__ref ? cache[item.__ref] : item;
      if (m && m.url && !seen.has(m.url)) { seen.add(m.url); all.push(m); }
    }
  }
  return all;
}

function pickPsnVideo(media) {
  const vids = media.filter(m => m.url && (m.type === "VIDEO" || m.role === "PREVIEW" || /\.(mp4|webm)(\?|$)/i.test(m.url)));
  if (!vids.length) return "";
  return (vids.find(v => /\.mp4(\?|$)/i.test(v.url)) || vids[0]).url;
}

// Primer valor no vacío para alguno de los nombres de campo, en cualquier objeto.
function firstField(cache, names) {
  for (const obj of Object.values(cache)) {
    if (!obj || typeof obj !== "object") continue;
    for (const n of names) {
      const v = obj[n];
      if (v != null && v !== "" && !(Array.isArray(v) && !v.length)) return v;
    }
  }
  return null;
}

function normalizeGenres(g) {
  if (!g) return [];
  return [].concat(g).map(x => (typeof x === "string" ? x : x?.value || x?.name)).filter(Boolean).slice(0, 6);
}

function longestDescription(cache) {
  let best = "";
  const fields = ["longDescription", "description", "shortDescription", "conceptDescription", "localizedLongDescription"];
  for (const obj of Object.values(cache)) {
    if (!obj || typeof obj !== "object") continue;
    for (const f of fields) {
      if (typeof obj[f] === "string") {
        const clean = decodeEntities(stripTags(obj[f])).trim();
        if (clean.length > best.length) best = clean;
      }
    }
  }
  return best;
}

// Diagnóstico: resume la estructura real del apolloState de PSN para poder ajustar
// la extracción sin acceso directo a la tienda. /api/cover?psnDebug=<titulo>
function debugPsn(html, psnId) {
  const out = { psnId, htmlLen: html ? html.length : 0, hasNextData: false, typenames: {}, mediaRoles: {}, mediaTypes: {}, sampleMedia: [], descFields: {}, sampleKeys: [] };
  const ogd = html && html.match(/<meta[^>]+(?:property|name)=["']og:description["'][^>]+content=["']([^"']+)["']/i);
  out.ogDescription = ogd ? ogd[1].slice(0, 160) : "";
  const cache = parseApolloState(html || "");
  if (!cache) return out;
  out.hasNextData = true;
  out.sampleKeys = Object.keys(cache).slice(0, 40);
  for (const [k, obj] of Object.entries(cache)) {
    if (!obj || typeof obj !== "object") continue;
    const tn = obj.__typename || k.split(":")[0] || "?";
    out.typenames[tn] = (out.typenames[tn] || 0) + 1;
    if (Array.isArray(obj.media)) {
      for (const item of obj.media) {
        const m = item?.__ref ? cache[item.__ref] : item;
        if (!m) continue;
        if (m.role) out.mediaRoles[m.role] = (out.mediaRoles[m.role] || 0) + 1;
        if (m.type) out.mediaTypes[m.type] = (out.mediaTypes[m.type] || 0) + 1;
        if (out.sampleMedia.length < 10 && m.url) out.sampleMedia.push({ role: m.role || null, type: m.type || null, url: String(m.url).slice(0, 90) });
      }
    }
    for (const f of ["longDescription", "description", "shortDescription", "conceptDescription"]) {
      if (typeof obj[f] === "string") out.descFields[f] = Math.max(out.descFields[f] || 0, obj[f].length);
    }
  }
  // Descripción detectada + resumen de los bloques JSON-LD (para confirmar fuente).
  out.detectedDescription = extractMetaDescription(html).slice(0, 220);
  out.jsonLd = [];
  for (const block of (html || "").matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]+?)<\/script>/gi)) {
    try {
      const ld = JSON.parse(block[1].trim());
      const nodes = Array.isArray(ld) ? ld : (ld["@graph"] || [ld]);
      for (const n of [].concat(nodes)) {
        out.jsonLd.push({ type: n["@type"] || null, hasDesc: typeof n.description === "string", descLen: (n.description || "").length, keys: Object.keys(n || {}).slice(0, 16) });
      }
    } catch { out.jsonLd.push({ parseError: true }); }
  }
  return out;
}

// Busca un título en PSN y devuelve el primer ID de producto (para el modo debug).
async function psnSearchFirstId(title) {
  const url = `${PSN_BASE}/search/${encodeURIComponent(title)}`;
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "es-CR,es;q=0.9,en;q=0.8" } });
  if (!r.ok) return "";
  const cache = parseApolloState(await r.text());
  if (!cache) return "";
  for (const obj of Object.values(cache)) {
    if (!obj || typeof obj !== "object") continue;
    if (obj.__typename === "Product" && obj.id) return obj.id;
    if (typeof obj.id === "string" && /^[A-Z]{2}\d/.test(obj.id)) return obj.id;
  }
  return "";
}

// Descripción en español del HTML: JSON-LD (Product/VideoGame) primero —suele ser
// la descripción larga—, luego og:description / twitter:description (sin depender
// del orden de los atributos del <meta>).
function extractMetaDescription(html) {
  if (!html) return "";
  for (const block of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]+?)<\/script>/gi)) {
    try {
      const ld = JSON.parse(block[1].trim());
      const nodes = Array.isArray(ld) ? ld : (ld["@graph"] || [ld]);
      for (const n of [].concat(nodes)) {
        if (n && typeof n.description === "string" && n.description.trim().length > 20) {
          return decodeEntities(stripTags(n.description)).trim();
        }
      }
    } catch { /* sigo */ }
  }
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    if (/(?:property|name)=["'](?:og:description|twitter:description|description)["']/i.test(tag)) {
      const c = tag.match(/content=["']([^"']*)["']/i);
      if (c && c[1].trim().length > 20) return decodeEntities(c[1]).trim();
    }
  }
  return "";
}

function stripTags(s) {
  return String(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function decodeEntities(s) {
  return String(s)
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

// ─── Xbox / Microsoft Store (catálogo, gratis y sin cupo) ───────────────────────
// displaycatalog (la misma API del scraper) trae descripción en español +
// CAPTURAS (ImagePurpose=Screenshot), que PSN no expone. Sirve para juegos Xbox y
// también para juegos de PS multiplataforma (que también están en la tienda MS).

// Ficha por ID del catálogo de Microsoft.
async function xboxFichaById(id) {
  const url = `https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=${encodeURIComponent(id)}&market=MX&languages=es-MX&fieldsTemplate=Details`;
  const r = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ReyMidasDigitales/1.0)", "Accept": "application/json", "MS-CV": "ReyMidas.1" },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return emptyFicha("");
  const data = await r.json();
  return extractXboxFicha((data.Products || [])[0]);
}

// Busca un título en el autosuggest público de la Microsoft Store (clientId fijo
// que usa la propia web de MS) y devuelve el primer ProductId.
async function xboxSearchFirstId(title) {
  const url = `https://www.microsoft.com/msstoreapiprod/api/autosuggest?market=es-mx&clientId=7F27B536-CF6B-4C65-8638-A0F8CBDFCA65&sources=DCatAll-Products&query=${encodeURIComponent(title)}`;
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept": "application/json" }, signal: AbortSignal.timeout(7000) });
  if (!r.ok) return "";
  const data = await r.json();
  const suggests = [];
  for (const rs of (data.ResultSets || [])) for (const s of (rs.Suggests || [])) suggests.push(s);
  // Preferir un resultado cuyo título coincida con el buscado (evita capturas de
  // otro juego); si ninguno coincide claramente, usar el primero.
  const pick = suggests.find(s => titlesMatch(title, s.Title || "")) || suggests[0];
  const meta = (pick?.Metas || []).find(m => m.Key === "BigCatalogId" || m.Key === "ProductId");
  return meta?.Value || "";
}

function extractXboxFicha(p) {
  const out = emptyFicha("");
  if (!p) return out;
  const lp = (p.LocalizedProperties || [])[0] || {};
  out.description = decodeEntities(stripTags(lp.ProductDescription || lp.ShortDescription || lp.Description || "")).trim();
  out.developer = lp.DeveloperName || "";
  out.publisher = lp.PublisherName || "";

  const imgs = lp.Images || [];
  const abs = (u) => (u && u.startsWith("//") ? `https:${u}` : u);
  out.screenshots = imgs.filter(i => i.ImagePurpose === "Screenshot" && i.Uri).map(i => abs(i.Uri)).slice(0, 6);
  const cover = imgs.find(i => i.ImagePurpose === "Poster") || imgs.find(i => i.ImagePurpose === "BoxArt") || imgs.find(i => i.ImagePurpose === "SuperHeroArt");
  if (cover?.Uri) out.coverUrl = abs(cover.Uri);

  const cats = p.Properties?.Categories || p.Properties?.Category || [];
  out.genres = [].concat(cats).filter(Boolean).slice(0, 6);
  const rel = (p.MarketProperties || [])[0]?.OriginalReleaseDate || "";
  out.released = rel ? String(rel).slice(0, 10) : "";
  return out;
}

// ─── YouTube (tráiler sin API key) ──────────────────────────────────────────────
//
// Busca "<titulo> trailer" en YouTube y devuelve el primer videoId, scrapeando la
// página de resultados (sp=EgIQAQ%3D%3D filtra solo VIDEOS, no canales/listas).
// Sin API key ni configuración. Si YouTube cambia el HTML, degrada a "" (sin video).
async function youtubeFirstVideo(title) {
  const q = encodeURIComponent(`${title} trailer`);
  const url = `https://www.youtube.com/results?search_query=${q}&hl=es&sp=EgIQAQ%253D%253D`;
  const r = await fetch(url, {
    // La cookie CONSENT evita el muro de consentimiento que YouTube muestra a
    // requests de servidor (sin ella devolvería una página intermedia sin resultados).
    headers: { "User-Agent": UA, "Accept-Language": "es-ES,es;q=0.9", "Accept": "text/html", "Cookie": "CONSENT=YES+1" },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return "";
  const html = await r.text();
  const m = html.match(/"videoId":"([\w-]{11})"/);
  return m ? m[1] : "";
}

// ─── Vandal (respaldo de ficha en español) ─────────────────────────────────────
//
// Vandal no tiene API pública: 1) buscamos el juego, 2) probamos los primeros
// resultados, 3) usamos SOLO el que su título coincida con el buscado (evita
// matches errados), 4) extraemos descripción/capturas vía JSON-LD. NO usamos
// og:image como captura: en Vandal es una tarjeta para compartir (pixelada).
// NOTA: la URL de búsqueda puede requerir ajuste contra el sitio real.
const VANDAL_BASE = "https://vandal.elespanol.com";

async function fetchVandalFicha(title) {
  const out = emptyFicha("");
  const candidates = await findVandalPages(title);
  for (const pageUrl of candidates) {
    let html;
    try {
      const r = await fetch(pageUrl, { headers: { "User-Agent": UA, "Accept-Language": "es-ES,es;q=0.9" }, signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      html = await r.text();
    } catch { continue; }

    // Verificar que la página corresponde al juego buscado (evita "Fatekeeper"
    // y otros destacados no relacionados que el buscador pueda devolver).
    const pageTitle = (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1]
      || html.match(/<title>([^<]+)<\/title>/i)?.[1] || "");
    if (!titlesMatch(title, pageTitle)) continue;

    // JSON-LD (schema VideoGame) — única fuente confiable de capturas reales.
    for (const block of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]+?)<\/script>/gi)) {
      try {
        const ld = JSON.parse(block[1].trim());
        const node = Array.isArray(ld) ? ld.find(x => /VideoGame|Game/i.test(x["@type"] || "")) : ld;
        if (!node) continue;
        if (node.description) out.description = decodeEntities(stripTags(node.description)).trim();
        if (node.genre) out.genres = normalizeGenres(node.genre);
        if (node.publisher) out.publisher = (typeof node.publisher === "string" ? node.publisher : node.publisher?.name) || "";
        if (node.image) out.screenshots = [].concat(node.image).map(i => (typeof i === "string" ? i : i?.url)).filter(Boolean).slice(0, 6);
        if (node.datePublished) out.released = String(node.datePublished).slice(0, 10);
      } catch { /* sigo */ }
    }

    // Descripción de respaldo (texto, NO imagen) si el JSON-LD no la trajo.
    if (!out.description) {
      const ogd = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
      if (ogd) out.description = decodeEntities(ogd[1]).trim();
    }
    if (out.description || out.screenshots.length) return out; // match válido
  }
  return out;
}

// Compara el título buscado con el de la página: inclusión o ≥60% de palabras.
function titlesMatch(a, b) {
  const norm = s => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const A = norm(a), B = norm(b);
  if (!A || !B) return false;
  if (B.includes(A) || A.includes(B)) return true;
  const aw = A.split(" ").filter(w => w.length > 2);
  if (!aw.length) return false;
  const bw = new Set(B.split(" "));
  return aw.filter(w => bw.has(w)).length / aw.length >= 0.6;
}

async function findVandalPages(title) {
  const q = encodeURIComponent(title.replace(/[™®©]/g, "").trim());
  const searchUrl = `${VANDAL_BASE}/busqueda?texto=${q}`;
  try {
    const r = await fetch(searchUrl, { headers: { "User-Agent": UA, "Accept-Language": "es-ES,es;q=0.9" }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return [];
    const html = await r.text();
    // Enlaces a fichas de juego (/juegos/<algo>/<algo> o /fichas/...). Pedimos al
    // menos dos segmentos para descartar páginas de categoría (/juegos/ps5).
    const links = [...html.matchAll(/href=["'](\/(?:juegos|fichas)\/[^"'#?]+\/[^"'#?]+)["']/gi)].map(m => m[1]);
    return [...new Set(links)].slice(0, 3).map(u => (u.startsWith("http") ? u : `${VANDAL_BASE}${u}`));
  } catch { return []; }
}

// ── Proxy de carátulas para la ficha de "Compartir" ─────────────────────────
// Solo de los servidores de imágenes de las tiendas (no es un proxy abierto),
// hasta 4 MB y 12 s. La CDN de Cloudflare la guarda 7 días (Cache-Control).
const IMG_HOSTS = /^(image\.api\.playstation\.com|store-images\.s-microsoft\.com|store-images\.microsoft\.com|images-eds-ssl\.xboxlive\.com|media\.rawg\.io|images\.igdb\.com|www\.nintendo\.com|assets\.nintendo\.(com|eu)|fs-prod-cdn\.nintendo-europe\.com|img-eshop\.cdn\.nintendo\.net|sm\.ign\.com|m\.media-amazon\.com|media\.gamestop\.com)$/i;
const IMG_MAX = 4 * 1024 * 1024;
async function proxyImagen(raw, res) {
  let u;
  try { u = new URL(raw); } catch { return res.status(400).json({ error: "URL inválida" }); }
  if (u.protocol !== "https:" || !IMG_HOSTS.test(u.hostname)) return res.status(400).json({ error: "Host no permitido" });
  try {
    const r = await fetch(u, { headers: { "User-Agent": UA, Accept: "image/*" }, signal: AbortSignal.timeout(12000) });
    // Si redirigió, el destino también tiene que ser de una tienda.
    if (!IMG_HOSTS.test(new URL(r.url || u).hostname)) return res.status(400).json({ error: "Host no permitido" });
    const tipo = r.headers.get("content-type") || "";
    if (!r.ok || !/^image\//i.test(tipo)) return res.status(502).json({ error: "No se pudo traer la imagen" });
    if (Number(r.headers.get("content-length") || 0) > IMG_MAX) return res.status(413).json({ error: "Imagen demasiado grande" });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > IMG_MAX) return res.status(413).json({ error: "Imagen demasiado grande" });
    res.setHeader("Content-Type", tipo);
    res.setHeader("Cache-Control", "public, max-age=604800, s-maxage=604800");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).send(buf);
  } catch {
    return res.status(504).json({ error: "La imagen tardó demasiado" });
  }
}
