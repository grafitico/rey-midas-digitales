// Scraper del preview público de un canal de Telegram.
//
// Telegram expone los mensajes de cualquier canal PÚBLICO en
// https://t.me/s/<channel>. Es HTML estático, no requiere login, bot ni
// session. Para traer mensajes viejos paginamos con ?before=<id>, que
// devuelve los ~20 mensajes inmediatamente más viejos que ese id.
//
// Este script corre desde GitHub Actions, pagina hacia atrás hasta
// llegar a SINCE_DATE (default 2026-05-25), parsea cada mensaje en uno
// o varios bundles, y commitea todo de una sola pasada al JSON
// nintendo-bundles.json usando el GITHUB_TOKEN built-in del runner.

import { pathToFileURL } from "url";
import { findNintendoCover, esSoloDlc, nombreLimpio } from "../api/_nintendo-cover.js";

const CHANNEL = process.env.TG_CHANNEL || "swichtaccount";
const TG_BASE = `https://t.me/s/${CHANNEL}`;
const FILE = "nintendo-bundles.json";
const GITHUB_API = "https://api.github.com";

const SINCE_DATE = new Date(process.env.SINCE_DATE || "2026-05-25T00:00:00Z");
const MAX_PAGES = parseInt(process.env.MAX_PAGES || "1000", 10);
// Carátulas: máximo de títulos a buscar por corrida y cada cuántos días se
// reintenta uno que Nintendo no encontró.
const MAX_COVER_LOOKUPS = parseInt(process.env.MAX_COVER_LOOKUPS || "2000", 10);
const COVER_RETRY_DAYS = 14;

async function main() {
  console.log(`[scrape] Canal: @${CHANNEL}`);
  console.log(`[scrape] Fecha de corte: ${SINCE_DATE.toISOString()} (todo lo posterior se incluye)`);

  const { messages: allMessages, trustworthy, oldestCoveredDate, reachedCutoff } = await fetchAllMessages();
  console.log(`[scrape] Total de mensajes recolectados desde el corte: ${allMessages.length}`);
  console.log(`[scrape] Escaneo ${trustworthy ? "CONFIABLE" : "NO CONFIABLE"} (trustworthy=${trustworthy}, reachedCutoff=${reachedCutoff})`);
  console.log(`[scrape] Franja cubierta: desde ${oldestCoveredDate ? oldestCoveredDate.toISOString() : "?"} hasta ahora — el prune solo borra dentro de esta franja.`);

  const bundles = [];
  for (const msg of allMessages) {
    const blocks = msg.text.split(/(?=NINTENDO SWITCH ACCOUNT)/i);
    for (const block of blocks) {
      const b = parseBundle(block);
      if (b) {
        b._postedAt = msg.date;  // transient, para ordenar; no se commitea
        if (msg.date instanceof Date && !isNaN(msg.date)) {
          b.date = msg.date.toISOString();
        }
        bundles.push(b);
      }
    }
  }

  // Deduplicar por id quedándonos con la versión más reciente
  // (si el proveedor reposteó el mismo id con cambios).
  const byId = new Map();
  for (const b of bundles) {
    const prev = byId.get(b.id);
    if (!prev || (b._postedAt && prev._postedAt && b._postedAt > prev._postedAt)) {
      byId.set(b.id, b);
    }
  }
  const deduped = Array.from(byId.values())
    .sort((a, b) => (b._postedAt || 0) - (a._postedAt || 0));  // newest first

  console.log(`[scrape] Bundles únicos parseados: ${deduped.length}`);
  if (deduped.length === 0) {
    console.log("[scrape] Nada para commitear. Saliendo.");
    return;
  }

  const stats = await batchUpsert(deduped, { trustworthy, oldestCoveredDate });
  console.log(`[scrape] Resumen: ${JSON.stringify(stats)}`);
}

// ===== Paginación =====
// Devuelve { messages, trustworthy, oldestCoveredDate, reachedCutoff }.
//
// La paginación recorre el canal de lo más nuevo a lo más viejo hasta
// llegar a SINCE_DATE o agotar MAX_PAGES. Como el canal puede ser muy
// activo, NO atamos el borrado a SINCE_DATE: definimos la "franja cubierta"
// como [oldestCoveredDate, ahora], es decir hasta el mensaje más viejo que
// efectivamente logramos leer en esta corrida. El prune solo borra bundles
// dentro de esa franja; lo más viejo que no alcanzamos a cubrir se conserva.
//
// `trustworthy` es false SOLO si la vista del canal quedó incompleta de
// forma peligrosa: error HTTP en medio de la paginación, o la primera
// página no cargó. Cortar por MAX_PAGES NO rompe la confiabilidad: la
// franja [oldestCoveredDate, ahora] sigue siendo contigua y verificada,
// simplemente más corta. Si no es trustworthy, no se borra nada.
async function fetchAllMessages() {
  const all = [];
  let beforeId = null;
  let page = 0;
  let crossedCutoff = false;
  let trustworthy = true;
  let oldestCoveredDate = null;  // fecha del mensaje más viejo que vimos

  const noteDate = (d) => {
    if (d instanceof Date && !isNaN(d)) {
      if (!oldestCoveredDate || d < oldestCoveredDate) oldestCoveredDate = d;
    }
  };

  while (page < MAX_PAGES && !crossedCutoff) {
    const url = beforeId ? `${TG_BASE}?before=${beforeId}` : TG_BASE;
    console.log(`[scrape] Page ${page + 1}: GET ${url}`);

    // Los errores de red transitorios ("fetch failed") reintentan con espera;
    // si persisten se trata como un corte de paginación (escaneo NO CONFIABLE)
    // en vez de tirar abajo toda la corrida.
    let r = null;
    for (let attempt = 1; attempt <= 4 && !r; attempt++) {
      try {
        r = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "es-CR,es;q=0.9,en;q=0.8",
          },
        });
      } catch (err) {
        console.error(`[scrape] Error de red en ${url} (intento ${attempt}/4): ${err.message}`);
        if (attempt < 4) await new Promise(res => setTimeout(res, 2000 * attempt));
      }
    }
    if (!r) {
      console.error(`[scrape] Sin respuesta tras 4 intentos — corto la paginación (escaneo NO CONFIABLE).`);
      trustworthy = false;
      break;
    }
    if (!r.ok) {
      console.error(`[scrape] HTTP ${r.status} en ${url} — corto la paginación (escaneo NO CONFIABLE).`);
      trustworthy = false;
      break;
    }
    const html = await r.text();
    const messages = extractMessages(html);
    if (messages.length === 0) {
      // Página vacía después de haber traído mensajes = se acabó el canal,
      // recorrimos todo (confiable). Página vacía en el primer intento =
      // el preview no cargó (no confiable).
      if (page > 0) {
        console.log(`[scrape] Page sin mensajes, llegamos al final del canal.`);
      } else {
        console.error(`[scrape] Primera página sin mensajes — el preview no cargó (escaneo NO CONFIABLE).`);
        trustworthy = false;
      }
      break;
    }

    let kept = 0;
    let oldestThisPage = Infinity;
    for (const msg of messages) {
      if (msg.id < oldestThisPage) oldestThisPage = msg.id;
      noteDate(msg.date);  // cubrimos esta fecha aunque caiga bajo el corte
      if (msg.date && msg.date < SINCE_DATE) {
        crossedCutoff = true;
        continue;
      }
      all.push(msg);
      kept++;
    }
    console.log(`[scrape]   ${messages.length} mensajes en la página, ${kept} dentro del rango`);

    if (crossedCutoff) {
      console.log(`[scrape] Llegamos a la fecha de corte SINCE_DATE.`);
      break;
    }
    if (oldestThisPage === Infinity || oldestThisPage === beforeId) {
      console.log(`[scrape] Sin progreso en paginación, corto (escaneo NO CONFIABLE).`);
      trustworthy = false;
      break;
    }
    beforeId = oldestThisPage;
    page++;
  }

  if (page >= MAX_PAGES && !crossedCutoff) {
    console.warn(`[scrape] Alcanzado MAX_PAGES=${MAX_PAGES} sin llegar al corte. La franja cubierta es más corta pero sigue siendo confiable; lo anterior se conserva. Subí MAX_PAGES para cubrir más.`);
  }
  return { messages: all, trustworthy, oldestCoveredDate, reachedCutoff: crossedCutoff };
}

// ===== HTML scraping =====
function extractMessages(html) {
  // Cada mensaje tiene data-post="channel/<id>". Localizamos esas marcas
  // y para cada una sacamos el slice de HTML hasta la siguiente. Dentro
  // de cada slice buscamos el <time datetime="..."> y el div con la
  // clase tgme_widget_message_text para el contenido.
  const idRe = /data-post="[^"\/]+\/(\d+)"/g;
  const positions = [];
  let m;
  while ((m = idRe.exec(html)) !== null) {
    positions.push({ id: parseInt(m[1], 10), start: m.index });
  }

  const out = [];
  for (let i = 0; i < positions.length; i++) {
    const start = positions[i].start;
    const end = i + 1 < positions.length ? positions[i + 1].start : html.length;
    const slice = html.slice(start, end);

    const dateMatch = slice.match(/<time[^>]*datetime="([^"]+)"/);
    const textMatch = slice.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    if (!textMatch) continue;

    const text = htmlToText(textMatch[1]);
    if (!text) continue;

    out.push({
      id: positions[i].id,
      date: dateMatch ? new Date(dateMatch[1]) : null,
      text,
    });
  }
  return out;
}

function htmlToText(s) {
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n")
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ===== Parser de bundles =====
// Formato del proveedor (@swichtaccount):
//   NINTENDO SWITCH ACCOUNT 🎮
//   📝 ID: 896632
//   🎯 Juegos incluidos:
//   ▫️ LEGO Marvel Super Heroes 2 (10.9 gb)
//   ...
//   💰 Precio: 14€
//   📦 Tamaño total: 12.4gb
function parseBundle(text) {
  if (!text || typeof text !== "string") return null;

  const id = matchOne(text, [
    /ID[:\s#]*([A-Z0-9]{4,12})/i,
    /C[oó]digo[:\s#]*([A-Z0-9]{4,12})/i,
    /\b([0-9]{6,10})\b/,
    /\b([A-Z0-9]{6})\b/,
  ]);
  if (!id) return null;

  const price = parsePrice(text);
  const totalSize = matchOne(text, [
    /Tama[ñn]o(?:\s+total)?[:\s]+([\d.,]+\s*[gmGM][bB])/i,
    /Total[:\s]+([\d.,]+\s*[gmGM][bB])/i,
  ]) || "";

  const games = parseGames(text);
  if (!games.length) return null;

  const bundle = {
    id: String(id).toUpperCase(),
    priceCRC: price.crc,
    coverUrl: "",
    totalSize: totalSize.toLowerCase().replace(/\s+/g, ""),
    games,
  };
  if (price.eur != null) bundle.priceEUR = price.eur;
  return bundle;
}

function matchOne(text, patterns) {
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return null;
}

// Devuelve { crc, eur } — eur puede ser null si la fuente ya estaba en
// colones. El "€" del proveedor NO es una moneda real: es la tabla de
// precios del negocio donde 1€ del post = ₡1.000 (45€ → ₡45.000).
// Configurable vía PRICE_MULTIPLIER.
function parsePrice(text) {
  const eurMatch = text.match(/([\d.,]+)\s*€/)
    || text.match(/€\s*([\d.,]+)/)
    || text.match(/([\d.,]+)\s*EUR(?![A-Z])/)
    || text.match(/([\d.,]+)\s*euros?(?![a-z])/i);
  if (eurMatch) {
    const eur = parseLocalNumber(eurMatch[1]);
    const mult = parseFloat(process.env.PRICE_MULTIPLIER || "1000");
    return { eur, crc: Math.round(eur * mult) };
  }

  const crcMatch = text.match(/(?:₡|colones?|crc)[\s:]*([\d.,]+)/i)
    || text.match(/precio[:\s]+([\d.,]+)/i);
  if (crcMatch) {
    return { eur: null, crc: Math.round(parseLocalNumber(crcMatch[1])) };
  }

  return { eur: null, crc: 0 };
}

function parseLocalNumber(s) {
  if (!s) return 0;
  const cleaned = String(s).trim();
  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");
  let normalized;
  if (hasComma && hasDot) normalized = cleaned.replace(/\./g, "").replace(",", ".");
  else if (hasComma) normalized = cleaned.replace(",", ".");
  else normalized = cleaned.replace(/\./g, "");
  const n = parseFloat(normalized);
  return Number.isFinite(n) ? n : 0;
}

function parseGames(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (const raw of lines) {
    const cleaned = raw.replace(/[︀-️‍]/g, "");
    const line = cleaned.trim();
    if (!/^[-*•·▪►▫◾◽■□●○◦‣⁃]/.test(line)) continue;
    const content = line.replace(/^[-*•·▪►▫◾◽■□●○◦‣⁃]\s*/, "");
    // Filtramos líneas de metadata (precio, tamaño, id, etc.) que en
    // ciertas formaciones del HTML quedan pegadas al bloque de juegos.
    if (/^(precio|tama[ñn]o|total|id|c[oó]digo|para\s+compras|tg[\s:]|tel[eé]fono)\b/i.test(content)) continue;
    const sizeMatch = content.match(/[\(\[]?\s*([\d.,]+\s*[gmGM][bB])\s*[\)\]]?\s*$/);
    let name = content;
    let size = "";
    if (sizeMatch) {
      size = sizeMatch[1].toLowerCase().replace(/\s+/g, " ").trim();
      name = content.slice(0, sizeMatch.index).replace(/[\s\-–—]+$/, "").trim();
    }
    // Errores técnicos que a veces trae el post ("PERSISTED_QUERY_NOT_FOUND") no son juegos.
    if (name && !/^[A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(name)) out.push({ name, size });
  }
  return out;
}

// ===== GitHub commit (batch — un solo PUT) =====
function ghHeaders() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("Falta GITHUB_TOKEN en el entorno");
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "rey-midas-scraper",
  };
}
function ghRepo() {
  const r = process.env.GITHUB_REPO;
  if (!r) throw new Error("Falta GITHUB_REPO en el entorno");
  return r;
}
function ghBranch() {
  return process.env.GITHUB_BRANCH || "main";
}

async function getFile() {
  const url = `${GITHUB_API}/repos/${ghRepo()}/contents/${FILE}?ref=${encodeURIComponent(ghBranch())}`;
  const r = await fetch(url, { headers: ghHeaders() });
  if (!r.ok) throw new Error(`GitHub GET ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const meta = await r.json();

  // La Contents API solo devuelve `content` (base64) si el archivo pesa
  // <1 MB. Para archivos más grandes viene vacío y hay que bajarlo
  // del download_url crudo.
  let rawText;
  if (meta.content && meta.encoding === "base64") {
    rawText = Buffer.from(meta.content, "base64").toString("utf8");
  } else if (meta.download_url) {
    const rr = await fetch(meta.download_url, { headers: ghHeaders() });
    if (!rr.ok) throw new Error(`GitHub raw GET ${rr.status}: ${(await rr.text()).slice(0, 200)}`);
    rawText = await rr.text();
  } else {
    throw new Error(`Contents API no devolvió content ni download_url para ${FILE}`);
  }

  const content = JSON.parse(rawText);
  return { sha: meta.sha, content };
}

function bundlesEqual(a, b) {
  // Comparación ignorando coverUrl (que se preserva manual), _postedAt
  // (transient, no se commitea) y date (no queremos retriggerear update
  // solo porque el bundle viejo no tiene date guardada todavía).
  const norm = b => {
    const { coverUrl, coverPrestada, _postedAt, date, ...rest } = b;
    return rest;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

async function batchUpsert(scrapedBundles, scan = {}) {
  const { trustworthy = false, oldestCoveredDate = null } = scan;
  const stats = { added: 0, updated: 0, unchanged: 0, kept: 0, removed: 0, dateBackfilled: 0 };

  // PRUNE: borrar bundles que ya no están en el canal. Activado por defecto.
  // Ponelo en "0" para volver al comportamiento histórico (nunca borrar).
  const pruneEnabled = (process.env.PRUNE || "1") !== "0";
  // Tope de seguridad: si el prune intentara borrar más de este % de los
  // bundles que están dentro de la franja cubierta, se aborta el borrado y
  // solo se hace upsert. Protege contra un preview de Telegram caído/recortado
  // que pasó los chequeos pero igual nos devolvió pocos mensajes.
  const pruneMaxRatio = parseFloat(process.env.PRUNE_MAX_RATIO || "0.5");

  const { sha, content } = await getFile();
  const existing = Array.isArray(content.bundles) ? content.bundles : [];
  const existingById = new Map(existing.map(b => [b.id, b]));

  // Un bundle está "dentro de la franja cubierta" si tiene fecha y esa fecha
  // es >= oldestCoveredDate (el mensaje más viejo que el scrape alcanzó a
  // leer en esta corrida). Solo esos son candidatos a prune: de los más
  // viejos (o sin fecha) no tenemos información en este scrape — se conservan.
  // Usamos >= con seguridad porque el borde ya fue verificado por noteDate.
  const inWindow = b => b && b.date && oldestCoveredDate && new Date(b.date) >= oldestCoveredDate;

  const finalList = [];
  const seen = new Set();

  for (const scraped of scrapedBundles) {
    const { _postedAt, ...clean } = scraped;
    const prev = existingById.get(scraped.id);
    if (prev) {
      if (bundlesEqual(prev, clean)) {
        // Si el viejo no tiene date pero el scrape sí, la inyectamos
        // sin contar como "update" (no es un cambio de contenido).
        if (!prev.date && clean.date) {
          finalList.push({ ...prev, date: clean.date });
          stats.dateBackfilled++;
        } else {
          finalList.push(prev);
          stats.unchanged++;
        }
      } else {
        finalList.push({
          ...clean,
          coverUrl: prev.coverUrl || clean.coverUrl,
          ...(prev.coverPrestada ? { coverPrestada: prev.coverPrestada } : {}),
          date: clean.date || prev.date,
        });
        stats.updated++;
      }
    } else {
      finalList.push(clean);
      stats.added++;
    }
    seen.add(scraped.id);
  }

  // Bundles existentes que NO aparecieron en el scrape de esta corrida.
  const missing = existing.filter(old => !seen.has(old.id));
  // Candidatos a borrar: solo los que caen dentro de la ventana escaneada.
  const prunable = missing.filter(inWindow);
  const inWindowExisting = existing.filter(inWindow).length;

  // ¿El prune es seguro? Requiere: feature activado, escaneo CONFIABLE y que
  // no estemos borrando una fracción sospechosamente grande de la franja.
  let doPrune = pruneEnabled && trustworthy && prunable.length > 0;
  if (doPrune && inWindowExisting > 0 && prunable.length / inWindowExisting > pruneMaxRatio) {
    doPrune = false;
    console.warn(`[scrape] PRUNE ABORTADO por seguridad: intentaría borrar ${prunable.length}/${inWindowExisting} bundles de la franja cubierta (> ${pruneMaxRatio * 100}%). Se conservan.`);
  }
  if (pruneEnabled && !trustworthy) {
    console.warn(`[scrape] PRUNE omitido: el escaneo no fue confiable (preview caído/parcial). No se borra nada.`);
  }

  const prunableIds = new Set(prunable.map(b => b.id));
  for (const old of missing) {
    if (doPrune && prunableIds.has(old.id)) {
      stats.removed++;
      console.log(`[scrape]   removed ${old.id} (ya no está en el canal)`);
    } else {
      finalList.push(old);
      stats.kept++;
    }
  }

  // Carátulas: antes la página de Switch le pedía a /api/cover una por cada
  // bundle sin foto (~1.300 consultas por visitante nuevo). Ahora el robot las
  // resuelve una sola vez y quedan guardadas en el JSON.
  const covers = await fillCovers(finalList, content);
  stats.coversAdded = covers.added;

  // Si no hay cambios reales, no commiteamos nada.
  if (stats.added === 0 && stats.updated === 0 && stats.removed === 0 && stats.dateBackfilled === 0 && !covers.changed) {
    console.log(`[scrape] Sin cambios respecto al JSON actual. No commit.`);
    return stats;
  }

  content.bundles = finalList;
  const coversNote = (covers.added || covers.replaced || covers.cleared) ? `, ${covers.added + covers.replaced + covers.cleared} carátulas` : "";
  const message = (stats.added || stats.updated || stats.removed)
    ? `chore(bundles): sync ${stats.added} new, ${stats.updated} updated, ${stats.removed} removed (${stats.unchanged} unchanged, ${stats.kept} kept)${coversNote} via telegram scraper`
    : stats.dateBackfilled
      ? `chore(bundles): backfill date en ${stats.dateBackfilled} bundles${coversNote} via telegram scraper`
      : `chore(bundles): carátulas — ${covers.added} nuevas, ${covers.replaced} corregidas, ${covers.cleared} quitadas via telegram scraper`;
  const body = {
    message,
    content: Buffer.from(JSON.stringify(content, null, 2) + "\n", "utf8").toString("base64"),
    sha,
    branch: ghBranch(),
  };
  const url = `${GITHUB_API}/repos/${ghRepo()}/contents/${FILE}`;
  const r = await fetch(url, {
    method: "PUT",
    headers: { ...ghHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`GitHub PUT ${r.status}: ${(await r.text()).slice(0, 200)}`);

  return stats;
}

// Completa coverUrl de los bundles que no tienen, buscando el primer juego en
// Nintendo. Los títulos sin resultado se anotan en content.coverMisses
// ({ título en minúsculas: "AAAA-MM-DD" }) para no reintentarlos en cada corrida.
//
// content.coverVersion marca con qué versión de la búsqueda se resolvieron las
// carátulas automáticas. Al subir COVER_VERSION, la próxima corrida vuelve a
// buscar una vez las que salieron de Nintendo (las pegadas a mano no se tocan)
// y reemplaza las que ahora den otro resultado; si Nintendo no encuentra nada,
// queda la carátula anterior (salvo que Nintendo responda que no lo tiene). Versión 2: prefiere la ficha de Switch y el
// título exacto (antes "Mario Kart 8 Deluxe" salía con la de Wii U).
// Versión 3: descarta resultados de otro juego (FIFA 12 de 3DS para FIFA 18);
// esas portadas se quitan.
// Devuelve { added, replaced, changed }.
const COVER_VERSION = 3;
const isAutoCover = url => /^https:\/\/([a-z0-9-]+\.)*nintendo\.[a-z.]+\//i.test(url || ""); // www.nintendo.com, assets.nintendo.eu…

export async function fillCovers(list, content) {
  const today = new Date().toISOString().slice(0, 10);
  const retryBefore = new Date(Date.now() - COVER_RETRY_DAYS * 86400000).toISOString().slice(0, 10);
  const misses = (content.coverMisses && typeof content.coverMisses === "object") ? content.coverMisses : {};
  const firstName = b => (b.games?.[0]?.name || "").trim();
  const recheck = (content.coverVersion || 1) < COVER_VERSION;

  // Portadas prestadas (de otro juego del mismo bundle, ver más abajo): se
  // sueltan y se vuelven a resolver, así no se toman por la portada del primer
  // juego y se cambian solas cuando aparece la suya. coverPrestada repite la
  // URL: si alguien pega otra a mano, ya no coincide y se respeta.
  const prestadas = new Map();
  for (const b of list) {
    if (!b.coverPrestada) continue;
    if (b.coverPrestada === b.coverUrl) { prestadas.set(b, b.coverUrl); b.coverUrl = ""; }
    delete b.coverPrestada;
  }

  // Carátulas ya conocidas por título (de otros bundles con el mismo primer juego).
  // En la revisión, las automáticas viejas no cuentan como "conocidas".
  const known = new Map();
  for (const b of list) {
    if (!b.coverUrl || !firstName(b)) continue;
    if (recheck && isAutoCover(b.coverUrl)) continue;
    known.set(firstName(b).toLowerCase(), b.coverUrl);
  }

  const pending = [];
  const queued = new Set();
  for (const b of list) {
    const name = firstName(b);
    if (!name) continue;
    const redo = recheck && isAutoCover(b.coverUrl);
    if (b.coverUrl && !redo) continue;
    const key = name.toLowerCase();
    if (known.has(key) || queued.has(key)) continue;
    if (!redo && misses[key] && misses[key] > retryBefore) continue;
    queued.add(key);
    pending.push({ key, name });
  }
  const todo = pending.slice(0, MAX_COVER_LOOKUPS);
  let missesChanged = false, failed = 0;
  const noResult = new Set(); // Nintendo respondió, pero sin ese juego
  if (todo.length) {
    console.log(`[covers] Buscando ${todo.length} carátulas en Nintendo (${pending.length} pendientes${recheck ? `, revisión v${COVER_VERSION}` : ""})...`);
    let i = 0, found = 0;
    const worker = async () => {
      while (i < todo.length) {
        const t = todo[i++];
        const r = await findNintendoCover(t.name);
        if (r.coverUrl) {
          known.set(t.key, r.coverUrl); found++;
          if (misses[t.key]) { delete misses[t.key]; missesChanged = true; }
        } else if (r.failed) {
          failed++; // Nintendo no respondió: se reintenta la próxima corrida
        } else {
          noResult.add(t.key);
          if (!misses[t.key]) { misses[t.key] = today; missesChanged = true; }
        }
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    console.log(`[covers] Encontradas ${found}, sin resultado ${todo.length - found - failed}, sin respuesta ${failed}.`);
  }

  let added = 0, replaced = 0, cleared = 0;
  for (const b of list) {
    const key = firstName(b).toLowerCase();
    // En la revisión, una portada automática cuyo juego Nintendo ya no
    // encuentra era de otro juego (p. ej. FIFA 12 de 3DS para FIFA 18): se quita.
    if (recheck && isAutoCover(b.coverUrl) && noResult.has(key)) { b.coverUrl = ""; cleared++; continue; }
    const url = known.get(key);
    if (!url) continue;
    if (!b.coverUrl) { b.coverUrl = url; if (prestadas.get(b) !== url) added++; }
    else if (recheck && isAutoCover(b.coverUrl) && b.coverUrl !== url) { b.coverUrl = url; replaced++; }
  }
  if (replaced || cleared) console.log(`[covers] ${replaced} carátulas reemplazadas y ${cleared} quitadas (eran de otro juego).`);

  // Los que siguen sin portada usan la de otro juego del mismo bundle: primero
  // los juegos completos, después los DLC.
  const sinPortada = list.filter(b => !b.coverUrl && b.games?.length);
  let lookups = todo.length;
  const enCurso = new Map(); // título → búsqueda, para no pedir dos veces el mismo
  const portadaDe = (name) => {
    const key = name.toLowerCase();
    if (known.has(key)) return known.get(key);
    if (enCurso.has(key)) return enCurso.get(key);
    if ((misses[key] && misses[key] > retryBefore) || lookups >= MAX_COVER_LOOKUPS) return "";
    lookups++;
    const p = findNintendoCover(name).then(r => {
      if (r.coverUrl) { known.set(key, r.coverUrl); if (misses[key]) { delete misses[key]; missesChanged = true; } }
      else if (r.failed) return null; // sin respuesta: no se anota
      else if (!misses[key] || misses[key] <= retryBefore) { misses[key] = today; missesChanged = true; }
      return r.coverUrl;
    });
    enCurso.set(key, p);
    return p;
  };
  let k = 0, prestadasNuevas = 0, prestadasQuitadas = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (k < sinPortada.length) {
      const b = sinPortada[k++];
      const nombres = b.games.map(g => String(g?.name || "").trim())
        .filter(n => n && !/^[A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(n) && !/^tama[ñn]o total/i.test(n));
      const extra = n => esSoloDlc(n) || (/\b(?:dlc|pass|pack)\b/i.test(n) && !/\+/.test(n));
      const orden = [...nombres.filter(n => !extra(n)), ...nombres.filter(extra)];
      let url = "", fallo = false;
      for (const n of orden) {
        // El título tal cual (puede estar entre las conocidas) o sin las marcas del proveedor.
        const r = known.get(n.toLowerCase()) || await portadaDe(nombreLimpio(n));
        if (r === null) fallo = true;
        if (r) { url = r; break; }
      }
      const antes = prestadas.get(b) || "";
      if (!url && fallo) url = antes; // Nintendo no respondió: queda la que tenía
      if (url) { b.coverUrl = url; b.coverPrestada = url; }
      if (url && url !== antes) prestadasNuevas++;
      if (!url && antes) prestadasQuitadas++;
    }
  }));
  if (prestadasNuevas) console.log(`[covers] ${prestadasNuevas} bundles usan la portada de otro de sus juegos.`);
  added += prestadasNuevas; cleared += prestadasQuitadas;

  // La revisión queda hecha si se pudo consultar todo (sin corte por tope y
  // con a lo sumo 1 % de consultas sin respuesta, que conservan su portada);
  // si no, se completa en la próxima corrida.
  let versionChanged = false;
  if (recheck && failed <= todo.length * 0.01 && todo.length === pending.length) {
    content.coverVersion = COVER_VERSION; versionChanged = true;
  }
  if (missesChanged || (Object.keys(misses).length && !content.coverMisses)) content.coverMisses = misses;
  return { added, replaced, cleared, changed: added > 0 || replaced > 0 || cleared > 0 || missesChanged || versionChanged };
}

// Solo corre al ejecutarse directo (node scripts/scrape-telegram.js), no al importarlo en pruebas.
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch(err => {
    console.error("[scrape] Fatal:", err.message);
    process.exit(1);
  });
}
