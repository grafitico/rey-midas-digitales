// ============================================================
// Migración de caché: cuando sale una actualización del sitio, borramos los
// datos de juegos guardados en el navegador (portadas, fichas, capturas,
// tráilers) para que TODOS vean lo nuevo sin tener que usar incógnito ni
// limpiar nada a mano. Subí APP_CACHE_VERSION para forzar el refresco.
// ============================================================
const APP_CACHE_VERSION = "2026-07-22e";
(function migrateLocalCaches() {
  try {
    if (localStorage.getItem("app-cache-version") === APP_CACHE_VERSION) return;
    const stalePrefixes = [
      "psn-cover:", "psn-ficha:", "vandal-ficha:", "xbox-ficha:", "rawg-media:",
      "ms-ficha:", "yt-trailer:", "rawg-cover:", "rawg-meta:", "rawg-indie:", "rawg:",
      "igdb-cover:", "igdb:", "steam-cover:", "cover:",
    ];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && stalePrefixes.some(p => k.startsWith(p))) localStorage.removeItem(k);
    }
    localStorage.setItem("app-cache-version", APP_CACHE_VERSION);
  } catch { /* localStorage no disponible: no pasa nada */ }
})();

// ============================================================
// CONFIGURACION — editá estos valores
// ============================================================
const CONFIG = {
  whatsapp: "50661468733",

  // Precios finales via tabla de referencia con interpolación lineal.
  // PS y Xbox comparten la misma tabla (Xbox se compra via PS Turkey region).
  // Columns: [usd, principal, secundaria]
  pricing: {
    exchangeRate: 530,
    principalMarkup: 0.75,    // fallback para Switch/otras plataformas
    secundariaMarkup: 0.35,   // fallback para Switch/otras plataformas
    minCRC: 1000,             // piso de servicio: nunca cobrar menos de esto por un juego con precio
    // 🔥 Remate (04/12/2026): cuentas a las que solo les queda la secundaria.
    // Secundaria normal − este %. La misma cuenta en api/_entrega.js (REMATE_PCT).
    rematePct: 0.10,
    // Lo que realmente cuesta cada dólar al comprar una licencia en la
    // PlayStation Store con tarjeta (tipo de cambio del banco + impuestos +
    // comisión). Lo usa el panel para calcular costo, ganancia y recuperación
    // de cada cuenta. Revisalo con el estado de cuenta de la tarjeta: si el
    // banco cobra 13 % de IVA por compras digitales, ronda ₡590–600.
    costoPorDolar: 551,
    table: [
      [5,  1500,  1000],
      [10, 3500,  2000],
      [15, 4500,  2750],   // $12–25: que la licencia se recupere con 2 ventas (antes hacían falta 3)
      [20, 6000,  3500],
      [25, 7250,  4750],   // = la línea anterior entre $20 y $30: de $25 para arriba no cambia nada
      [30, 9500,  6000],
      [40, 15000, 7500],
      [50, 18000, 11000],
      [60, 25500, 13500],
      [70, 27500, 16000],
      [80, 33500, 18000],
    ],

    // Juegos SOLO PS5 (platform === "PS5", sin versión PS4): la licencia solo
    // se puede vender 3 veces (2 cuentas principales + 1 secundaria). La tabla
    // de arriba está calibrada para el modelo PS4/cross-gen con más reventas;
    // con solo 3 ventas hay que recuperar la inversión más rápido. Para estos
    // juegos el precio se calcula también sobre la inversión real y se cobra
    // el MAYOR entre la tabla y este piso:
    //   inversión  = priceUSD × exchangeRate × taxFactor (lo que cuesta en PSN es-cr con impuestos)
    //   principal  = inversión × principalPct  → con la 2ª principal ya hay ganancia (2×65% = 130%)
    //   secundaria = inversión × secundariaPct → ganancia extra al cerrar la licencia
    ps5Only: {
      taxFactor: 1.04,     // impuestos/comisiones al comprar en la página de Sony
      principalPct: 0.65,
      secundariaPct: 0.35,
    },
    // Xbox: solo 2 ventas por licencia (Principal y Segundo plano) y precios de
    // la tienda de EE. UU. → piso sobre la inversión real para que las 2 ventas
    // la recuperen con ganancia (02/12/2026). Espejo en middleware.js y api/chat.js.
    xbox: {
      taxFactor: 1.04,
      principalPct: 0.65,
      secundariaPct: 0.55,
    },

    // La cuenta principal de PlayStation SIEMPRE se muestra por debajo del
    // precio oficial vigente en playstation.com (priceUSD × exchangeRate),
    // para que comprar con nosotros siempre sea atractivo:
    //   oficial ≥ ₡30.000 → al menos ₡5.000 menos
    //   oficial ≥ ₡12.000 → al menos ₡3.500 menos
    //   más barato        → al menos 25% menos (₡3.500 fijos dejaría sin margen)
    // El piso de servicio minCRC manda sobre esta regla en lo ultra barato.
    underOficial: {
      highCRC: 30000, highRebaja: 5000,
      midCRC: 12000,  midRebaja: 3500,
      cheapPct: 0.25,
    },
  },

  // Plataformas con catálogo activo. PS3 queda visible
  // pero muestra "Próximamente" hasta que le conectemos un data source.
  activePlatforms: ["PS5", "PS4", "Xbox", "Switch"],

  // Cantidad de juegos por página en el catálogo.
  perPage: 50,
};

// Respaldo de imágenes rotas. La CSP del sitio (script-src 'self') bloquea los
// onerror="..." escritos en el HTML, así que se manejan acá: data-fallback
// "no-img" marca al padre (banner sin foto) y "cover" cambia la carátula por
// un recuadro con el texto de data-fallback-text (la consola).
document.addEventListener("error", (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.fallback) return;
  if (img.dataset.fallback === "no-img") img.parentElement?.classList.add("no-img");
  else if (img.dataset.fallback === "cover") {
    const span = document.createElement("span");
    span.className = "pc-cover pc-cover--none";
    span.textContent = img.dataset.fallbackText || "";
    img.replaceWith(span);
  }
}, true);

// ============================================================
// Estado global
// ============================================================
const app = document.getElementById("app");
const waLink = document.getElementById("waLink");
let allGames = [];
let loaded = false;
let loadError = null;
let nintendo = { telegramChannel: "", bundles: [] };
let psBundles = { bundles: [] };
let xboxBundles = { bundles: [] };
let manualOffers = []; // ofertas con precio fijo (no derivado del USD)
let featuredGames = []; // catálogo curado de "más buscados" (featured-games.json)
let coversIndex = {};   // covers.json: { id de featured → URL de carátula } cosechada offline (cero cupo de API)
let hiddenGames = { ids: new Set(), titles: new Set() }; // exclusión manual (hidden-games.json)
let alwaysShowGames = { ids: new Set(), titles: new Set() }; // lista blanca (always-show.json)
let filteredOut = []; // lo que el filtro automático ocultó, para poder auditarlo en el panel admin
let fullCatalogRaw = { ps: [], xbox: [] }; // ps-catalog.json (+ ps-prices.json) y xbox-catalog.json, ver mergeFullCatalog()
let psnGamesRaw = [];     // juegos del scrape en vivo (/api/scrape), guardados para re-mergear en ensureFullCatalog()
let featuredRaw = [];     // featured-games.json crudo, guardado para recalcular featuredGames al llegar el catálogo completo
let featuredLivePrices = {}; // /api/featured-prices crudo (mapa featuredId → precio en vivo)
let fullCatalogPromise = null;
let fullCatalogLoaded = false; // true cuando ps-catalog.json + xbox-catalog.json ya se mergearon a allGames
let banners = [];
let testimonials = [];
// Reseñas de la página de Facebook (enlace "Ver más en Facebook").
const FB_RESENAS = "https://www.facebook.com/ReyMidasCR/reviews";
let reviewStats = { totalClients: "500+", yearsInBusiness: "5", averageRating: 4.9, totalReviews: 247 };
let faqs = [];
let psPlusPlans = [];
let gamePassPlans = [];
let reservaciones = [];

// ============================================================
// Auth propio — usa los endpoints en /api/auth y /api/*. La sesión vive en
// una cookie HttpOnly que pone el servidor: el JS no la puede leer, así que
// un XSS no puede robarla. Acá solo guardamos una "pista" booleana (no el
// token) para saber si vale la pena preguntar por la sesión al cargar.
// ============================================================
const SESSION_HINT_KEY = "rmd_has_session";
let currentUser = null;
let usersExist = true; // se actualiza en initAuth(); controla el botón "Crear primer admin"

// Volvemos de /api/auth-google con ?google=nuevo|ok en la URL. Lo capturamos
// ACÁ (antes de que corra nada más) porque el render() de boot, si la ruta
// es /mi-cuenta o /admin y currentUser todavía es null, hace un navigate()
// a /login que pisa la query string — para cuando initAuth() lee
// location.search, el ?google= ya no estaría.
const initialGoogleFlag = new URLSearchParams(location.search).get("google");

function hasSessionHint() { return localStorage.getItem(SESSION_HINT_KEY) === "1"; }
function setSessionHint() { localStorage.setItem(SESSION_HINT_KEY, "1"); }
function clearSessionHint() { localStorage.removeItem(SESSION_HINT_KEY); }

// Wrapper para todos los fetches a la API. La cookie de sesión viaja sola en
// las peticiones del mismo origen; solo parseamos errores.
async function apiPost(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin", // asegura que la cookie de sesión se envíe
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000), // si el servidor no contesta, no esperar para siempre
  }).catch(() => {
    const err = new Error("No pudimos conectar con el servidor. Probá de nuevo en unos minutos.");
    err.status = 0;
    throw err;
  });
  let data = {};
  try { data = await res.json(); } catch { /* respuesta vacía */ }
  if (!res.ok) {
    const busy = res.status === 502 || res.status === 503 || res.status === 504;
    const err = new Error(data.error || (busy ? "El servidor está ocupado. Probá de nuevo en unos minutos." : `Error ${res.status}`));
    err.status = res.status;
    err.data = data; // p. ej. falta_migracion
    throw err;
  }
  return data;
}

async function initAuth() {
  // Limpieza del esquema viejo (token en localStorage) por si quedó de antes.
  localStorage.removeItem("rmd_token_v1");
  // El acceso al perfil se dibuja YA, sin esperar al servidor: antes, si la
  // API tardaba o estaba caída, el espacio quedaba vacío y no había forma de
  // entrar a "Mi cuenta" ni de iniciar sesión.
  renderAuthSlot();
  // Volvemos de /api/auth-google: el server ya dejó la cookie de sesión
  // puesta, pero como el login pasó fuera del JS del cliente, el hint de
  // localStorage todavía no existe. Lo forzamos para que dispare el "me".
  const googleFlag = initialGoogleFlag;
  if (googleFlag) setSessionHint();
  if (hasSessionHint()) {
    try {
      const { user } = await apiPost("/api/auth", { action: "me" });
      currentUser = user;
    } catch (err) {
      // Cookie inválida / expirada: olvidamos la pista
      if (err.status === 401) { clearSessionHint(); localStorage.removeItem(USER_NAME_KEY); }
      currentUser = null;
    }
  }
  // Detectar si ya hay algún usuario en la base (para mostrar bootstrap o login).
  if (!currentUser) {
    try {
      const test = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "has-users" }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await test.json().catch(() => ({}));
      usersExist = data.usersExist === true;
    } catch { usersExist = true; }
  }
  if (googleFlag && currentUser) {
    history.replaceState(null, "", location.pathname); // saca el ?google= de la URL
    const idLabel = googleFlag === "nuevo" && currentUser.customer_number
      ? ` Tu número de cliente es ${fmtClientId(currentUser.customer_number)}.`
      : "";
    showToast(googleFlag === "nuevo" ? `Cuenta creada con Google ✓${idLabel}` : "Sesión iniciada con Google ✓");
  }
  renderAuthSlot();
  const r = parseRoute();
  if (["mi-cuenta", "admin", "login", "crear-cuenta", "completar-datos"].includes(r.name)) render();
}

async function loginWithPassword(email, password) {
  try {
    const r = await apiPost("/api/auth", { action: "login", email, password });
    // Admin con verificación en dos pasos: falta el código de la app.
    if (r.needs_2fa) return { dosPasos: r.ticket };
    const { user } = r;
    setSessionHint();
    currentUser = user;
    usersExist = true;
    renderAuthSlot();
    return null;
  } catch (err) {
    return err;
  }
}

async function registerClient(payload) {
  try {
    const { user } = await apiPost("/api/auth", { action: "register", ...payload });
    setSessionHint();
    currentUser = user;
    usersExist = true;
    renderAuthSlot();
    return null;
  } catch (err) {
    return err;
  }
}

async function bootstrapAdmin(email, password, fullName) {
  try {
    const { user } = await apiPost("/api/auth", {
      action: "bootstrap", email, password, full_name: fullName || null,
    });
    setSessionHint();
    currentUser = user;
    usersExist = true;
    renderAuthSlot();
    return null;
  } catch (err) {
    return err;
  }
}

async function changePassword(newPassword) {
  try {
    await apiPost("/api/auth", { action: "change-password", password: newPassword });
    return null;
  } catch (err) {
    return err;
  }
}

function logout() {
  clearSessionHint();
  try { localStorage.removeItem(USER_NAME_KEY); } catch { /* sin localStorage */ }
  currentUser = null;
  // Le pedimos al servidor que borre la cookie HttpOnly (no podemos hacerlo
  // desde JS). No bloqueamos la navegación esperando la respuesta.
  apiPost("/api/auth", { action: "logout" }).catch(() => {});
  renderAuthSlot();
  navigate("/");
}

// Nombre del cliente guardado en el navegador, solo para dibujar el acceso al
// perfil al instante (mientras el servidor confirma la sesión).
const USER_NAME_KEY = "rmd_user_name";

function renderAuthSlot() {
  const slot = document.getElementById("authSlot");
  if (!slot) return;
  if (!currentUser) {
    let cachedName = "";
    try { cachedName = hasSessionHint() ? (localStorage.getItem(USER_NAME_KEY) || "") : ""; } catch { /* sin localStorage */ }
    if (hasSessionHint()) {
      // Tiene sesión (o la tenía): acceso directo a "Mi cuenta" mientras se confirma.
      const label = cachedName || "Mi cuenta";
      slot.innerHTML = `
        <a href="/mi-cuenta" class="auth-trigger" aria-label="Mi cuenta">
          <span class="avatar-fallback">${escapeHtml((label[0] || "?").toUpperCase())}</span>
          <span class="auth-name">${escapeHtml(label)}</span>
        </a>`;
      return;
    }
    slot.innerHTML = `<a href="/login" data-route="login" class="auth-btn">Iniciar sesión</a>`;
    return;
  }
  const name = currentUser.full_name || currentUser.email.split("@")[0];
  try { localStorage.setItem(USER_NAME_KEY, name); } catch { /* sin localStorage */ }
  const initial = (name[0] || "?").toUpperCase();
  slot.innerHTML = `
    <a href="/avisos" class="avisos-bell" id="avisosBell" aria-label="Avisos" title="Avisos">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
      <span class="avisos-badge" id="avisosBadge" hidden></span>
    </a>
    <div class="auth-menu">
      <button class="auth-trigger" id="authTrigger">
        <span class="avatar-fallback">${escapeHtml(initial)}</span>
        <span class="auth-name">${escapeHtml(name)}</span>
      </button>
      <div class="auth-dropdown" id="authDropdown" hidden>
        <a href="/mi-cuenta">Mi cuenta</a>
        ${currentUser.is_admin ? `<a href="/admin">Admin</a>` : ""}
        <button id="logoutBtn">Cerrar sesión</button>
      </div>
    </div>
  `;
  const trigger = document.getElementById("authTrigger");
  const dropdown = document.getElementById("authDropdown");
  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    dropdown.hidden = !dropdown.hidden;
  });
  document.addEventListener("click", () => { dropdown.hidden = true; }, { once: true });
  document.getElementById("logoutBtn").addEventListener("click", logout);
  refrescarAvisos();
}

// ===== Buzón de avisos (api/avisos.js) =====
// La campanita del menú muestra cuántos avisos nuevos hay; /avisos los lista y
// los marca como leídos. Se consulta una vez por carga de página (y al volver a
// la pestaña después de un rato), no en un bucle.
let avisosCache = null, avisosT = 0;
async function cargarAvisos(forzar = false) {
  if (!currentUser) return null;
  if (!forzar && avisosCache && Date.now() - avisosT < 5 * 60 * 1000) return avisosCache;
  try {
    avisosCache = await apiPost("/api/avisos", { action: "mios" });
  } catch {
    avisosCache = { avisos: [], no_leidos: 0, error: true }; // sin la migración o sin conexión: campanita sin número
  }
  avisosT = Date.now();
  return avisosCache;
}
function pintarBadgeAvisos(n) {
  const b = document.getElementById("avisosBadge");
  if (!b) return;
  b.hidden = !n;
  b.textContent = n > 9 ? "9+" : String(n || "");
  document.getElementById("avisosBell")?.setAttribute("aria-label", n ? `Avisos (${n} nuevos)` : "Avisos");
}
async function refrescarAvisos(forzar = false) {
  const d = await cargarAvisos(forzar);
  pintarBadgeAvisos(d?.no_leidos || 0);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && currentUser && Date.now() - avisosT > 5 * 60 * 1000) refrescarAvisos(true);
});

function fechaAviso(iso) {
  const d = new Date(iso), dias = Math.floor((Date.now() - d) / 86400000);
  if (dias <= 0) return "Hoy";
  if (dias === 1) return "Ayer";
  if (dias < 7) return `Hace ${dias} días`;
  return d.toLocaleDateString("es-CR", { day: "numeric", month: "short" });
}

async function renderAvisos() {
  setPageMeta("Avisos | Rey Midas Digitales");
  if (!currentUser) { navigate("/login"); return; }
  app.innerHTML = `
    <section class="container avisos-page">
      <h1>🔔 Avisos</h1>
      <div id="avisosLista" class="avisos-lista"><p class="avisos-vacio">Cargando…</p></div>
    </section>`;
  const d = await cargarAvisos(true);
  const box = document.getElementById("avisosLista");
  if (!box) return;
  const lista = d?.avisos || [];
  if (!lista.length) {
    box.innerHTML = `<p class="avisos-vacio">No tenés avisos por ahora. Aquí te vamos a contar del ranking, la entrega inmediata y las ofertas.</p>`;
  } else {
    box.innerHTML = lista.map(a => `
      <article class="aviso${a.nuevo ? " aviso--nuevo" : ""}">
        <div class="aviso-icono" aria-hidden="true">${escapeHtml(a.icono || "📣")}</div>
        <div class="aviso-cuerpo">
          <div class="aviso-meta">${a.nuevo ? `<span class="aviso-chip">Nuevo</span>` : ""}${a.para_mi ? `<span class="aviso-chip aviso-chip--mio">Para vos</span>` : ""}<span>${escapeHtml(fechaAviso(a.created_at))}</span></div>
          <h2>${escapeHtml(a.titulo)}</h2>
          ${a.cuerpo ? `<p>${escapeHtml(a.cuerpo).replace(/\n/g, "<br>")}</p>` : ""}
          ${a.enlace ? `<a class="cta aviso-btn" href="${escapeAttr(a.enlace)}"${/^https:/i.test(a.enlace) ? ' target="_blank" rel="noopener"' : ""}>${escapeHtml(a.boton || "Ver")}</a>` : ""}
        </div>
      </article>`).join("");
  }
  // Abrió el buzón: todo queda leído.
  if (d && d.no_leidos) {
    apiPost("/api/avisos", { action: "leer" }).catch(() => {});
    d.no_leidos = 0;
    d.avisos.forEach(a => { a.nuevo = false; });
  }
  pintarBadgeAvisos(0);
}

// WhatsApp footer + floating button + duplicate link
const waUrl = `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, vengo desde reymidascr.com y quiero hacer una consulta.")}`;
if (waLink) {
  waLink.href = waUrl;
  waLink.title = formatPhone(CONFIG.whatsapp);
}
const waFooter = document.getElementById("waLinkFooter");
if (waFooter) waFooter.href = waUrl;
const waFloat = document.getElementById("waFloat");
if (waFloat) waFloat.href = waUrl;

// Menú mobile (hamburguesa)
const mobileToggle = document.getElementById("mobileToggle");
const topnav = document.getElementById("topnav");
if (mobileToggle && topnav) {
  mobileToggle.addEventListener("click", () => {
    topnav.classList.toggle("open");
  });
  // Cerrar al hacer click en un link real (no en triggers de dropdown)
  topnav.addEventListener("click", (e) => {
    const link = e.target.closest("a");
    if (link && !e.target.closest(".dropdown-trigger")) {
      topnav.classList.remove("open");
    }
  });
}

// Carrito (link del header) — fuerza navegación incluso si el interceptor
// global ya procesó el click.
const headerCartLink = document.querySelector(".topbar-actions .cart-link");
if (headerCartLink) {
  headerCartLink.addEventListener("click", (e) => {
    e.preventDefault();
    navigate("/carrito");
  });
}

// Dropdowns del topnav
document.querySelectorAll(".dropdown-trigger").forEach(btn => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const dd = btn.closest(".dropdown");
    // Cerrar los otros dropdowns abiertos
    document.querySelectorAll(".dropdown.open").forEach(d => {
      if (d !== dd) d.classList.remove("open");
    });
    dd.classList.toggle("open");
  });
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".dropdown")) {
    document.querySelectorAll(".dropdown.open").forEach(d => d.classList.remove("open"));
  }
});

// Búsqueda del topnav
const topSearch = document.getElementById("topSearch");
if (topSearch) {
  topSearch.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = topSearch.querySelector("input").value.trim();
    if (q) {
      navigate(`/buscar/${encodeURIComponent(q)}`);
      topnav?.classList.remove("open");
    }
  });
}

// ============================================================
// Carrito (persistido en localStorage)
// ============================================================
const CART_KEY = "rmd_cart_v1";

function loadCart() {
  try { return JSON.parse(localStorage.getItem(CART_KEY) || "[]"); }
  catch { return []; }
}
function saveCart(items) {
  localStorage.setItem(CART_KEY, JSON.stringify(items));
  updateCartBadge();
}
function addToCart(game, modality) {
  const items = loadCart();
  let price;
  if (game._manualPrices) {
    price = modality === "principal" ? game.priceCRC_principal : game.priceCRC_secundaria;
  } else {
    price = modality === "principal" ? principalCRC(game.priceUSD, game.platform) : secundariaCRC(game.priceUSD, game.platform);
  }
  const exists = items.find(i => i.id === game.id && i.modality === modality);
  if (exists) return false;
  items.push({
    id: game.id,
    title: game.title,
    platform: game.platform,
    imageUrl: game.imageUrl,
    modality,
    priceCRC: price,
  });
  saveCart(items);
  updateCartBadge(true); // con bump
  cofrePopupLuego("carrito");
  return true;
}
function removeFromCart(id, modality) {
  const items = loadCart().filter(i => !(i.id === id && i.modality === modality));
  saveCart(items);
}
function clearCart() { saveCart([]); }

function updateCartBadge(bump = false) {
  const badge = document.getElementById("cartBadge");
  if (!badge) return;
  const items = loadCart();
  const count = items.length;
  badge.textContent = count;
  badge.classList.toggle("show", count > 0);
  if (bump) {
    const cartLink = badge.closest(".cart-link");
    if (cartLink) {
      cartLink.classList.remove("bump");
      void cartLink.offsetWidth;
      cartLink.classList.add("bump");
      setTimeout(() => cartLink.classList.remove("bump"), 700);
    }
  }
  updateMiniCart(items, bump);
}

function updateMiniCart(items, bump = false) {
  const mini = document.getElementById("miniCart");
  if (!mini) return;
  const route = parseRoute();
  const hideOnRoutes = ["cart"];
  const shouldShow = items.length > 0 && !hideOnRoutes.includes(route.name);
  if (!shouldShow) {
    mini.hidden = true;
    return;
  }
  const total = items.reduce((s, i) => s + i.priceCRC, 0);
  const countEl = document.getElementById("miniCartCount");
  const totalEl = document.getElementById("miniCartTotal");
  if (countEl) countEl.textContent = `${items.length} ${items.length === 1 ? "juego" : "juegos"}`;
  if (totalEl) totalEl.textContent = formatCRC(total);
  mini.hidden = false;
  if (bump) {
    mini.classList.remove("bump");
    void mini.offsetWidth;
    mini.classList.add("bump");
    setTimeout(() => mini.classList.remove("bump"), 600);
  }
}

// ============================================================
// Routing — History API (URLs reales, indexables por Google)
// ============================================================

// Navega a una ruta sin recargar la página.
function navigate(path) {
  if (location.pathname + location.search !== path) history.pushState(null, "", path);
  render();
  window.scrollTo(0, 0);
}

// Intercepta clicks en links internos para evitar recarga completa de página.
document.addEventListener("click", e => {
  if (e.target.closest("[data-share-url]")) return; // el botón de compartir maneja su propio click
  const a = e.target.closest("a[href]");
  if (!a) return;
  let url;
  try { url = new URL(a.href, location.href); } catch { return; }
  if (url.origin !== location.origin) return;       // link externo
  if (a.download || a.target === "_blank") return;  // descarga / nueva pestaña
  if (url.pathname === location.pathname && url.hash) return; // ancla in-page
  if (url.pathname.startsWith("/api/")) return;      // endpoint del server (ej: /api/auth-google), no una ruta de la SPA
  e.preventDefault();
  navigate(url.pathname + url.search); // conserva ?q= (búsqueda en bundles de Switch)
});

function parseRoute() {
  const h = location.pathname || "/";
  if (h === "/" || h === "") return { name: "home", page: 1 };

  // Tokens de Supabase Auth llegan en el hash real de la URL — limpiarlos.
  if (location.hash.includes("error=") || location.hash.includes("access_token=")) {
    setTimeout(() => navigate("/"), 0);
    return { name: "home", page: 1 };
  }

  const partes = h.replace(/^\//, "").split("/");
  if (partes[0] === "carrito") return { name: "cart" };

  if (partes[0] === "plataforma" && partes[1]) {
    const page = (partes[2] === "p" && partes[3]) ? parseInt(partes[3], 10) || 1 : 1;
    return { name: "platform", platform: decodeURIComponent(partes[1]), page };
  }
  if (partes[0] === "producto" && partes[1]) {
    return { name: "product", id: decodeURIComponent(partes[1]) };
  }
  if (partes[0] === "nintendo" && partes[1]) {
    return { name: "bundle", id: decodeURIComponent(partes[1]), type: "nintendo" };
  }
  if (partes[0] === "ps-bundle" && partes[1]) {
    return { name: "bundle", id: decodeURIComponent(partes[1]), type: "ps" };
  }
  if (partes[0] === "xbox-bundle" && partes[1]) {
    return { name: "bundle", id: decodeURIComponent(partes[1]), type: "xbox" };
  }
  if (partes[0] === "bundles" && partes[1]) {
    return { name: "bundles-list", platform: decodeURIComponent(partes[1]) };
  }
  if (partes[0] === "entrega-inmediata") return { name: "entrega-inmediata" };
  if (partes[0] === "remate") return { name: "remate" };
  if (partes[0] === "ranking") return { name: "ranking" };
  if (partes[0] === "avisos") return { name: "avisos" };
  if (partes[0] === "tarjeta") return { name: "tarjeta" };
  if (partes[0] === "ofertas") {
    const page = (partes[1] === "p" && partes[2]) ? parseInt(partes[2], 10) || 1 : 1;
    return { name: "ofertas", page };
  }

  if (["como-comprar", "faq", "terminos", "privacidad", "garantia", "nosotros"].includes(partes[0])) {
    return { name: "info", slug: partes[0] };
  }
  if (partes[0] === "playstation-plus") return { name: "subscriptions", service: "psplus" };
  if (partes[0] === "game-pass") return { name: "subscriptions", service: "gamepass" };
  // Ofertas VIP: ruta nueva /vip. Mantenemos /reservaciones como alias para
  // no romper enlaces viejos (misma vista).
  // Ofertas VIP se reemplazó por Entrega inmediata (23/11/2026): se arma sola
  // con el inventario. Los enlaces viejos (/vip, /reservaciones, /reserva/…) llevan ahí.
  if (partes[0] === "vip" || partes[0] === "reservaciones" || partes[0] === "reserva") {
    try { history.replaceState(null, "", "/entrega-inmediata"); } catch {}
    return { name: "entrega-inmediata" };
  }
  if (partes[0] === "reserva" && partes[1]) {
    return { name: "reserva", id: decodeURIComponent(partes[1]) };
  }
  if (partes[0] === "buscar" && partes[1]) {
    const page = (partes[2] === "p" && partes[3]) ? parseInt(partes[3], 10) || 1 : 1;
    return { name: "buscar", term: decodeURIComponent(partes[1]), page };
  }
  if (partes[0] === "categoria" && partes[1]) {
    const page = (partes[2] === "p" && partes[3]) ? parseInt(partes[3], 10) || 1 : 1;
    return { name: "categoria", genre: decodeURIComponent(partes[1]), page };
  }
  if (partes[0] === "resenas" || partes[0] === "reviews") return { name: "resenas" };
  if (partes[0] === "cofre") return { name: "cofre" };
  if (partes[0] === "combo") return { name: "combo", precio: parseInt(partes[1], 10) || 0 };
  if (partes[0] === "login") return { name: "login" };
  if (partes[0] === "crear-cuenta") return { name: "crear-cuenta" };
  if (partes[0] === "mi-cuenta") return { name: "mi-cuenta" };
  if (partes[0] === "completar-datos") return { name: "completar-datos" };
  if (partes[0] === "admin") return { name: "admin" };
  if (partes[0] === "p" && partes[1]) {
    return { name: "home", page: parseInt(partes[1], 10) || 1 };
  }
  // Dirección que la tienda no conoce: el servidor ya respondió 404
  // (deploy/.htaccess) y acá se muestra "no encontrada" en vez del inicio.
  return { name: "notfound" };
}

function navigateActive() {
  const route = parseRoute();
  document.querySelectorAll(".topnav a").forEach(a => {
    const r = a.dataset.route;
    const active =
      (route.name === "home" && r === "home") ||
      (route.name === "platform" && r === route.platform) ||
      (route.name === "cart" && r === "cart") ||
      (route.name === "entrega-inmediata" && r === "entrega-inmediata") ||
      (route.name === "tarjeta" && r === "tarjeta") ||
      (route.name === "combo" && r === (route.precio ? `combo-${route.precio}` : "combo-all"));
    a.classList.toggle("active", active);
  });
}

window.addEventListener("popstate", () => { render(); window.scrollTo(0, 0); });

// ============================================================
// Carga inicial desde /api/scrape
// ============================================================
// Arma/reemplaza featuredGames a partir de featuredRaw + featuredLivePrices,
// dedupeando contra lo que ya haya en `gamesSoFar` (scrape en vivo + catálogo
// completo si ya llegó). Se llama dos veces: al final de load() (fase rápida,
// gamesSoFar = scrape en vivo) y de nuevo en ensureFullCatalog() (fase
// completa, gamesSoFar = scrape + ps-catalog + xbox-catalog) para no dejar
// tarjetas duplicadas cuando el catálogo completo termina de llegar.
function buildFeaturedGames(gamesSoFar) {
  if (!featuredRaw.length) return [];
  // Mapa: productKey(título) → psnId del juego scrapeado (solo los que tienen
  // precio real). Va por productKey y NO por matchKey a propósito: matchKey
  // borra la edición, así que un "Sekiro - Edición Juego del Año" del catálogo
  // tapaba al "Sekiro" base del catálogo curado y lo sacaba de la web. Con
  // productKey solo se descarta el curado cuando el scraper trae EXACTAMENTE la
  // misma versión (ahí sí gana el scrapeado, que tiene el precio en vivo).
  const seenById = new Map();
  for (const g of gamesSoFar) {
    if (Number(g.priceUSD) > 0) {
      const key = productKey(g.title);
      if (!seenById.has(key)) seenById.set(key, g.id);
    }
  }
  return featuredRaw
    .filter(g => {
      if (!g || !g.title) return false;
      const key = productKey(g.title);
      const scrapedId = seenById.get(key);
      if (!scrapedId) return true; // no está en el catálogo scrapeado → mostrar
      // El curado tiene psnId distinto al scrapeado (ej: Standard vs Deluxe) → mostrar ambos
      if (g.psnId && g.psnId !== scrapedId) return true;
      // Si no hay psnId o coincide, deduplicar (el scrapeado ya cubre ese producto)
      return false;
    })
    .map(g => {
      const live = featuredLivePrices[g.id];
      const fixedUSD = Number(g.priceUSD) || 0;
      return {
        id: g.id,
        title: g.title,
        platform: g.platform || "PS5/PS4",
        // Portada: 1) la oficial de PlayStation Store si PSN resolvió el título;
        // 2) la cosechada en covers.json (CDN, sin cupo de API); 3) si ninguna,
        // queda vacía y enrichFeaturedCovers() busca un fallback en vivo.
        imageUrl: live?.imageUrl || coversIndex[g.id] || "",
        url: live?.url || `https://wa.me/${CONFIG.whatsapp}`,
        priceUSD: live ? live.priceUSD : fixedUSD,
        originalPriceUSD: live ? live.originalPriceUSD : fixedUSD,
        onSale: live ? !!live.onSale : false,
        discount: live ? (live.discount || 0) : 0,
        isBundle: false,
        genres: Array.isArray(g.genres) ? g.genres : [],
        psnId: live?.psnId,
        _featured: true,
        _livePrice: !!live,
      };
    });
}

// Dedup + exclusión manual + orden final. Reutilizable: se corre una vez con
// el catálogo rápido (load()) y de nuevo cuando llega el catálogo completo
// (ensureFullCatalog()), así ambas fases terminan en el mismo `allGames`
// consistente sin duplicar la lógica.
function finalizeAllGames(games) {
  // Deduplicación de duplicados EXACTOS: el catálogo a veces trae el mismo
  // juego dos veces (mismo título, MISMA plataforma, MISMO precio y MISMO
  // tipo) con SKUs de PSN distintos → se veían dos tarjetas idénticas.
  // Colapsamos a una sola. Se conserva TODO lo que sea legítimamente
  // distinto: otra plataforma (PS4 vs PS4/PS5 optimizada), otra edición
  // (precio distinto), y los productos curados/ofertas manuales.
  // La clave es productKey (NO matchKey): conserva la edición, así "Sekiro" y
  // "Sekiro - Edición Juego del Año" siguen siendo dos productos distintos.
  // Tampoco entra el precio: antes sí entraba, y por eso el MISMO producto con
  // dos SKUs de PSN (uno en oferta y otro no) se veía como dos tarjetas con
  // precios distintos. Ahora colapsan en una y gana la que está en oferta.
  // Fuera todo lo que quedaría en ₡0: juegos free-to-play y entradas del
  // catálogo a las que PSN no les devolvió precio. Sin esto se mostraban ~1.285
  // tarjetas con "₡0", que no son vendibles. No afecta preventas (ninguna viene
  // sin precio) ni a las reservaciones, que salen de reservaciones.json aparte.
  // Fuera lo que no es un juego vendible: precio ₡0, y complementos como monedas
  // del juego, pases de temporada y DLC suelto (ver isAddOnProduct).
  // Se registra lo descartado (no se borra nada del catálogo: solo no se pinta)
  // para poder auditarlo desde el Panel Admin → pestaña "Ocultos". Sin esa
  // visibilidad, un error del filtro sería silencioso y nadie se enteraría.
  const descartados = [];
  const sellableGames = games.filter(g => {
    if (!hasSellablePrice(g)) { descartados.push({ g, motivo: "Precio en ₡0" }); return false; }
    if (isAddOnProduct(g)) { descartados.push({ g, motivo: addOnReason(g) }); return false; }
    return true;
  });
  filteredOut = descartados;
  const dedupSeen = new Map();
  const dedupedGames = [];
  for (const g of sellableGames) {
    if (g._manualPrices || g._featured) { dedupedGames.push(g); continue; }
    const key = [productKey(g.title || ""), g.platform || "", g.type || ""].join("|");
    const prevIdx = dedupSeen.get(key);
    if (prevIdx === undefined) {
      dedupSeen.set(key, dedupedGames.length);
      dedupedGames.push(g);
      continue;
    }
    if (isBetterOffer(g, dedupedGames[prevIdx])) dedupedGames[prevIdx] = g;
  }
  // Exclusión manual: sacamos del catálogo cualquier juego cuyo ID de PSN o
  // título esté en hidden-games.json. Se quita de TODAS las vistas (catálogo,
  // búsqueda, relacionados), no solo del filtro AAA.
  const filteredGames = (hiddenGames.ids.size || hiddenGames.titles.size)
    ? dedupedGames.filter(g => !isHiddenGame(g))
    : dedupedGames;
  // Renombra ediciones que comparten título (Standard/Deluxe/Bundle) para que
  // no se vean como "el mismo juego a varios precios".
  disambiguateEditions(filteredGames);
  // Y marca la versión base como "Edición Estándar" cuando el mismo juego tiene
  // además una Deluxe/Gold/GOTY, para que nunca queden dos tarjetas que
  // PAREZCAN iguales (misma portada, mismo nombre) con precios distintos.
  labelBaseEditions(filteredGames);
  // Orden por relevancia comercial (ver relevanceScore): los AAA y los títulos
  // elegidos por el negocio primero, el relleno al fondo. El descuento sigue
  // contando, pero como desempate dentro del mismo nivel — no como criterio
  // principal, que era lo que llenaba la portada de indies al 90%.
  allGames = filteredGames
    .map(g => { g._score = relevanceScore(g); return g; })
    .sort((a, b) => (b._score - a._score) || ((b.discount || 0) - (a.discount || 0)));
}

// ============================================================
// Carga inicial: SOLO lo liviano (scrape en vivo + destacados + ofertas +
// contenido de la home). El catálogo completo de PS (ps-catalog.json, ~17 MB)
// y el de Xbox (xbox-catalog.json, ~1 MB) NO se piden acá — antes se
// descargaban ~19 MB de una sola vez en CADA visita, antes de poder pintar
// nada. Ahora se traen en segundo plano justo después de este primer render
// (ver ensureFullCatalog()), igual que ya se hacía con los bundles de
// Nintendo (nintendo-bundles.json).
// ============================================================
async function load() {
  try {
    const [psn, psB, xboxB, offers, bann, test, fq, psp, gp, resv, feat, featPrices, hidden, covers, always] = await Promise.allSettled([
      // Antes: /api/scrape (precios en vivo, función de Vercel que se recalculaba
      // cada hora y agotó la CPU del plan gratuito). Ahora esos precios llegan por
      // ps-catalog.json + ps-prices.json (robot de GitHub cada 3 h).
      Promise.resolve({ success: false }),
      fetch("/ps-bundles.json").then(r => r.json()),
      fetch("/xbox-bundles.json").then(r => r.json()),
      fetch("/offers.json").then(r => r.json()),
      fetch("/banners.json").then(r => r.json()),
      fetch("/testimonials.json").then(r => r.json()),
      fetch("/faq.json").then(r => r.json()),
      fetch("/playstation-plus.json").then(r => r.json()),
      fetch("/game-pass.json").then(r => r.json()),
      Promise.resolve({ items: [] }), // Ofertas VIP retiradas: ya no se descarga reservaciones.json
      fetch("/featured-games.json").then(r => r.json()),
      // Precios de los destacados: los calcula un robot de GitHub cada 3 h
      // (scripts/sync-featured-prices.js); antes era /api/featured-prices.
      fetch("/featured-prices.json").then(r => r.json()).catch(() => ({})),
      fetch("/hidden-games.json").then(r => r.json()).catch(() => ({})),
      fetch("/covers.json").then(r => r.json()).catch(() => ({})),
      fetch("/always-show.json").then(r => r.json()).catch(() => ({})),
    ]);
    // Lista blanca: rescata juegos que el filtro automático de complementos
    // (isAddOnProduct) haya ocultado por error. Se arma igual que hiddenGames.
    if (always.status === "fulfilled" && always.value && Array.isArray(always.value.alwaysShow)) {
      for (const entry of always.value.alwaysShow) {
        if (entry == null) continue;
        const val = String(entry).trim();
        if (!val) continue;
        if (/^(EP|UP|HP|JP)\d/i.test(val)) alwaysShowGames.ids.add(val);
        else alwaysShowGames.titles.add(matchKey(val));
      }
    }
    // Carátulas cosechadas offline (covers.json): { id de featured → URL del CDN }.
    // Es la fuente PRINCIPAL de portadas del catálogo curado: se resuelve sin tocar
    // ninguna API (cero cupo de RAWG/IGDB). Si un juego no está aquí, cae a los
    // fallbacks en vivo (PSN/IGDB/RAWG) como antes.
    coversIndex = (covers.status === "fulfilled" && covers.value && covers.value.covers) || {};
    // Lista manual de exclusión: títulos/IDs que el negocio decide esconder
    // a mano, pase lo que pase con la heurística. Se arma un set por ID de PSN
    // y otro por título normalizado (matchKey) para matchear sin tildes/espacios.
    if (hidden.status === "fulfilled" && hidden.value && Array.isArray(hidden.value.hidden)) {
      for (const entry of hidden.value.hidden) {
        if (entry == null) continue;
        const val = String(entry).trim();
        if (!val) continue;
        // Un ID de PSN se ve tipo "EP9000-CUSA00000_00-...": empieza con 2 letras + dígitos.
        if (/^(EP|UP|HP|JP)\d/i.test(val)) hiddenGames.ids.add(val);
        else hiddenGames.titles.add(matchKey(val));
      }
    }
    if (bann.status === "fulfilled" && Array.isArray(bann.value?.banners)) banners = bann.value.banners;
    if (test.status === "fulfilled" && Array.isArray(test.value?.testimonials)) testimonials = test.value.testimonials;
    if (test.status === "fulfilled" && test.value?.stats) reviewStats = { ...reviewStats, ...test.value.stats };
    // Una sola cifra en todo el sitio: la cantidad y el promedio de las reseñas
    // que se muestran (antes decía "247+" y la página de reseñas mostraba 12).
    if (testimonials.length) {
      reviewStats.totalReviews = testimonials.length;
      const avg = testimonials.reduce((t, x) => t + (Number(x.rating) || 5), 0) / testimonials.length;
      reviewStats.averageRating = Math.round(avg * 10) / 10;
    }
    if (fq.status === "fulfilled" && Array.isArray(fq.value?.faqs)) faqs = fq.value.faqs;
    if (psp.status === "fulfilled" && Array.isArray(psp.value?.plans)) psPlusPlans = psp.value.plans;
    if (gp.status === "fulfilled" && Array.isArray(gp.value?.plans)) gamePassPlans = gp.value.plans;
    if (resv.status === "fulfilled" && Array.isArray(resv.value?.items)) reservaciones = resv.value.items;
    const games = [];
    if (psn.status === "fulfilled" && psn.value.success) {
      psnGamesRaw = psn.value.games || [];
      games.push(...psnGamesRaw.map(g => ({ ...g }))); // copia: ver mergeFullCatalog()
    }
    // Igual que con los juegos: un bundle sin precio se vería como "₡0".
    if (psB.status === "fulfilled" && psB.value && Array.isArray(psB.value.bundles)) {
      psBundles = { ...psB.value, bundles: psB.value.bundles.filter(hasBundlePrice) };
    }
    if (xboxB.status === "fulfilled" && xboxB.value && Array.isArray(xboxB.value.bundles)) {
      xboxBundles = { ...xboxB.value, bundles: xboxB.value.bundles.filter(hasBundlePrice) };
    }
    if (offers.status === "fulfilled" && offers.value && Array.isArray(offers.value.offers)) {
      manualOffers = offers.value.offers.map(o => ({
        ...o,
        _manualPrices: true,
        onSale: true,
        discount: o.originalPriceCRC && o.priceCRC_principal
          ? Math.round((1 - o.priceCRC_principal / o.originalPriceCRC) * 100)
          : 0,
      }));
      // Las ofertas manuales se mergean al catálogo principal
      games.push(...manualOffers);
    }
    // Catálogo curado de "más buscados": se muestra SIEMPRE, aunque el
    // scraper de PSN falle o devuelva poco. Deduplicamos por título: si el
    // scraper ya trajo ese juego (con precio real en vivo), preferimos ese y
    // descartamos el curado para no mostrar la tarjeta dos veces.
    if (feat.status === "fulfilled" && Array.isArray(feat.value?.games)) {
      featuredRaw = feat.value.games;
      // Precios en vivo resueltos por /api/featured-prices (mapa featuredId →
      // { priceUSD, originalPriceUSD, onSale, discount, url, psnId }). Si el
      // título se pudo resolver contra PSN, usamos su precio/oferta real; si
      // no, caemos al priceUSD fijo de featured-games.json.
      featuredLivePrices = (featPrices.status === "fulfilled" && featPrices.value?.prices) || {};
      featuredGames = buildFeaturedGames(games);
      games.push(...featuredGames);
    }
    if (!games.length && !fullCatalogLoaded && !psBundles.bundles.length && !xboxBundles.bundles.length) {
      throw new Error("No se pudo cargar ningún juego");
    }
    // Si el catálogo completo ya llegó (ver mergeFullCatalog), no pisarlo con
    // la lista parcial: se vuelve a unir todo.
    if (fullCatalogLoaded) mergeFullCatalog();
    else finalizeAllGames(games);
    hydrateRawgMetaFromCache(allGames);
  } catch (err) {
    loadError = err.message;
  } finally {
    loaded = true;
    render();
    enrichFeaturedCovers();
    enrichReservaCovers();
    // Enriquecer en background: la primera vez tarda, después todo cacheado.
    scheduleAAAEnrichForVisible();
    // Catálogo completo (ps-catalog.json + xbox-catalog.json) recién ahora,
    // en segundo plano: no bloquea el primer render de la home.
    ensureFullCatalog();
  }
}

// Carga diferida del catálogo completo: ps-catalog.json (~17 MB, cobertura
// extra de PS que el scrape en vivo de 30s no alcanza a paginar) y
// xbox-catalog.json (~1 MB, única fuente de juegos de Xbox). Se piden en
// segundo plano apenas termina load() y, si el usuario ya está en una vista
// que depende del catálogo completo (plataforma, búsqueda, categoría,
// producto no encontrado en el catálogo rápido), esas vistas la esperan
// (ver ensureFullCatalog() en renderPlatform/renderProduct/etc.) igual que ya
// se hacía con nintendo-bundles.json.
// Une TODO lo que haya llegado hasta ahora: scrape en vivo + catálogo completo
// + ofertas manuales + destacados. Se llama desde load() y desde
// ensureFullCatalog(), en el orden en que terminen. Antes, si el catálogo
// completo llegaba primero (pasa en el 3X1 Combo, que lo pide de entrada) y el
// scrape en vivo después, load() reemplazaba allGames por solo el scrape +
// destacados (~170 juegos): la lista del combo aparecía y a los segundos
// desaparecía, y seguía vacía al volver a la página.
function mergeFullCatalog() {
  // Copias: finalizeAllGames() renombra ediciones ("— Edición Estándar") sobre
  // los objetos, y esta función puede correr más de una vez. Sobre los
  // originales ya renombrados, los destacados dejaban de reconocerse como el
  // mismo juego y salían tarjetas repetidas.
  const copy = g => ({ ...g });
  const games = psnGamesRaw.map(copy);
  // Mergeamos por ID: el scrape en vivo gana (precios/preventas más frescos);
  // ps-catalog aporta toda la cobertura extra.
  const ids = new Set(games.map(g => g.id));
  for (const g of fullCatalogRaw.ps) {
    if (!ids.has(g.id)) { games.push(copy(g)); ids.add(g.id); }
  }
  games.push(...fullCatalogRaw.xbox.map(copy));
  games.push(...manualOffers.map(copy));
  // Recalculamos featuredGames contra el catálogo YA completo para no dejar
  // tarjetas duplicadas (un juego curado que ahora sí aparece en
  // ps-catalog/xbox-catalog debe deduplicarse).
  featuredGames = buildFeaturedGames(games);
  games.push(...featuredGames);
  finalizeAllGames(games);
}

function ensureFullCatalog() {
  if (!fullCatalogPromise) {
    fullCatalogPromise = Promise.allSettled([
      fetch("/ps-catalog.json").then(r => r.json()),
      fetch("/xbox-catalog.json").then(r => r.json()),
      fetch("/ps-prices.json").then(r => r.json()),
    ]).then(([psCat, xbox, psPrices]) => {
      // ps-prices.json: precios de las categorías PS4/PS5 cada 3 h (ver
      // scripts/sync-ps-prices.js). Pisan los de ps-catalog.json (diario) para
      // que una oferta nueva aparezca y una vencida desaparezca a tiempo.
      const fresh = (psPrices.status === "fulfilled" && psPrices.value?.prices) || {};
      const withFreshPrice = g => {
        const p = fresh[g.id];
        if (!p) return g;
        const [price, original] = p;
        const onSale = original > price;
        return { ...g, priceUSD: price, originalPriceUSD: original, onSale, discount: onSale ? Math.round((1 - price / original) * 100) : 0 };
      };
      fullCatalogRaw = {
        ps: (psCat.status === "fulfilled" && Array.isArray(psCat.value?.games)) ? psCat.value.games.map(withFreshPrice) : [],
        xbox: (xbox.status === "fulfilled" && Array.isArray(xbox.value?.games)) ? xbox.value.games.filter(g => !g._placeholder) : [],
      };
      mergeFullCatalog();
      fullCatalogLoaded = true;
      hydrateRawgMetaFromCache(allGames);
      render();
    }).catch(() => {});
  }
  return fullCatalogPromise;
}

// Trae la carátula (y Metacritic) de cada juego del catálogo curado, primero
// desde RAWG y, si el cupo está agotado, desde IGDB (gratis, sin cupo mensual).
// Inyecta en el DOM sin re-renderizar. Cacheado en localStorage 30 días.
async function enrichFeaturedCovers() {
  if (!featuredGames.length) return;
  for (const g of featuredGames) {
    if (g.imageUrl) continue; // ya tiene portada oficial de PlayStation Store
    const mkey = matchKey(g.title);

    // Paso 1: portada directa desde la página de producto de PS Store por PSN ID.
    // Fase 2 de featured-prices resuelve el precio vía búsqueda, cuyo apolloState
    // no incluye `media` → imageUrl queda vacío aunque el juego sí exista en PSN.
    // Aquí lo corregimos: si tenemos psnId, fetcheamos la página del producto.
    let cover = "";
    if (g.psnId) {
      const cacheKey = `psn-cover:${g.psnId}`;
      let cached = localStorage.getItem(cacheKey);
      if (cached === null) {
        try {
          const r = await fetch(`/api/cover?psnId=${encodeURIComponent(g.psnId)}`);
          const data = await r.json();
          cached = data.coverUrl || "";
          localStorage.setItem(cacheKey, cached);
        } catch { cached = ""; }
      }
      cover = cached || "";
    }

    // Paso 2: IGDB como fallback vertical (cover_big_2x = 528×748).
    if (!cover) cover = await fetchPortraitCover(g.title);

    // Paso 2: RAWG. Lo seguimos consultando para cosechar Metacritic/indie (que
    // alimentan los badges y el orden AAA del catálogo) aunque ya tengamos
    // portada. Su background_image es apaisado, así que sólo lo usamos como
    // último recurso si no hubo carátula vertical.
    if (!rawgQuotaExhausted()) {
      const key = `rawg-cover:${mkey}`;
      let cached = readRawgCache(key);
      if (cached === undefined) {
        const json = await rawgFetch(`/api/rawg?mode=search&q=${encodeURIComponent(cleanTitleForRawg(g.title))}&page_size=1`);
        if (json !== null) {
          const hit = json?.games?.[0];
          cached = hit?.imageUrl || "";
          if (hit?.metacritic != null) {
            g._rawgMeta = hit.metacritic;
            writeRawgCache(`rawg-meta:${mkey}`, hit.metacritic);
          }
          if (hit) writeRawgCache(`rawg-indie:${mkey}`, rawgHitIsIndie(hit));
          writeRawgCache(key, cached);
        }
      }
      if (!cover) cover = cached || "";
    }

    if (cover) {
      g.imageUrl = cover;
      applyGameCoverUpdate(g);
    }
    await new Promise(res => setTimeout(res, 120));
  }
}

// Reemplaza el placeholder por la imagen real en las tarjetas y/o en la ficha
// del juego, sin re-renderizar (mantiene scroll y filtros activos).
function applyGameCoverUpdate(g) {
  const href = `#/producto/${encodeURIComponent(g.id)}`;
  document.querySelectorAll(`a[href="${CSS.escape(href)}"] .card-image`).forEach(box => {
    const ph = box.querySelector(".placeholder");
    if (!ph) return;
    const img = new Image();
    img.src = g.imageUrl;
    img.alt = g.title;
    img.loading = "lazy";
    ph.replaceWith(img);
  });
  // Ficha de producto abierta en este juego
  const route = parseRoute();
  if (route.name === "product" && String(route.id) === String(g.id)) {
    const box = document.querySelector(".product-image");
    const ph = box?.querySelector(".placeholder");
    if (ph) {
      const img = new Image();
      img.src = g.imageUrl;
      img.alt = g.title;
      ph.replaceWith(img);
    }
  }
}

// Auto-busca la portada de cada reservación manual (reservaciones.json) que no
// tenga imageUrl, igual que hacemos con los destacados. Usa /api/cover?q=<título>
// (IGDB) y cachea el resultado en localStorage. Inyecta la imagen en el DOM sin
// re-renderizar, así que sirve aunque el usuario ya esté en la página de
// Reservaciones. Idempotente y con guarda para no correr dos veces a la vez.
let reservaCoversRunning = false;
async function enrichReservaCovers() {
  if (reservaCoversRunning) return;
  const pending = (reservaciones || []).filter(r => r && r.title && !r.imageUrl);
  if (!pending.length) return;
  reservaCoversRunning = true;
  try {
    for (const r of pending) {
      if (r.imageUrl) continue;
      const cacheKey = `reserva-cover:${matchKey(r.title)}`;
      let url = localStorage.getItem(cacheKey) || null; // null si vacío o no existe
      if (!url) {
        try {
          const resp = await fetch(`/api/cover?q=${encodeURIComponent(r.title)}`);
          const data = await resp.json();
          url = data.coverUrl || "";
          // Solo cacheamos si encontramos algo; si no, volvemos a intentar la próxima vez
          if (url) localStorage.setItem(cacheKey, url);
        } catch { url = ""; }
      }
      if (url) {
        r.imageUrl = url;
        applyReservaCoverUpdate(r);
      }
      await new Promise(res => setTimeout(res, 120));
    }
  } finally {
    reservaCoversRunning = false;
  }
}

// Reemplaza el placeholder por la portada real en la tarjeta y/o ficha de la
// reservación, sin re-renderizar (mantiene scroll). Casa por data-reserva-id,
// tanto en la grilla (.card-image) como en la ficha (.product-image).
function applyReservaCoverUpdate(r) {
  const id = String(r.id || r.title);
  document.querySelectorAll(`[data-reserva-id="${CSS.escape(id)}"]`).forEach(box => {
    const ph = box.querySelector(".placeholder");
    if (!ph) return;
    const img = new Image();
    img.src = r.imageUrl;
    img.alt = r.title;
    img.loading = "lazy";
    ph.replaceWith(img);
  });
}

// Carga diferida de los bundles de Nintendo Switch (nintendo-bundles.json, ~2.9 MB):
// NO se baja en el arranque (la home no los necesita); solo la primera vez que el
// usuario entra a la pagina de Switch o a un bundle de Nintendo. Memoizado.
let nintendoPromise = null;
function ensureNintendo() {
  if (!nintendoPromise) {
    nintendoPromise = fetch("/nintendo-bundles.json")
      .then(r => r.json())
      .then(data => {
        // Fuera los bundles sin precio: se veían como "₡0" y no son vendibles.
        if (data && Array.isArray(data.bundles)) {
          // Y fuera errores técnicos del post ("PERSISTED_QUERY_NOT_FOUND") y
          // los bundles que se quedan sin juegos: no se puede vender lo que no se ve.
          const ERR = /^[A-Z0-9]+(?:_[A-Z0-9]+)+$/;
          const bundles = data.bundles.filter(hasBundlePrice)
            .map(b => ({ ...b, games: (b.games || []).filter(x => x && x.name && !ERR.test(x.name)) }))
            .filter(b => b.games.length > 0);
          nintendo = { ...data, bundles };
        }
        enrichBundleCovers(); // best-effort en background, cacheado en localStorage
      })
      .catch(() => {});
  }
  return nintendoPromise;
}

// Respaldo para los bundles que llegan sin coverUrl: el robot de bundles ya
// guarda la carátula en nintendo-bundles.json, así que acá solo quedan los
// recién publicados. Antes se pedían TODAS a la vez (~1.300 consultas por
// visitante nuevo a la app Node.js): ahora como mucho 40, de a 4.
// Cachea cada resultado en localStorage para no re-pedirlas.
const COVER_LOOKUP_MAX = 40;
async function enrichBundleCovers() {
  if (!nintendo.bundles?.length) return;
  const updated = [];
  const byName = new Map(); // primer juego → bundles que lo esperan
  const misses = nintendo.coverMisses || {}; // el robot ya buscó y Nintendo no lo tiene
  for (const b of nintendo.bundles) {
    const firstGame = b.games?.[0]?.name;
    if (b.coverUrl || !firstGame || misses[firstGame.trim().toLowerCase()]) continue;
    if (!byName.has(firstGame)) byName.set(firstGame, []);
    byName.get(firstGame).push(b);
  }
  let lookups = 0;
  const resolveName = async (firstGame) => {
    const key = `ncover2:${firstGame}`; // "cover:" guardaba resultados de la búsqueda vieja (a veces de otro juego)
    let url = null;
    try { url = localStorage.getItem(key); } catch { /* sin localStorage */ }
    if (url === null) {
      if (lookups >= COVER_LOOKUP_MAX) return;
      lookups++;
      try {
        const r = await fetch(`/api/cover?q=${encodeURIComponent(firstGame)}`);
        const data = await r.json();
        url = data.coverUrl || "";
        try { localStorage.setItem(key, url); } catch { /* sin localStorage */ }
      } catch {
        url = "";
      }
    }
    if (url) {
      for (const b of byName.get(firstGame)) { b.coverUrl = url; updated.push(b.id); }
    }
  };
  const names = [...byName.keys()];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < names.length) await resolveName(names[next++]);
  }));
  if (!updated.length) return;
  // Si el usuario está en una vista que muestra bundles, actualizamos en DOM
  // sin re-renderizar entero (evita perder scroll).
  applyCoverUpdates(updated);
}

function applyCoverUpdates(bundleIds) {
  const bundles = nintendo.bundles || [];
  for (const id of bundleIds) {
    const b = bundles.find(x => x.id === id);
    if (!b?.coverUrl) continue;
    // Tarjetas en la grilla y/o imagen de detalle
    document.querySelectorAll(`a[href$="/nintendo/${encodeURIComponent(id)}"] .card-image`).forEach(box => {
      const placeholder = box.querySelector(".placeholder");
      if (placeholder) {
        const img = new Image();
        img.src = b.coverUrl;
        img.alt = `Bundle ${id}`;
        img.loading = "lazy";
        placeholder.replaceWith(img);
      }
    });
    // Detalle (la URL actual termina en /nintendo/<id>)
    if (location.pathname.endsWith(`/nintendo/${encodeURIComponent(id)}`)) {
      const detail = document.querySelector(".product-image .placeholder");
      if (detail) {
        const img = new Image();
        img.src = b.coverUrl;
        img.alt = `Bundle ${id}`;
        detail.replaceWith(img);
      }
    }
  }
}

// ============================================================
// Render principal
// ============================================================
// Una visita por página: render() corre varias veces en la misma página
// (al terminar de cargar el catálogo, al iniciar sesión, etc.) y antes cada
// una mandaba un registro: visitas infladas y llamadas de más al servidor.
let lastTrackedPath = null;
function trackPageView() {
  if (location.pathname === lastTrackedPath) return;
  lastTrackedPath = location.pathname;
  let sid = sessionStorage.getItem("rmd_sid");
  if (!sid) {
    sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem("rmd_sid", sid);
  }
  fetch("/api/analytics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: location.pathname, sid }),
  }).catch(() => {});
}

function render() {
  navigateActive();
  updateCartBadge();
  updateMiniCart(loadCart());
  trackPageView();
  const route = parseRoute();
  if (route.name === "product") return renderProduct(route.id);
  if (route.name === "bundle") return renderBundle(route.id, route.type || "nintendo");
  if (route.name === "platform") {
    if (route.platform === "Switch") return renderSwitch();
    return renderPlatform(route.platform, route.page);
  }
  if (route.name === "bundles-list") return renderBundlesList(route.platform);
  if (route.name === "ofertas") return renderOfertas(route.page);

  if (route.name === "info") return renderInfoPage(route.slug);
  if (route.name === "subscriptions") return renderSubscriptions(route.service);
  if (route.name === "reservaciones") return renderReservaciones();
  if (route.name === "reserva") return renderReserva(route.id);
  if (route.name === "buscar") return renderBusqueda(route.term, route.page);
  if (route.name === "categoria") return renderCategoria(route.genre, route.page);
  if (route.name === "resenas") return renderResenas();
  if (route.name === "cart") return renderCart();
  if (route.name === "cofre") return renderCofre();
  if (route.name === "combo") return renderCombo(route.precio);
  if (route.name === "entrega-inmediata") return renderEntregaInmediata();
  if (route.name === "remate") return renderRemate();
  if (route.name === "ranking") return renderRanking();
  if (route.name === "avisos") return renderAvisos();
  if (route.name === "tarjeta") return renderTarjeta();
  if (route.name === "login") return renderLogin();
  if (route.name === "crear-cuenta") return renderRegister();
  if (route.name === "completar-datos") return renderCompletarDatos();
  // Nombre, dos apellidos, celular y consola son obligatorios: si a la cuenta
  // le faltan (creada con Google o antes de que lo fueran), se piden primero.
  if (route.name === "mi-cuenta" && currentUser?.needs_profile) { navigate("/completar-datos"); return; }
  if (route.name === "mi-cuenta") return renderMyAccount();
  if (route.name === "admin") return renderAdmin();
  if (route.name === "notfound") return renderNotFound();
  return renderHome(route.page);
}

function renderNotFound() {
  setPageMeta("Página no encontrada | Rey Midas Digitales", "Esa página no existe en Rey Midas Digitales.");
  app.innerHTML = `
    <section class="container empty-state">
      <h2>Página no encontrada</h2>
      <p>Esa dirección no existe o cambió. Buscá tu juego en el catálogo.</p>
      <a class="cta" href="/">Ir al inicio</a>
    </section>`;
}

function renderHome(page = 1) {
  setPageMeta(
    "Rey Midas Digitales — Juegos PS5 / PS4 / Xbox / Switch en Costa Rica",
    "Comprá juegos digitales PS5, PS4, Xbox y Nintendo Switch en Costa Rica. Entrega inmediata por WhatsApp. Pagá con SINPE Móvil o transferencia."
  );
  setJsonLd({
    "@context": "https://schema.org",
    "@type": "Organization",
    "name": "Rey Midas Digitales",
    "url": "https://reymidascr.com",
    "logo": "https://reymidascr.com/assets/logo.png",
    "description": "Tienda de juegos digitales para PS5, PS4, Xbox y Nintendo Switch en Costa Rica.",
    "areaServed": { "@type": "Country", "name": "CR" },
    "contactPoint": {
      "@type": "ContactPoint",
      "telephone": `+${CONFIG.whatsapp}`,
      "contactType": "customer service",
      "availableLanguage": "Spanish"
    }
  });
  app.innerHTML = `
    ${heroHTML()}
    ${trustBarHTML()}
    <div class="container">
      <a class="trey-promo" href="/tarjeta">
        <span class="trey-promo-icono" aria-hidden="true">🎁</span>
        <span class="trey-promo-texto"><strong>Tarjetas de regalo Rey Midas</strong><span>Recargá y recibí hasta ₡6 000 extra · Regalala a quien querás</span></span>
        <span class="trey-promo-btn">Ver tarjetas</span>
      </a>
    </div>
    <section class="container catalog-section">
      <div class="section-title">
        <h2>Catálogo destacado</h2>
        <p>Tocá un juego para ver detalles y agregarlo al carrito.</p>
      </div>
      ${categoryCardsHTML()}
      ${toolbarHTML()}
      <div id="grid" class="grid"></div>
      <div id="pagination" class="pagination"></div>
    </section>
    ${howToHTML()}
    ${testimonialsHTML()}
    ${cyberStatsHTML()}
    ${faqInlineHTML(5)}
  `;
  mountHeroSlider();
  mountToolbar(null, page, "/");
  mountCyberStats();
}

async function renderPlatform(platform, page = 1) {
  setPageMeta(
    `Juegos ${platform} en Costa Rica | Rey Midas Digitales`,
    `Comprá juegos digitales de ${platform} en Costa Rica. Entrega inmediata por WhatsApp. Pago con SINPE Móvil o transferencia bancaria.`
  );
  const active = CONFIG.activePlatforms.includes(platform);
  if (!active) {
    app.innerHTML = `
      ${heroSlimHTML(platform)}
      <section class="container empty-state">
        <h2>Próximamente</h2>
        <p>Estamos por habilitar el catálogo de <strong>${escapeHtml(platform)}</strong>. Mientras tanto, escribinos por WhatsApp y te conseguimos el juego que necesités.</p>
        <a class="cta" href="https://wa.me/${CONFIG.whatsapp}" target="_blank" rel="noopener">Consultar por WhatsApp</a>
      </section>
    `;
    return;
  }
  // Xbox solo tiene juegos vía xbox-catalog.json (no hay scrape en vivo para
  // Xbox); si el catálogo completo todavía no llegó, esperamos en vez de
  // mostrar "0 juegos disponibles" un instante y que se autocorrija después.
  if (/^Xbox/.test(platform) && !fullCatalogLoaded) {
    app.innerHTML = `
      ${heroSlimHTML(platform)}
      <section class="container catalog-section">
        <div class="section-title"><h2>Juegos ${escapeHtml(platform)}</h2></div>
        <div class="status">Cargando catálogo...</div>
      </section>
    `;
    await ensureFullCatalog();
    const r = parseRoute();
    if (!(r.name === "platform" && r.platform === platform)) return;
  }
  const list = allGames.filter(g => g.platform.includes(platform));
  app.innerHTML = `
    ${heroSlimHTML(platform)}
    <section class="container catalog-section">
      <div class="section-title">
        <h2>Juegos ${escapeHtml(platform)}</h2>
        <p id="platform-count">${list.length} ${list.length === 1 ? "juego disponible" : "juegos disponibles"}</p>
      </div>
      ${toolbarHTML(false)}
      ${categoryChipsHTML(list)}
      <div id="grid" class="grid"></div>
      <div id="pagination" class="pagination"></div>
    </section>
  `;
  mountToolbar(list, page, `/plataforma/${platform}`, true);
  if (platform === 'PS4') { const v = document.querySelector('.ps4-arcade-video'); if (v) v.play().catch(()=>{}); }
  if (platform === 'PS5') { const v = document.querySelector('.ps5-banner-video'); if (v) v.play().catch(()=>{}); }
}

// Chips de categoría (género) — replican la navegación por categorías de la
// PlayStation Store. Solo mostramos las que realmente aparecen en la lista,
// usando los géneros que el scraper de PSN ya taggeó en cada juego.
function categoryChipsHTML(list) {
  const present = new Set();
  for (const g of list || []) {
    for (const t of (g.genres || [])) {
      if (GENRE_LABELS[t]) present.add(t);
    }
  }
  if (present.size < 2) return ""; // sin variedad real, no vale la pena
  const order = ["preventa", "estreno", "edicion", "accion", "aventura", "rpg", "shooter", "terror", "lucha", "carreras", "deportes", "estrategia", "infantiles"];
  const tags = order.filter(t => present.has(t));
  return `
    <div class="category-chips" id="categoryChips">
      <button class="cat-chip active" data-genre="">Todas las categorías</button>
      ${tags.map(t => `<button class="cat-chip" data-genre="${t}">${escapeHtml(GENRE_LABELS[t])}</button>`).join("")}
    </div>
  `;
}

// "PS5/PS4" → "PS5": para links a páginas de plataforma necesitamos UNA
// plataforma real (activePlatforms no incluye el combinado "PS5/PS4", así que
// /plataforma/PS5%2FPS4 caía en "Próximamente" y no dirigía a nada).
function primaryPlatform(platform) {
  const first = String(platform || "").split("/")[0].trim();
  return first || platform;
}

// Fila de "facetas" del producto (tipo, fecha de lanzamiento, clasificación por
// edad) — los datos que el scraper saca del Product de PSN. Solo muestra lo que
// realmente tiene; si el juego no trae ninguno, no renderiza nada.
function productFacetsHTML(g) {
  const bits = [];
  const TYPE_LABEL = { edition: "Edición especial", bundle: "Bundle", "full-game": "Juego completo" };
  if (TYPE_LABEL[g.type] && g.type !== "full-game") bits.push(`<span class="facet facet-type">${TYPE_LABEL[g.type]}</span>`);
  if (g.ageRating) bits.push(`<span class="facet">${escapeHtml(g.ageRating)}</span>`);
  if (g.releaseDate) {
    const d = new Date(g.releaseDate + "T00:00:00");
    const txt = isNaN(d.getTime()) ? g.releaseDate : d.toLocaleDateString("es-CR", { year: "numeric", month: "long", day: "numeric" });
    bits.push(`<span class="facet facet-date">${g.comingSoon ? "Disponible el " : "Lanzamiento: "}${escapeHtml(txt)}</span>`);
  }
  return bits.length ? `<div class="product-facets">${bits.join("")}</div>` : "";
}

async function renderProduct(id) {
  if (!loaded) {
    app.innerHTML = `<section class="container empty-state"><p>Cargando juego...</p></section>`;
    return;
  }
  let g = allGames.find(x => String(x.id) === String(id));
  // No está en el catálogo rápido (scrape en vivo + destacados + ofertas): puede
  // ser un juego que solo vive en ps-catalog/xbox-catalog. Antes de declararlo
  // "no encontrado" esperamos a que termine de llegar el catálogo completo
  // (crítico para links directos desde WhatsApp/buscadores a /producto/:id).
  if (!g && !fullCatalogLoaded) {
    app.innerHTML = `<section class="container empty-state"><p>Cargando juego...</p></section>`;
    await ensureFullCatalog();
    const r = parseRoute();
    if (!(r.name === "product" && String(r.id) === String(id))) return;
    g = allGames.find(x => String(x.id) === String(id));
  }
  if (!g) {
    app.innerHTML = `
      <section class="container empty-state">
        <h2>Juego no encontrado</h2>
        <p>El juego que buscás no está en nuestro catálogo activo.</p>
        <a class="cta" href="/">Volver al catálogo</a>
      </section>
    `;
    return;
  }
  const principal = g._manualPrices ? g.priceCRC_principal : principalCRC(g.priceUSD, g.platform);
  const secundaria = g._manualPrices ? g.priceCRC_secundaria : secundariaCRC(g.priceUSD, g.platform);

  // Similares priorizando mismo género/franquicia
  const gameGenres = new Set(g.genres || []);
  const similars = (allGames || [])
    .filter(x => x.platform === g.platform && String(x.id) !== String(g.id))
    .sort((a, b) => {
      const aScore = (a.genres || []).filter(t => gameGenres.has(t)).length;
      const bScore = (b.genres || []).filter(t => gameGenres.has(t)).length;
      return bScore - aScore;
    })
    .slice(0, 4);

  setPageMeta(
    `${g.title} — Rey Midas Digitales`,
    `Comprá ${g.title} para ${g.platform} en Costa Rica. ${principal != null ? `Desde ${formatCRC(principal)}.` : ""} Entrega inmediata por WhatsApp.`,
    g.imageUrl || undefined
  );
  setJsonLd({
    "@context": "https://schema.org",
    "@type": "Product",
    "name": g.title,
    "description": `Juego digital ${g.title} para ${g.platform}. Entrega inmediata por WhatsApp en Costa Rica.`,
    ...(g.imageUrl ? { "image": g.imageUrl } : {}),
    "brand": { "@type": "Brand", "name": g.platform.startsWith("Xbox") ? "Xbox" : "PlayStation" },
    "offers": principal != null ? {
      "@type": "Offer",
      "priceCurrency": "CRC",
      "price": String(principal),
      "availability": g.comingSoon ? "https://schema.org/PreOrder" : "https://schema.org/InStock",
      "seller": { "@type": "Organization", "name": "Rey Midas Digitales" }
    } : undefined
  });

  // Precio comparativo vs PSN (solo si hay precio original en USD)
  const origUSD = Number(g.originalPriceUSD) || Number(g.priceUSD) || 0;
  const psnCRC = origUSD > 0 ? Math.round(origUSD * CONFIG.pricing.exchangeRate) : 0;
  const savings = (psnCRC > 0 && principal != null && psnCRC > principal) ? psnCRC - principal : 0;
  const psnComparisonHTML = savings > 0 && /PS/i.test(g.platform) ? `
    <div class="psn-comparison">
      <div class="psn-row">
        <span class="psn-label">En PSN</span>
        <span class="psn-price psn-price--original">${formatCRC(psnCRC)}</span>
      </div>
      <div class="psn-row psn-row--ours">
        <span class="psn-label">Acá</span>
        <span class="psn-price psn-price--ours">${formatCRC(principal)}</span>
      </div>
      <div class="psn-savings">Ahorrás ${formatCRC(savings)} frente a PSN</div>
    </div>
  ` : "";

  app.innerHTML = `
    <section class="container product-page">
      <nav class="breadcrumb" aria-label="Migas de pan">
        <a href="/">Inicio</a>
        <span class="breadcrumb-sep">›</span>
        <a href="/plataforma/${encodeURIComponent(primaryPlatform(g.platform))}">${escapeHtml(g.platform)}</a>
        <span class="breadcrumb-sep">›</span>
        <span class="breadcrumb-current">${escapeHtml(g.title)}</span>
      </nav>

      <div class="product-grid">
        <div class="product-image">
          ${g.imageUrl ? `<img src="${escapeAttr(g.imageUrl)}" alt="${escapeAttr(g.title)}">` : `${placeholderHTML()}`}
          ${g.onSale && g.discount ? `<span class="badge-sale">-${g.discount}%</span>` : ""}
          ${g.comingSoon ? `<span class="badge-preventa">Preventa</span>` : ""}
          ${shareButtonHTML(g, principal, "product-share-btn")}
        </div>
        <div class="product-info">
          <span class="product-platform">${escapeHtml(g.platform)}</span>
          <h1>${escapeHtml(g.title)}</h1>
          ${consolesHTML(g)}
          ${productFacetsHTML(g)}

          <div class="product-tags">
            ${g.comingSoon ? `<span class="tag tag-stock">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="9 12 11 14 15 10"/></svg>
              En preventa
            </span>` : ""}
            <span class="tag tag-delivery" id="fichaEntregaTag">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              ${g.comingSoon ? "Entrega el día de lanzamiento" : "Entrega por WhatsApp"}
            </span>
            <span class="tag tag-warranty">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              Garantía
            </span>
          </div>

          <p class="product-desc">Juego digital para <strong>${escapeHtml(g.platform)}</strong>. Pagás por SINPE Móvil o transferencia bancaria y te entregamos el acceso por WhatsApp: en menos de 10 minutos si está en stock, o de 1 a 3 horas si es por pedido (lunes a sábado, 8am a 8pm). Sin envíos físicos.</p>

          <div class="price-options">
            ${principal != null ? `
              <div class="price-card principal">
                <div class="price-label">Cuenta Principal</div>
                <div class="price-amount">${formatCRC(principal)}</div>
                <div class="price-note">Jugás con tu usuario personal · Una sola consola · No necesita internet</div>
                <button class="price-cta" data-add="principal" data-id="${escapeAttr(g.id)}">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>
                  Agregar al carrito
                </button>
              </div>
            ` : ""}
            ${secundaria != null ? `
              <div class="price-card secundaria">
                <div class="price-label">Cuenta Secundaria</div>
                <div class="price-amount">${formatCRC(secundaria)}</div>
                <div class="price-note">Más económico · jugás con internet, desde la cuenta que te damos</div>
                <button class="price-cta" data-add="secundaria" data-id="${escapeAttr(g.id)}">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>
                  Agregar al carrito
                </button>
              </div>
            ` : ""}
          </div>

          ${psnComparisonHTML}

          <a class="cta-wa product-wa-link" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, me interesa el juego " + g.title + " (" + g.platform + "). ¿Sigue disponible?")}" target="_blank" rel="noopener">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M20.52 3.48A12 12 0 0 0 2.05 18.31L1 23l4.81-1.26A12 12 0 1 0 20.52 3.48zM12 21a9 9 0 0 1-4.59-1.26l-.33-.2-3.07.8.82-3-.21-.34A9 9 0 1 1 12 21zm5.07-6.74c-.28-.14-1.65-.81-1.9-.9s-.44-.14-.62.14-.71.9-.87 1.08-.32.21-.6.07a7.4 7.4 0 0 1-2.18-1.35 8.19 8.19 0 0 1-1.51-1.88c-.16-.28 0-.43.12-.57s.28-.32.42-.49a1.94 1.94 0 0 0 .28-.46.51.51 0 0 0 0-.49c-.07-.14-.62-1.51-.85-2.06s-.46-.46-.62-.47h-.53a1 1 0 0 0-.74.35 3.13 3.13 0 0 0-1 2.32 5.39 5.39 0 0 0 1.14 2.86 12.51 12.51 0 0 0 4.79 4.21 16.39 16.39 0 0 0 1.6.59 3.85 3.85 0 0 0 1.77.11 2.89 2.89 0 0 0 1.89-1.33 2.31 2.31 0 0 0 .17-1.33c-.07-.12-.26-.19-.54-.33z"/></svg>
            Consultar por WhatsApp
          </a>
        </div>
      </div>

      <section class="product-section rawg-section" id="rawg-info" data-title="${escapeAttr(g.title)}" data-platform="${escapeAttr(g.platform)}">
        ${renderRawgFallback(g)}
      </section>

      <section class="product-section">
        <h2 class="product-section-title">Sobre tu compra</h2>
        <div class="product-features">
          <div class="product-feature">
            <span class="pf-icon">${ICONS.zap}</span>
            <div>
              <strong>Entrega inmediata</strong>
              <span>En stock: menos de 10 min por WhatsApp. Lunes a sábado, 8am a 8pm.</span>
            </div>
          </div>
          <div class="product-feature">
            <span class="pf-icon">${ICONS.shield}</span>
            <div>
              <strong>Garantía real</strong>
              <span>Si la cuenta falla, te la reemplazamos sin costo (Principal: mientras la consola esté activada; Secundaria: 6 meses).</span>
            </div>
          </div>
          <div class="product-feature">
            <span class="pf-icon">${ICONS.card}</span>
            <div>
              <strong>Pago fácil</strong>
              <span>SINPE Móvil o transferencia bancaria. Sin tarjeta extranjera.</span>
            </div>
          </div>
          <div class="product-feature">
            <span class="pf-icon">${ICONS.chat}</span>
            <div>
              <strong>Soporte personalizado</strong>
              <span>Te ayudamos con la instalación por WhatsApp paso a paso.</span>
            </div>
          </div>
        </div>
      </section>

      ${testimonials.length ? `
        <section class="product-section">
          <div class="reviews-section-head">
            <h2 class="product-section-title">Lo que dicen nuestros clientes</h2>
            <div class="reviews-mini-summary">
              <span class="rsb-num small">${(reviewStats.averageRating || 0).toFixed(1)}</span>
              <span class="rsb-stars small">${"★".repeat(Math.round(reviewStats.averageRating))}</span>
              <span class="rsb-total small">${reviewStats.totalReviews} ${reviewStats.totalReviews === 1 ? "reseña" : "reseñas"} · <a class="rsb-fb" href="${FB_RESENAS}" target="_blank" rel="noopener">${reviewStats.facebookReviews ? `${reviewStats.facebookReviews} en Facebook` : "Ver más en Facebook"}</a></span>
            </div>
          </div>
          <div class="testimonials-grid product-reviews">
            ${testimonials.slice(0, 3).map(testimonialCardHTML).join("")}
          </div>
          <div class="testimonials-more">
            <a class="cta-secondary" href="/resenas">Ver todas las reseñas</a>
          </div>
        </section>
      ` : ""}

      ${similars.length ? `
        <section class="product-section">
          <h2 class="product-section-title">Juegos similares</h2>
          <div class="grid similars-grid">
            ${similars.map(cardHTML).join("")}
          </div>
        </section>
      ` : ""}
    </section>
  `;
  bindAddButtons(g);
  enrichGameFicha(g);
  if (!g.comingSoon) marcarStockFicha(g);
}

// La ficha lee el MISMO inventario que el carrito (entregaCarrito): si dice
// "Entrega inmediata" acá, el carrito dice lo mismo; una secundaria sin cupo
// sale como "Agotada" y no se puede agregar (antes la ficha decía "En stock"
// y el carrito después la rechazaba).
async function marcarStockFicha(g) {
  await ensureComboInventory().catch(() => null);
  if (parseRoute().name !== "product" || String(parseRoute().id) !== String(g.id)) return;
  const base = { id: g.id, title: g.title, platform: g.platform };
  const ePri = entregaCarrito({ ...base, modality: "principal" });
  const tag = document.getElementById("fichaEntregaTag");
  if (tag) {
    const svg = tag.querySelector("svg")?.outerHTML || "";
    tag.innerHTML = ePri === "inmediata"
      ? `${svg} En stock · Entrega inmediata`
      : `${svg} Por pedido · de 1 a 3 horas máximo`;
    tag.classList.toggle("tag-delivery--pedido", ePri !== "inmediata");
  }
  const card = document.querySelector(".price-card.secundaria");
  if (!card) return;
  if (entregaCarrito({ ...base, modality: "secundaria" }) !== "sin-secundaria") {
    const note = card.querySelector(".price-note");
    if (note && !card.querySelector(".price-stock")) note.insertAdjacentHTML("afterend", `<div class="price-stock">⚡ Disponible ya</div>`);
    return;
  }
  if (card.classList.contains("agotada")) return; // ya marcada (render repetido)
  card.classList.add("agotada");
  const btn = card.querySelector(".price-cta");
  if (btn) {
    const wa = `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(`Hola Rey Midas, ¿tienen cuenta SECUNDARIA de ${g.title} (${g.platform})?`)}`;
    btn.outerHTML = `<div class="price-agotada">Agotada por ahora</div>
      <a class="price-cta price-cta--wa" href="${wa}" target="_blank" rel="noopener">Avisarme por WhatsApp</a>`;
  }
}

// ============================================================
// Ficha del juego EN ESPAÑOL. Prioridad:
//   1) PlayStation Store (es-cr) si el juego tiene psnId — descripción,
//      distribuidora, géneros, fecha, capturas y VIDEO oficial, todo en español.
//   2) Vandal (vandal.elespanol.com) como respaldo por título (español).
//   3) RAWG/IGDB (inglés) como último recurso, vía enrichWithRawg().
// Cacheado en localStorage (vía readRawgCache/writeRawgCache) para no repetir.
// ============================================================

function fichaHasContent(f) {
  return !!(f && (f.description || (f.screenshots && f.screenshots.length) || f.videoUrl));
}

// El ID de PSN puede venir en game.psnId (destacados) o ser el propio game.id
// (juegos scrapeados en vivo, con formato "EP9000-CUSA..."/"UP...").
function gamePsnId(game) {
  if (game.psnId) return game.psnId;
  if (typeof game.id === "string" && /^[A-Z]{2}\d/.test(game.id)) return game.id;
  return null;
}

async function fetchPsnFicha(psnId) {
  const key = `psn-ficha:v3:${psnId}`;
  const cached = readRawgCache(key);
  if (cached !== undefined) return cached || null;
  let f = null;
  try {
    const r = await fetch(`/api/cover?psnId=${encodeURIComponent(psnId)}&full=1`);
    f = await r.json();
  } catch { f = null; }
  const value = fichaHasContent(f) ? f : null;
  writeRawgCache(key, value || { miss: true });
  return value;
}

async function fetchVandalFicha(title) {
  const key = `vandal-ficha:v3:${matchKey(title)}`;
  const cached = readRawgCache(key);
  if (cached !== undefined) return cached?.miss ? null : (cached || null);
  let f = null;
  try {
    const r = await fetch(`/api/cover?vandal=${encodeURIComponent(cleanTitleForRawg(title))}`);
    f = await r.json();
  } catch { f = null; }
  const value = fichaHasContent(f) ? f : null;
  writeRawgCache(key, value || { miss: true });
  return value;
}

async function enrichGameFicha(game) {
  const slot = document.getElementById("rawg-info");
  if (!slot) return;

  const f = { description: "", genres: [], publisher: "", developer: "", released: "", coverUrl: "", screenshots: [], videoUrl: "", _source: "" };

  // (A) Descripción/metadatos EN ESPAÑOL según la plataforma:
  //   - PlayStation: página de producto de PSN (JSON-LD).
  //   - Xbox: catálogo de Microsoft (trae descripción ES + capturas, sin cupo).
  const psnId = gamePsnId(game);
  if (psnId) {
    const psn = await fetchPsnFicha(psnId);
    if (slot.dataset.title !== game.title) return;
    if (psn) { mergeFicha(f, psn); if (psn.description) f._source = "PlayStation Store"; }
  }
  const xboxId = (typeof game.id === "string" && game.id.startsWith("xbox-")) ? game.id.slice(5) : "";
  if (xboxId && (!f.description || !f.screenshots.length)) {
    const xb = await fetchXboxFicha(xboxId);
    if (slot.dataset.title !== game.title) return;
    if (xb) { mergeFicha(f, xb); if (!f._source && xb.description) f._source = "Xbox"; }
  }
  if (!f.description) {
    const vandal = await fetchVandalFicha(game.title);
    if (slot.dataset.title !== game.title) return;
    if (vandal) { mergeFicha(f, vandal); if (!f._source && vandal.description) f._source = "Vandal"; }
  }

  // (B) CAPTURAS sin cupo: catálogo de Microsoft por título. La mayoría de los
  // juegos de PS son multiplataforma y están también en la tienda MS, así que de
  // acá salen las capturas (y descripción/géneros si aún faltan) sin gastar RAWG.
  if (!xboxId && !f.screenshots.length) {
    const ms = await fetchXboxFichaByTitle(game.title);
    if (slot.dataset.title !== game.title) return;
    if (ms) { mergeFicha(f, ms); if (!f._source && ms.description) f._source = "Xbox"; }
  }

  // (C) Último recurso (RAWG/IGDB, con cupo): solo si todavía falta algo.
  // Las imágenes son neutrales al idioma; PSN NO las expone en el HTML (las carga
  // por JS), así que las traemos de acá. La descripción de RAWG (inglés) solo se
  // usa si no hubo ninguna en español.
  if (!f.screenshots.length || !f.description || !f.genres.length) {
    const media = await fetchRawgMedia(game.title);
    if (slot.dataset.title !== game.title) return;
    if (media) {
      if (!f.screenshots.length) f.screenshots = media.screenshots || [];
      if (!f.genres.length) f.genres = media.genres || [];
      if (!f.developer) f.developer = media.developer || "";
      if (!f.publisher) f.publisher = media.publisher || "";
      if (!f.released) f.released = media.released || "";
      if (!f.description) { f.description = media.description || ""; if (!f._source) f._source = media._source || "RAWG.io"; }
    }
  }

  if (f.description || f.screenshots.length) {
    renderFichaEspanol(game, f);
    // Tráiler de YouTube en segundo plano (no bloquea la ficha; sin configurar nada).
    fetchTrailer(game.title).then(url => {
      if (url && slot.dataset.title === game.title) injectFichaVideo(game, url);
    });
    return;
  }
  // Nada disponible: ficha mínima existente.
  enrichWithRawg(game);
}

// Tráiler de YouTube para un título (vía /api/cover?youtube=). Cacheado.
async function fetchTrailer(title) {
  const key = `yt-trailer:v1:${matchKey(title)}`;
  const cached = readRawgCache(key);
  if (cached !== undefined) return cached?.miss ? "" : (cached || "");
  let url = "";
  try {
    const r = await fetch(`/api/cover?youtube=${encodeURIComponent(cleanTitleForRawg(title))}`);
    url = (await r.json())?.embedUrl || "";
  } catch { url = ""; }
  writeRawgCache(key, url || { miss: true });
  return url;
}

// Vuelca en dst los campos de src que dst aún no tenga (sin pisar lo ya resuelto).
function mergeFicha(dst, src) {
  if (!src) return;
  if (src.description && !dst.description) dst.description = src.description;
  if (src.coverUrl && !dst.coverUrl) dst.coverUrl = src.coverUrl;
  if (src.videoUrl && !dst.videoUrl) dst.videoUrl = src.videoUrl;
  if (src.screenshots?.length && !dst.screenshots.length) dst.screenshots = src.screenshots;
  if (src.genres?.length && !dst.genres.length) dst.genres = src.genres;
  if (src.publisher && !dst.publisher) dst.publisher = src.publisher;
  if (src.developer && !dst.developer) dst.developer = src.developer;
  if (src.released && !dst.released) dst.released = src.released;
}

// Ficha de Xbox por ID (descripción ES + capturas) desde el catálogo de Microsoft.
async function fetchXboxFicha(xboxId) {
  const key = `xbox-ficha:v1:${xboxId}`;
  const cached = readRawgCache(key);
  if (cached !== undefined) return cached?.miss ? null : cached;
  let f = null;
  try {
    const r = await fetch(`/api/cover?xboxId=${encodeURIComponent(xboxId)}`);
    f = await r.json();
  } catch { f = null; }
  const value = fichaHasContent(f) ? f : null;
  writeRawgCache(key, value || { miss: true });
  return value;
}

// Capturas (sin cupo) buscando el juego por título en el catálogo de Microsoft.
async function fetchXboxFichaByTitle(title) {
  const key = `ms-ficha:v1:${matchKey(title)}`;
  const cached = readRawgCache(key);
  if (cached !== undefined) return cached?.miss ? null : cached;
  let f = null;
  try {
    const r = await fetch(`/api/cover?xboxSearch=${encodeURIComponent(cleanTitleForRawg(title))}`);
    f = await r.json();
  } catch { f = null; }
  const value = fichaHasContent(f) ? f : null;
  writeRawgCache(key, value || { miss: true });
  return value;
}

// Capturas + metadatos desde la base de datos de juegos (RAWG, IGDB de respaldo).
// Neutral al idioma: completa lo que PSN no expone (capturas). Cacheado.
async function fetchRawgMedia(title) {
  const key = `rawg-media:v1:${matchKey(title)}`;
  const cached = readRawgCache(key);
  if (cached !== undefined) return cached?.miss ? null : cached;

  let media = null;
  if (!rawgQuotaExhausted()) {
    const json = await rawgFetch(`/api/rawg?mode=search&q=${encodeURIComponent(cleanTitleForRawg(title))}&page_size=1`);
    const hit = json?.games?.[0];
    if (hit) {
      media = {
        screenshots: (hit.shortScreenshots || []).filter(Boolean).slice(0, 4),
        genres: hit.genres || [], developer: "", publisher: "",
        released: hit.released || "", description: "", videoUrl: "", _source: "RAWG.io",
      };
      if (hit.slug) {
        const dj = await rawgFetch(`/api/rawg?mode=detail&id=${encodeURIComponent(hit.slug)}`);
        const d = dj?.game;
        if (d) {
          media.developer = (d.developers || [])[0] || "";
          media.publisher = (d.publishers || [])[0] || "";
          if (d.released) media.released = d.released;
          if (d.description) media.description = d.description;
        }
      }
    }
  }
  if (!media && !igdbUnavailable()) {
    const json = await igdbFetch(`/api/rawg?mode=igdb-detail&id=${encodeURIComponent(cleanTitleForRawg(title))}`);
    const g = json?.game;
    if (g) {
      media = {
        screenshots: (g.shortScreenshots || []).filter(Boolean).slice(0, 4),
        genres: g.genres || [], developer: (g.developers || [])[0] || "",
        publisher: (g.publishers || [])[0] || "", released: g.released || "",
        description: g.description || "", videoUrl: "", _source: "IGDB.com",
      };
    }
  }
  writeRawgCache(key, media || { miss: true });
  return media;
}

// Renderiza la ficha en español (PSN/Vandal) en las dos secciones de la página.
function renderFichaEspanol(game, f) {
  const desc = (f.description || "").trim();
  const shortDesc = desc.length > 600 ? desc.slice(0, 600).replace(/\s+\S*$/, "") + "…" : desc;
  const genres = (f.genres || []).slice(0, 6);
  const shots = (f.screenshots || []).filter(Boolean).slice(0, 4);
  const cover = game.imageUrl || f.coverUrl || "";

  const metaList = `
    <ul class="rawg-meta">
      ${f.developer ? `<li><span>Desarrollador</span><strong>${escapeHtml(f.developer)}</strong></li>` : ""}
      ${f.publisher && f.publisher !== f.developer ? `<li><span>Distribuidora</span><strong>${escapeHtml(f.publisher)}</strong></li>` : ""}
      ${f.released ? `<li><span>Lanzamiento</span><strong>${escapeHtml(f.released)}</strong></li>` : ""}
      ${genres.length ? `<li><span>Géneros</span><strong>${genres.map(escapeHtml).join(" · ")}</strong></li>` : ""}
    </ul>`;

  const shotsHtml = shots.length ? `
    <div class="rawg-shots">
      ${shots.map(s => `<img loading="lazy" src="${escapeAttr(s)}" alt="Captura de ${escapeAttr(game.title)}">`).join("")}
    </div>` : "";

  const slot = document.getElementById("rawg-info");
  if (slot && slot.dataset.title === game.title) {
    slot.innerHTML = `
      <div class="rawg-head">
        <h2 class="product-section-title">Acerca de ${escapeHtml(game.title)}</h2>
      </div>
      ${shortDesc ? `<p class="rawg-desc">${escapeHtml(shortDesc)}</p>` : ""}
      ${metaList}
      <div class="ficha-video-slot"></div>
      ${shotsHtml}
      <p class="rawg-credit">Información del juego cortesía de ${escapeHtml(f._source || "PlayStation Store")}</p>`;
    // CSP bloquea onerror inline → ocultamos las capturas rotas vía JS.
    slot.querySelectorAll(".rawg-shots img").forEach(img =>
      img.addEventListener("error", () => img.remove()));
  }

  const sobre = document.getElementById("game-sobre-slot");
  if (sobre && sobre.dataset.title === game.title) {
    sobre.innerHTML = `
      ${shortDesc ? `<p class="rawg-desc">${escapeHtml(shortDesc)}</p>` : ""}
      ${metaList}`;
  }
}

// Inserta el tráiler de YouTube en el hueco reservado de la ficha (sin re-render).
function injectFichaVideo(game, embedUrl) {
  const slot = document.getElementById("rawg-info");
  if (!slot || slot.dataset.title !== game.title) return;
  const holder = slot.querySelector(".ficha-video-slot");
  if (!holder || holder.querySelector("iframe")) return;
  holder.innerHTML = `
    <div class="ficha-video">
      <iframe src="${escapeAttr(embedUrl)}" title="Tráiler de ${escapeAttr(game.title)}"
        loading="lazy" referrerpolicy="strict-origin-when-cross-origin"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowfullscreen></iframe>
    </div>`;
}

// ============================================================
// RAWG: enriquece la ficha del juego con metadatos reales
// (descripción, Metacritic, dev, géneros, screenshots). Cacheado en
// localStorage por 30 días para no quemar el cupo de 20k req/mes.
// El match es por título limpiado (sin ™, sin "Edition", etc.).
// ============================================================
const RAWG_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

async function enrichWithRawg(game) {
  const slot = document.getElementById("rawg-info");
  if (!slot) return;
  if (slot.dataset.title !== game.title) return; // navegó a otro juego mientras tanto

  const cleaned = cleanTitleForRawg(game.title);
  const cacheKey = `rawg:${cleaned.toLowerCase()}`;
  let data = readRawgCache(cacheKey);

  if (!data) {
    if (rawgQuotaExhausted()) {
      // Sin cupo de RAWG: intentar portada desde IGDB (si configurado).
      if (!game.imageUrl) {
        const fallbackCover = await fetchPortraitCover(game.title);
        if (fallbackCover) {
          game.imageUrl = fallbackCover;
          if (slot.dataset.title !== game.title) return;
          const productImg = document.querySelector(".product-image img, .product-image .placeholder");
          if (productImg && productImg.tagName !== "IMG") {
            const img = new Image();
            img.src = fallbackCover;
            img.alt = game.title;
            productImg.replaceWith(img);
          }
        }
      }
      // Intentar ficha completa desde IGDB si está configurado
      if (!igdbUnavailable()) {
        const igdbCacheKey = `igdb:${cleaned.toLowerCase()}`;
        let igdbData = readRawgCache(igdbCacheKey);
        if (!igdbData) {
          const json = await igdbFetch(`/api/rawg?mode=igdb-detail&id=${encodeURIComponent(cleaned)}`);
          igdbData = json?.game || null;
          writeRawgCache(igdbCacheKey, igdbData || { miss: true });
        }
        if (igdbData && !igdbData.miss) {
          if (slot.dataset.title !== game.title) return;
          slot.innerHTML = renderRawgSection({ ...igdbData, _source: "igdb" });
          const sobreSlot = document.getElementById("game-sobre-slot");
          if (sobreSlot && sobreSlot.dataset.title === game.title) {
            sobreSlot.innerHTML = renderSobreJuego({ ...igdbData, _source: "igdb" });
          }
          if (igdbData.imageUrl && !game.imageUrl) {
            game.imageUrl = igdbData.imageUrl;
            const productImg = document.querySelector(".product-image img, .product-image .placeholder");
            if (productImg && productImg.tagName !== "IMG") {
              const img = new Image();
              img.src = igdbData.imageUrl;
              img.alt = game.title;
              productImg.replaceWith(img);
            }
          }
        }
      }
      return;
    }
    const json = await rawgFetch(`/api/rawg?mode=search&q=${encodeURIComponent(cleaned)}&page_size=1`);
    if (json === null) return; // sin datos / cupo agotado: no cachear, reintentar luego
    const hit = json?.games?.[0];
    if (!hit) {
      writeRawgCache(cacheKey, { miss: true });
      return;
    }
    // El search trae info parcial. Pedimos el detail por slug para descripción larga.
    const detailJson = await rawgFetch(`/api/rawg?mode=detail&id=${encodeURIComponent(hit.slug)}`);
    data = {
      ...hit,
      ...(detailJson?.game || {}),
      // screenshots vienen del listItem (short_screenshots) — el detail no los trae
      shortScreenshots: hit.shortScreenshots || [],
    };
    writeRawgCache(cacheKey, data);
  }
  if (data?.miss) return;
  // Re-check por si el usuario ya navegó a otro juego durante el fetch
  if (slot.dataset.title !== game.title) return;
  slot.innerHTML = renderRawgSection(data);

  // Actualizar "Sobre este juego" con descripción e info real del juego
  const sobreSlot = document.getElementById("game-sobre-slot");
  if (sobreSlot && sobreSlot.dataset.title === game.title) {
    sobreSlot.innerHTML = renderSobreJuego(data);
  }

  // Portada si el juego no traía imagen del scraper. Preferimos IGDB (vertical)
  // sobre el background_image apaisado de RAWG (último recurso).
  if (!game.imageUrl) {
    const cover = (await fetchPortraitCover(game.title)) || data.imageUrl || "";
    if (cover) {
      game.imageUrl = cover;
      if (slot.dataset.title !== game.title) return;
      const productImg = document.querySelector(".product-image img, .product-image .placeholder");
      if (productImg && productImg.tagName !== "IMG") {
        const img = new Image();
        img.src = cover;
        img.alt = game.title;
        productImg.replaceWith(img);
      }
    }
  }
}

// Géneros que el scraper de PSN guarda normalizados (sin tilde, minúsculas).
// Acá los volvemos a una etiqueta presentable para la ficha.
const GENRE_LABELS = {
  // Facetas tipo PS Store (no son géneros, pero se filtran igual):
  preventa: "Preventas", estreno: "Novedades", edicion: "Ediciones",
  // Géneros:
  accion: "Acción", aventura: "Aventura", terror: "Terror", rpg: "RPG",
  deportes: "Deportes", carreras: "Carreras", shooter: "Shooter",
  lucha: "Lucha", estrategia: "Estrategia", infantiles: "Infantil",
};

// Tarjetas de categoría en colores para el inicio. Cada una linkea a
// /categoria/<tag>. El color sale de la clase cat-card--<tag> en style.css.
const HOME_CATEGORIES = [
  { tag: "accion", icon: "💥" },
  { tag: "aventura", icon: "🗺️" },
  { tag: "rpg", icon: "⚔️" },
  { tag: "shooter", icon: "🎯" },
  { tag: "terror", icon: "👻" },
  { tag: "deportes", icon: "⚽" },
  { tag: "carreras", icon: "🏎️" },
  { tag: "lucha", icon: "🥊" },
  { tag: "estrategia", icon: "♟️" },
  { tag: "infantiles", icon: "🧸" },
];

function categoryCardsHTML(activeGenre) {
  return `
    <div class="category-nav-bar${activeGenre !== undefined ? " category-nav-bar--sticky" : ""}">
      <div class="category-nav-row">
        ${HOME_CATEGORIES.map(c => `
          <a class="cat-pill cat-card--${c.tag}${activeGenre === c.tag ? " cat-pill--active" : ""}" href="/categoria/${c.tag}">${escapeHtml(GENRE_LABELS[c.tag] || c.tag)}</a>
        `).join("")}
      </div>
    </div>
  `;
}

// Ficha mínima construida con lo que ya scrapeamos (plataforma, géneros,
// oferta). Se muestra al instante para que la sección "información del juego"
// nunca quede vacía; si RAWG matchea después, enrichWithRawg() la reemplaza
// por la versión rica (descripción, Metacritic, screenshots).
function renderRawgFallback(g) {
  const genres = (g.genres || [])
    .map(t => GENRE_LABELS[t] || (t ? t[0].toUpperCase() + t.slice(1) : ""))
    .filter(Boolean);
  return `
    <div class="rawg-head">
      <h2 class="product-section-title">Ficha del juego</h2>
    </div>
    <ul class="rawg-meta">
      <li><span>Plataforma</span><strong>${escapeHtml(g.platform)}</strong></li>
      ${genres.length ? `<li><span>Géneros</span><strong>${genres.map(escapeHtml).join(" · ")}</strong></li>` : ""}
      <li><span>Formato</span><strong>Digital</strong></li>
      ${g.onSale && g.discount ? `<li><span>Descuento</span><strong>-${g.discount}%</strong></li>` : ""}
    </ul>
  `;
}

function renderRawgSection(d) {
  const desc = (d.description || "").trim();
  const shortDesc = desc.length > 600 ? desc.slice(0, 600).replace(/\s+\S*$/, "") + "…" : desc;
  const meta = d.metacritic;
  const metaClass = meta >= 75 ? "meta-good" : meta >= 50 ? "meta-mid" : "meta-bad";
  const devs = (d.developers || []).slice(0, 2).join(", ");
  const pubs = (d.publishers || []).slice(0, 2).join(", ");
  const genres = (d.genres || []).slice(0, 5);
  const shots = (d.shortScreenshots || []).filter(Boolean).slice(0, 4);

  return `
    <div class="rawg-head">
      <h2 class="product-section-title">Acerca de ${escapeHtml(d.title || "")}</h2>
      ${meta ? `<span class="meta-badge ${metaClass}" title="Metacritic">${meta}</span>` : ""}
    </div>
    ${shortDesc ? `<p class="rawg-desc">${escapeHtml(shortDesc)}</p>` : ""}
    <ul class="rawg-meta">
      ${devs ? `<li><span>Desarrollador</span><strong>${escapeHtml(devs)}</strong></li>` : ""}
      ${pubs && pubs !== devs ? `<li><span>Distribuidora</span><strong>${escapeHtml(pubs)}</strong></li>` : ""}
      ${d.released ? `<li><span>Lanzamiento</span><strong>${escapeHtml(d.released)}</strong></li>` : ""}
      ${d.esrb ? `<li><span>ESRB</span><strong>${escapeHtml(d.esrb)}</strong></li>` : ""}
      ${genres.length ? `<li><span>Géneros</span><strong>${genres.map(escapeHtml).join(" · ")}</strong></li>` : ""}
    </ul>
    ${shots.length ? `
      <div class="rawg-shots">
        ${shots.map(s => `<img loading="lazy" src="${escapeAttr(s)}" alt="Captura de ${escapeAttr(d.title || "")}">`).join("")}
      </div>
    ` : ""}
    <p class="rawg-credit">Información del juego cortesía de ${d._source === "igdb" ? "IGDB.com" : "RAWG.io"}</p>
  `;
}

function renderSobreJuego(d) {
  const desc = (d.description || "").trim();
  const shortDesc = desc.length > 500 ? desc.slice(0, 500).replace(/\s+\S*$/, "") + "…" : desc;
  const meta = d.metacritic;
  const metaClass = meta >= 75 ? "meta-good" : meta >= 50 ? "meta-mid" : "meta-bad";
  const devs = (d.developers || []).slice(0, 2).join(", ");
  const pubs = (d.publishers || []).slice(0, 2).join(", ");
  const genres = (d.genres || []).slice(0, 5).map(escapeHtml).join(" · ");

  return `
    ${shortDesc ? `<p class="rawg-desc">${escapeHtml(shortDesc)}</p>` : ""}
    <ul class="rawg-meta" style="margin-bottom:0">
      ${d.released ? `<li><span>Lanzamiento</span><strong>${escapeHtml(d.released)}</strong></li>` : ""}
      ${devs ? `<li><span>Desarrollador</span><strong>${escapeHtml(devs)}</strong></li>` : ""}
      ${pubs && pubs !== devs ? `<li><span>Distribuidora</span><strong>${escapeHtml(pubs)}</strong></li>` : ""}
      ${genres ? `<li><span>Géneros</span><strong>${genres}</strong></li>` : ""}
      ${d.esrb ? `<li><span>Clasificación ESRB</span><strong>${escapeHtml(d.esrb)}</strong></li>` : ""}
      ${meta ? `<li><span>Metacritic</span><strong><span class="meta-badge ${metaClass}" style="display:inline-block;vertical-align:middle">${meta}</span></strong></li>` : ""}
    </ul>
  `;
}

function cleanTitleForRawg(t) {
  return String(t || "")
    .replace(/[™®©]/g, "")
    .replace(/\s*\[(PS5|PS4|XBOX|Xbox|Series X\|S|Series X)\]/gi, "")
    // Marcadores de plataforma que PSN mete en el título ("PS4 & PS5",
    // "para PS4 y PS5", "(PS4™ y PS5™)"): no son parte del nombre del juego.
    .replace(/\s*[([]?\s*(?:para\s+)?PS4\s*(?:&|y)\s*PS5\s*[)\]]?/gi, "")
    .replace(/\s*[([]?\s*(?:para\s+)?PS5\s*(?:&|y)\s*PS4\s*[)\]]?/gi, "")
    .replace(/\b(Standard|Deluxe|Ultimate|Gold|Premium|Definitive|Complete|GOTY|Game of the Year|Collector'?s)\s+Edition\b/gi, "")
    // Ediciones localizadas: la tienda es-CR devuelve "Edición Deluxe",
    // "Edición Juego del Año", "Edición Definitiva"… y sin esto el sistema creía
    // que eran juegos totalmente distintos al del catálogo en inglés.
    .replace(/\b(?:Edici[oó]n|Edi[cç][ãa]o|[ÉE]dition|Edizione)\s+(?:de\s+|del\s+|digital\s+|super\s+)*(?:Deluxe|lujo|Definitiva|Completa|Completo|Est[áa]ndar|Especial|Coleccionista|Pr[ée]mium|Premium|Ultimate|Gold|Oro|GOTY|Juego\s+del\s+A[ñn]o)\b/gi, "")
    // Turco ("GOTY Sürümü"): aparece en el catálogo de Xbox.
    .replace(/\s*\b(?:GOTY|Deluxe|Ultimate|Standart|Gold|Premium)?\s*S[uü]r[uü]m[uü]*/gi, "")
    .replace(/\b(Cross[- ]?Gen Bundle|Bundle|Pack)\b/gi, "")
    .replace(/\s*[-–—:]\s*$/, "") // separador huérfano que queda al sacar el sufijo
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Deriva el nombre de la edición a partir del SKU de PSN (el último segmento
// del id suele codificarla: ...-TITANBUNDLEDELUX, ...-ULTIMATEEDITION0, etc.).
// Devuelve null si no reconoce ninguna palabra clave.
function editionKeywordFromId(id) {
  const tail = String(id || "").split("-").pop().toUpperCase();
  if (/ULTIMATE/.test(tail)) return "Edición Ultimate";
  if (/DELUXE|DELUX|DLX/.test(tail)) return "Edición Deluxe";
  if (/PREMIUM/.test(tail)) return "Edición Premium";
  if (/COLLECTOR/.test(tail)) return "Edición Coleccionista";
  if (/GOTY|GAMEOFTHEYEAR/.test(tail)) return "Edición GOTY";
  if (/COMPLETE/.test(tail)) return "Edición Completa";
  if (/\bGOLD\b|GOLDED/.test(tail)) return "Edición Gold";
  if (/CLASSIC/.test(tail)) return "Clásico";
  if (/STANDARD|STND/.test(tail)) return "Edición Estándar";
  return null;
}

// Lee la edición directamente del TÍTULO visible, en español o inglés (PSN
// es-CR devuelve "Edición Juego del Año", el catálogo de Xbox a veces viene en
// otro idioma). Devuelve null si el título no menciona ninguna edición — eso
// significa que es la versión base.
function editionLabelFromTitle(title) {
  const t = String(title || "");
  if (/juego\s+del\s+a[ñn]o|game\s+of\s+the\s+year|\bGOTY\b/i.test(t)) return "Edición Juego del Año";
  if (/\bdeluxe\b|de\s+lujo\b/i.test(t)) return "Edición Deluxe";
  if (/\bultimate\b/i.test(t)) return "Edición Ultimate";
  if (/\bgold\b|\boro\b/i.test(t)) return "Edición Gold";
  if (/\bpr[ée]mium\b/i.test(t)) return "Edición Premium";
  if (/\bcoleccionista\b|\bcollector'?s?\b/i.test(t)) return "Edición Coleccionista";
  if (/\bdefinitiv[ao]\b|\bdefinitive\b/i.test(t)) return "Edición Definitiva";
  if (/\bcomplet[ao]\b|\bcomplete\b/i.test(t)) return "Edición Completa";
  if (/\bespecial\b|\bspecial\b/i.test(t)) return "Edición Especial";
  if (/\best[áa]ndar\b|\bstandard\b/i.test(t)) return "Edición Estándar";
  return null;
}

// Cuando un mismo juego (misma plataforma) tiene varias versiones y al menos
// una dice su edición en el título, marcamos la que NO dice nada como "Edición
// Estándar". Sin esto quedaban dos tarjetas con la MISMA portada y el mismo
// nombre a precios distintos (base vs GOTY) y parecían un error de precio.
// No toca ofertas manuales ni el catálogo curado, ni títulos que ya indican su
// edición. Se ejecuta DESPUÉS de deduplicar.
function labelBaseEditions(list) {
  const byGame = new Map();
  for (const g of list) {
    if (!g || !g.title || g._manualPrices) continue;
    const key = matchKey(g.title) + "||" + (g.platform || "");
    if (!byGame.has(key)) byGame.set(key, []);
    byGame.get(key).push(g);
  }
  for (const group of byGame.values()) {
    if (group.length < 2) continue;
    const labeled = group.filter(g => editionLabelFromTitle(g.title));
    // Solo aclaramos si conviven una versión con edición explícita y otra sin
    // ella; si ninguna la dice, no inventamos etiquetas.
    if (!labeled.length || labeled.length === group.length) continue;
    for (const g of group) {
      if (editionLabelFromTitle(g.title)) continue;
      const fromSku = editionKeywordFromId(g.id);
      g.title = `${g.title} — ${fromSku || "Edición Estándar"}`;
    }
  }
  return list;
}

// Desambigua ediciones que comparten EXACTAMENTE el mismo título visible y
// plataforma pero tienen precios distintos (Standard / Deluxe / Bundle…): sin
// esto se ven como "el mismo juego a 2-3 precios". Renombra cada variante según
// su versión (del SKU cuando se puede; si no, por tipo y rango de precio) y deja
// la más barata/base con el título limpio. Muta el título para mostrar. No toca
// ofertas manuales ni curados. Se ejecuta DESPUÉS de deduplicar y filtrar.
function disambiguateEditions(list) {
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI"];
  const byTP = new Map();
  for (const g of list) {
    if (!g || !g.title || g._manualPrices || g._featured) continue;
    const key = g.title.trim().toLowerCase() + "||" + (g.platform || "");
    if (!byTP.has(key)) byTP.set(key, []);
    byTP.get(key).push(g);
  }
  for (const group of byTP.values()) {
    if (group.length < 2) continue;
    const prices = new Set(group.map(g => g.priceUSD));
    if (prices.size < 2) continue; // idénticos: ya los colapsó la dedup
    const arr = [...group].sort((a, b) => (a.priceUSD || 0) - (b.priceUSD || 0));
    let baseUsed = false;
    const suffix = new Map();
    for (const g of arr) {
      let s = editionKeywordFromId(g.id);
      if (!s) {
        if (g.type === "bundle") s = "Bundle";
        else if (g.type === "edition") s = "Edición Especial";
        else if (!baseUsed) { baseUsed = true; s = null; } // full-game más barato = base
        else s = "Edición Completa";
      }
      suffix.set(g, s);
    }
    // Si un mismo sufijo queda repetido, numerarlo por precio ascendente.
    const bySuffix = new Map();
    for (const g of arr) {
      const s = suffix.get(g);
      if (s == null) continue;
      if (!bySuffix.has(s)) bySuffix.set(s, []);
      bySuffix.get(s).push(g);
    }
    for (const [s, members] of bySuffix) {
      if (members.length < 2) continue;
      members.forEach((g, i) => suffix.set(g, `${s} ${ROMAN[i + 1] || (i + 1)}`));
    }
    for (const g of arr) {
      const s = suffix.get(g);
      if (s) g.title = `${g.title} — ${s}`;
    }
  }
  return list;
}

// ============================================================
// Circuit breaker de RAWG.
// Cuando se agota el cupo mensual de la API (HTTP 401 "monthly limit reached",
// 429 rate-limit, o {quota:true} desde /api/rawg) dejamos de pedirle más a RAWG
// por el resto de la sesión. Esto evita el bucle de errores en consola que se
// dispara cuando cada juego visible intenta enriquecerse, y no quema cupo de más.
// Se auto-resetea pasados RAWG_COOLDOWN_MS por si el cupo se renueva.
// ============================================================
const RAWG_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24h — el cupo es mensual, no tiene sentido reintentar en 15 min

// La marca vive en localStorage (antes sessionStorage): así una visita nueva o
// una pestaña nueva tampoco vuelve a preguntar mientras dure la pausa.
function pausaHasta(key) {
  try {
    const until = Number(localStorage.getItem(key) || 0);
    if (!until) return false;
    if (Date.now() > until) { localStorage.removeItem(key); return false; }
    return true;
  } catch { return false; }
}
function pausar(key, ms) {
  try { localStorage.setItem(key, String(Date.now() + ms)); } catch {}
}

function rawgQuotaExhausted() { return pausaHasta("rawg-quota-until"); }

function markRawgQuotaExhausted() {
  if (rawgQuotaExhausted()) return;
  pausar("rawg-quota-until", RAWG_COOLDOWN_MS);
  console.warn("[RAWG] Cupo de la API agotado — se pausan las consultas de metadatos hasta que se renueve.");
}

// Primer pedido de la visita como sonda: los demás esperan su respuesta. Sin
// esto, la grilla disparaba 10–17 pedidos a la vez y todos volvían con "sin
// clave"/"cupo agotado" antes de que el freno alcanzara a activarse.
// (sonda guarda la promesa en la propia función: son declaraciones, así se
// pueden llamar desde cualquier parte del archivo sin importar el orden.)
async function sondear(sonda, pausado, pedir, url) {
  if (pausado()) return null;
  if (sonda.p) { await sonda.p; if (pausado()) return null; return pedir(url); }
  let listo; sonda.p = new Promise(r => { listo = r; });
  try { return await pedir(url); } finally { listo(); }
}

// Wrapper de fetch para RAWG con circuit breaker. Devuelve el JSON parseado,
// o null si el cupo está agotado, hubo error de red, o la respuesta indica que
// se alcanzó el límite. Los callers tratan null como "sin datos" y no cachean.
function rawgFetch(url) { return sondear(rawgFetch, rawgQuotaExhausted, rawgPedir, url); }
async function rawgPedir(url) {
  let r;
  try { r = await fetch(url); } catch { return null; }
  if (r.status === 401 || r.status === 429) { markRawgQuotaExhausted(); return null; }
  let json = null;
  try { json = await r.json(); } catch { return null; }
  if (json && json.success === false && (json.quota || /\b(401|429|limit|límite|reached)\b/i.test(json.error || ""))) {
    markRawgQuotaExhausted();
    return null;
  }
  return json;
}

// ============================================================
// Circuit breaker para IGDB — fallback gratuito cuando RAWG agota su cupo.
// IGDB (Internet Game Database, propiedad de Twitch/Amazon) no tiene cupo
// mensual: solo límite de 4 req/seg, muy superior a los 20k req/mes de RAWG.
// Requiere IGDB_CLIENT_ID + IGDB_CLIENT_SECRET en Vercel (dev.twitch.tv).
// ============================================================
const IGDB_COOLDOWN_MS = 60 * 60 * 1000; // 1h si IGDB falla temporalmente

function igdbUnavailable() { return pausaHasta("igdb-until"); }

// ms: 1 h si falló de paso; 24 h si el servidor dice que IGDB no está
// configurado (no va a cambiar en un rato).
function markIgdbUnavailable(ms = IGDB_COOLDOWN_MS) {
  if (igdbUnavailable()) return;
  pausar("igdb-until", ms);
  console.warn("[IGDB] API no disponible — se pausan las consultas.");
}

function igdbFetch(url) { return sondear(igdbFetch, igdbUnavailable, igdbPedir, url); }
async function igdbPedir(url) {
  let r;
  try { r = await fetch(url); } catch { return null; }
  if (r.status === 401 || r.status === 429 || r.status === 503) { markIgdbUnavailable(); return null; }
  let json = null;
  try { json = await r.json(); } catch { return null; }
  if (json?.success === false && json?.quota) { markIgdbUnavailable(RAWG_COOLDOWN_MS); return null; }
  return json;
}

// Obtiene la portada de IGDB para un título. Usa el mismo almacén de caché que RAWG.
async function fetchCoverFromIgdb(title) {
  const key = `igdb-cover:${matchKey(title)}`;
  let cover = readRawgCache(key);
  if (cover !== undefined) return cover || "";
  if (igdbUnavailable()) return "";
  const json = await igdbFetch(`/api/rawg?mode=igdb-search&q=${encodeURIComponent(cleanTitleForRawg(title))}`);
  cover = json?.games?.[0]?.imageUrl || "";
  writeRawgCache(key, cover);
  return cover;
}

// ============================================================
// Mejor carátula disponible como fallback (cuando PSN no resolvió la portada).
// Usa IGDB (cover_big_2x = 528×748, box art real, alta resolución).
// Si IGDB no responde o no tiene el juego, devuelve "".
async function fetchPortraitCover(title) {
  if (igdbUnavailable()) return "";
  return fetchCoverFromIgdb(title);
}


const RAWG_MISS_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 días para misses (se reintenta más rápido)

function readRawgCache(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    if (!parsed?._ts) return undefined;
    const ttl = parsed.data?.miss ? RAWG_MISS_TTL_MS : RAWG_CACHE_TTL_MS;
    if (Date.now() - parsed._ts > ttl) {
      localStorage.removeItem(key);
      return undefined;
    }
    return parsed.data; // puede ser null (consulta hecha, sin resultado)
  } catch { return undefined; }
}

function writeRawgCache(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify({ _ts: Date.now(), data }));
  } catch {
    // localStorage lleno: liberá entradas viejas de rawg:
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith("rawg:")) localStorage.removeItem(k);
      }
      localStorage.setItem(key, JSON.stringify({ _ts: Date.now(), data }));
    } catch { /* nada que hacer */ }
  }
}


// Index los juegos scrapeados por título normalizado para lookup O(1).
// Algunos juegos vienen con varios títulos (PS5/PS4 con sufijo); guardamos
// el mejor (con descuento si lo hay) bajo la misma clave.
function buildScrapedMatcher(list) {
  const map = new Map();
  for (const g of (list || [])) {
    const k = matchKey(g.title);
    if (!k) continue;
    const prev = map.get(k);
    if (!prev || (g.onSale && !prev.onSale)) map.set(k, g);
  }
  return map;
}

function matchKey(t) {
  return cleanTitleForRawg(t)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

// Clave de PRODUCTO: identifica una edición CONCRETA de un juego.
// A diferencia de matchKey —que borra las palabras de edición porque su trabajo
// es buscar metadatos/portadas del juego base— acá las CONSERVAMOS a propósito:
// "Sekiro" y "Sekiro - Edición Juego del Año" son productos distintos y tienen
// que seguir siendo dos tarjetas. Solo limpiamos el ruido que NO cambia el
// producto: símbolos, los marcadores de plataforma que PSN mete en el título
// ("PS4 & PS5", "para PS4™ y PS5™") y la puntuación. Así "Uragun" y "Uragun"
// con dos SKUs distintos sí colapsan, pero base y Deluxe no.
function productKey(t) {
  return String(t || "")
    .replace(/[™®©]/g, "")
    .replace(/\s*[([]?\s*(?:para\s+)?PS4\s*(?:&|y)\s*PS5\s*[)\]]?/gi, "")
    .replace(/\s*[([]?\s*(?:para\s+)?PS5\s*(?:&|y)\s*PS4\s*[)\]]?/gi, "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

// ¿Este producto tiene un precio real que podamos cobrar? Los free-to-play y
// las entradas a las que PSN no les devolvió precio quedan en ₡0, y una tarjeta
// en ₡0 no se puede vender: se ocultan de TODAS las vistas (catálogo, búsqueda,
// categorías, ofertas, relacionados). Las ofertas manuales llevan el precio ya
// en colones (priceCRC_principal) en vez de USD.
function hasSellablePrice(g) {
  if (!g) return false;
  if (g._manualPrices) return Number(g.priceCRC_principal) > 0;
  return Number(g.priceUSD) > 0;
}

// ============================================================
// Complementos que NO son juegos: monedas del juego (FC Points, Robux, V-Bucks,
// créditos, gemas...), pases de temporada y DLC suelto. No se pueden vender como
// una cuenta, así que no tienen por qué ocupar espacio en el catálogo.
//
// Hay que detectarlos por el TÍTULO: el campo `type` de PSN no sirve, marca como
// "full-game" hasta los "Helix Credits" y los "FC Points", y el catálogo de Xbox
// ni siquiera trae ese campo.
//
// Regla de oro: ante la duda, se CONSERVA. Ocultar un juego real es mucho peor
// que dejar pasar un DLC, así que los patrones son estrechos a propósito y
// cualquier título que diga que el juego viene incluido queda exento.
// ============================================================

// Excepción: el título dice que el JUEGO viene incluido ("Game + DLC Bundle",
// "juego completo más...", "Gas Station Simulator and ... DLC Bundle").
const ADDON_INCLUYE_JUEGO = /juego\s+completo|full\s+game|(?:game|juego)s?\s*\+|\+\s*(?:game|juego)s?|\bDLC\s+bundle\b|\blote\s+de\s+DLC\b|(?:game|juego)s?\s+(?:and|y|más|mas)\s+.*\b(?:bundle|lote|pack)\b/i;

const ADDON_PATTERNS = [
  // Cantidad REAL + moneda: "7.250 créditos", "18,500 FC Points", "22.500 Robux",
  // "1.050 UFC POINTS" (admite hasta 2 palabras de marca entre medio).
  // Se exigen 3+ dígitos (o separador de miles) para no confundir el número del
  // título con una cantidad: "Far Cry 5 Gold" o "Paper Dolls 2 Gold" son juegos.
  /\b(?:\d{1,3}(?:[.,]\d{3})+|\d{3,})\s*(?:[a-zà-ÿ™®'’]{2,15}\s+){0,2}(?:v-?bucks|cr[ée]ditos?|credits?|monedas?|coins?|gemas?|gems?|cristales?|crystals?|puntos?|points?|fichas?|tokens?|diamantes?|diamonds?)\b/i,
  // Monedas con nombre propio: no hay ambigüedad posible.
  /\b(?:v-?bucks|fc\s*points?|puntos?\s*fc|cod\s*points?|puntos?\s*cod|apex\s*coins?|riot\s*points?|helix\s*credits?|cr[ée]ditos?\s+helix|robux|minecoins?|virtual\s*currency|moneda\s+virtual|monedas?\s+virtuales?|premium\s*currency|primogems?|barras?\s+de\s+plata|silver\s+bars?)\b/i,
  // Pases de temporada / batalla / expansión / personajes. Admite que venga
  // entre paréntesis o corchetes: "...Upgrade (Season Pass) - Ghostbusters".
  /(?:^|[-–—:([\]]\s*|\s)\b(?:season\s*pass|pase\s+de\s+temporada|battle\s*pass|pase\s+de\s+batalla|expansion\s*pass|pase\s+de\s+expansi[oó]n|character\s*pass|pase\s+de\s+personajes?)\b/i,
  // DLC declarado como tal.
  /(?:^|[-–—:([\]]\s*|\s)\bDLC\b|\bcontenido\s+descargable\b|\badd-?on\s+pack\b/i,
  // Juegos gratuitos: lo que PSN/Xbox venden con su nombre son monedas,
  // paquetes de inicio o expansiones ("eFootball: Messi Edition", "Destiny 2:
  // The Witch Queen", "Apex Legends" = 1,000 Apex Coins). No se venden.
  /^(?:roblox|fall guys|rocket league|apex legends|genshin impact|overwatch|destiny 2|efootball|call of duty:?\s*warzone|fortnite|warframe|marvel rivals|the finals|honkai|zenless|brawlhalla|smite|paladins|war thunder|world of (?:tanks|warships)|multiversus|splitgate|pubg|naraka|palia|dauntless|neverwinter(?! nights)|xdefiant|delta force|once human|wuthering waves|infinity nikki|stumble guys|enlisted|crossout|dc universe online|the first descendant|path of exile|marvel snap)\b/i,
  // Versiones de PC que se cuelan en el catálogo de Xbox: no son para consola.
  /\((?:for\s+)?(?:pc|windows)\s*\d*\)|\bfor\s+windows\s*\d*\b/i,
];

function isAddOnProduct(g) {
  // Lo curado a mano por el negocio manda: nunca se filtra por heurística.
  if (!g || !g.title || g._manualPrices || g._featured) return false;
  // Lista blanca (always-show.json): el rescate manual gana SIEMPRE sobre la
  // heurística. Es la válvula de escape para cuando el filtro se equivoca con un
  // juego de verdad — se arregla editando un JSON, sin tocar código.
  if (isAlwaysShown(g)) return false;
  const t = String(g.title);
  if (ADDON_INCLUYE_JUEGO.test(t)) return false;
  return ADDON_PATTERNS.some(re => re.test(t));
}

// ¿Está este juego rescatado a mano en always-show.json?
function isAlwaysShown(g) {
  if (!g) return false;
  if (g.id && alwaysShowGames.ids.has(String(g.id))) return true;
  if (g.title && alwaysShowGames.titles.has(matchKey(g.title))) return true;
  return false;
}

// Motivo por el que se ocultó un producto (para el panel de admin).
function addOnReason(g) {
  const t = String(g?.title || "");
  if (ADDON_PATTERNS[0].test(t)) return "Moneda del juego";
  if (ADDON_PATTERNS[1].test(t)) return "Moneda del juego";
  if (ADDON_PATTERNS[2].test(t)) return "Pase de temporada";
  if (ADDON_PATTERNS[3].test(t)) return "DLC";
  if (ADDON_PATTERNS[4].test(t)) return "Juego gratuito";
  if (ADDON_PATTERNS[5].test(t)) return "Versión de PC";
  return "Complemento";
}

// Misma idea para los bundles (Nintendo/PS/Xbox), que llevan el precio ya en
// colones. OJO: no se aplica al Cofre de Oro, donde el juego gratis sí es ₡0
// a propósito y se muestra en su propia sección.
function hasBundlePrice(b) {
  return !!b && Number(b.priceCRC) > 0;
}

// Entre dos entradas del MISMO producto, ¿cuál mostramos? La que está en
// oferta; si ambas o ninguna lo están, la más barata. Así el cliente nunca ve
// el precio de lista cuando existe el mismo juego con descuento activo.
function isBetterOffer(a, b) {
  if (!!a.onSale !== !!b.onSale) return !!a.onSale;
  return (Number(a.priceUSD) || Infinity) < (Number(b.priceUSD) || Infinity);
}

// ============================================================
// Filtro AAA: heurística por precio + Metacritic cacheado de RAWG.
//   - Si RAWG marca el juego como "Indie" (g._rawgIndie), se oculta SIEMPRE
//     del catálogo curado, sin importar precio ni Metacritic. Es la señal
//     autoritativa que pidió el negocio para no mostrar juegos indie.
//   - Si tenemos veredicto de RAWG (g._rawgMeta), lo respetamos: >=70 es AAA.
//   - Si no, fallback por precio: $15+ base, o $25+ original si está en oferta.
// El veredicto de RAWG se va llenando en background a medida que el
// usuario navega — los juegos visibles se enriquecen primero.
// ============================================================
const AAA_PRICE_USD = 15;
const AAA_PRICE_ORIGINAL_USD = 20;
const AAA_META_THRESHOLD = 65;
const AAA_ENRICH_BATCH = 8;        // requests en paralelo
const AAA_ENRICH_DELAY_MS = 200;   // pausa entre batches

// ¿RAWG clasifica este resultado como Indie? RAWG expone "Indie" tanto en
// `genres` como en `tags`; con que aparezca en cualquiera ya lo tratamos como
// indie. Nombres normalizados a minúscula para comparar sin sorpresas.
function rawgHitIsIndie(hit) {
  if (!hit) return false;
  const names = [...(hit.genres || []), ...(hit.tags || [])]
    .map(s => String(s).toLowerCase().trim());
  return names.includes("indie");
}

// ¿Está este juego en la lista manual de exclusión (hidden-games.json)?
// Matchea por ID de PSN exacto o por título normalizado.
function isHiddenGame(g) {
  if (!g) return false;
  if (g.id && hiddenGames.ids.has(String(g.id))) return true;
  if (g.title && hiddenGames.titles.has(matchKey(g.title))) return true;
  return false;
}

// Puntaje de relevancia comercial: define el ORDEN del catálogo. Arriba lo que
// el cliente entra buscando (AAA conocidos), abajo el relleno.
//
// Antes el catálogo se ordenaba por MAYOR DESCUENTO, y ahí está el problema de
// la primera impresión: el shovelware se descuenta 90-95% de rutina mientras un
// AAA rara vez pasa del 50-70%, así que lo barato copaba las primeras pantallas.
//
// La señal principal es el PRECIO DE LISTA (originalPriceUSD): un AAA lista a
// $60-70 aunque hoy esté al 90% de descuento, y el relleno lista a $2-15. Es un
// dato que ya viene en el catálogo, así que ordena bien desde el PRIMER render,
// sin depender de RAWG (que llega en segundo plano y tarda). Cuando el
// Metacritic de RAWG sí llega, afina el orden.
function relevanceScore(g) {
  if (!g) return 0;
  let score = 0;

  // 1. Elegidos a mano por el negocio: siempre primero.
  if (g._manualPrices || g._featured) score += 10000;
  const prio = priorityScore(g);
  if (prio < Infinity) score += 9000 - Math.min(prio, 500);

  // 2. Precio de lista: la señal más fiable que tenemos sin llamar a una API.
  const listUSD = Number(g.originalPriceUSD) || Number(g.priceUSD) || 0;
  if (listUSD >= 60) score += 600;
  else if (listUSD >= 40) score += 450;
  else if (listUSD >= 25) score += 300;
  else if (listUSD >= 15) score += 150;
  else if (listUSD >= 5) score += 40;

  // 3. Metacritic (llega en segundo plano): sube los juegos bien valorados.
  const meta = Number(g._rawgMeta);
  if (Number.isFinite(meta)) score += Math.max(0, meta - 50) * 4;
  // RAWG lo marcó indie: al fondo, pero sigue estando en el catálogo.
  if (g._rawgIndie === true) score -= 500;

  // 4. Recién dentro del mismo nivel manda la oferta, así una rebaja real de un
  //    AAA sí destaca, pero sin que un indie al 90% se salte a los AAA.
  if (g.onSale) score += 30 + Math.min(Number(g.discount) || 0, 90) / 3;

  return score;
}

function isAAA(g) {
  // Ofertas curadas a mano y catálogo curado de "más buscados" siempre se
  // muestran: son títulos elegidos por nosotros, no pasan por la heurística.
  if (g._manualPrices || g._featured) return true;

  // Títulos de la lista de prioridad del negocio: siempre AAA sin importar
  // precio ni datos de RAWG.
  if (priorityScore(g) < Infinity) return true;

  // RAWG marcó el juego explícitamente como Indie: lo ocultamos del catálogo
  // "Solo AAA" aunque tenga buen Metacritic o precio alto. Señal autoritativa.
  if (g._rawgIndie === true) return false;

  const meta = g._rawgMeta;
  // Veredicto positivo de RAWG: Metacritic alto = AAA, sin importar el precio.
  if (meta != null && meta >= AAA_META_THRESHOLD) return true;

  const current = Number(g.priceUSD) || 0;
  const original = Number(g.originalPriceUSD) || current;
  // Señal de precio: caro hoy, o caro antes de la oferta, = AAA.
  if (current >= AAA_PRICE_USD) return true;
  if (original >= AAA_PRICE_ORIGINAL_USD) return true;

  // Barato y RAWG YA confirmó que no llega al umbral: es indie/relleno.
  if (typeof meta === "number") return false;

  // Sin datos de RAWG: decidimos por el precio de LISTA, que ya tenemos.
  // Si llegamos acá el juego cuesta menos de $15 hoy Y listaba a menos de $20:
  // es relleno. Antes se le daba "beneficio de la duda" y se mostraba igual,
  // pero como RAWG se consulta en segundo plano y de 8 en 8, en la práctica
  // NINGÚN juego tenía veredicto en el primer render y el filtro "Solo AAA"
  // no filtraba nada: el cliente entraba y veía puro indie.
  return false;
}

// Títulos destacados que siempre aparecen primeros en los catálogos de
// plataforma, en el orden en que están definidos aquí.
const PRIORITY_TITLES = [
  "Grand Theft Auto V",
  "Marvel's Spider-Man",
  "Marvel's Spider-Man 2",
  "God of War (2018)",
  "God of War Ragnarök",
  "Uncharted 4: A Thief's End",
  "Horizon Zero Dawn",
  "Horizon Forbidden West",
  "The Last of Us Remastered",
  "The Last of Us Part II",
  "Red Dead Redemption 2",
  "Ghost of Tsushima",
  "Gran Turismo 7",
  "Gran Turismo Sport",
  "Elden Ring",
  "The Witcher 3: Wild Hunt",
  "Call of Duty: Black Ops III",
  "Call of Duty: Modern Warfare",
  "Call of Duty: Modern Warfare II",
  "Call of Duty: Black Ops 6",
  "EA Sports FC 25",
  "EA Sports FC 26",
  "Monster Hunter: World",
  "Monster Hunter Wilds",
  "Assassin's Creed Odyssey",
  "Assassin's Creed Valhalla",
  "Assassin's Creed Shadows",
  "Resident Evil 4",
  "Resident Evil Village",
  "Resident Evil 2",
  "Final Fantasy VII Remake",
  "Final Fantasy VII Rebirth",
  "Final Fantasy XV",
  "Persona 5 Royal",
  "Kingdom Hearts III",
  "Dragon Ball FighterZ",
  "Dragon Ball Z: Kakarot",
  "Tekken 8",
  "Mortal Kombat 11",
  "Street Fighter 6",
  "Death Stranding",
  "Days Gone",
  "Bloodborne",
  "Ratchet & Clank: Rift Apart",
  "Demon's Souls",
  "Hogwarts Legacy",
  "Cyberpunk 2077",
  "Black Myth: Wukong",
];

function normTitleForPriority(t) {
  return (t || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]/g, " ").replace(/\s+/g, " ").trim();
}

const _priorityMap = new Map(PRIORITY_TITLES.map((t, i) => [normTitleForPriority(t), i]));

// Devuelve la posición del juego en la lista de prioridad (menor = más arriba).
// Si no está en la lista devuelve Infinity.
// Se cachea por juego: el orden de /plataforma/ la llama dos veces en cada
// comparación del sort (~9.000 juegos → cientos de miles de llamadas), y cada
// una normalizaba el título y recorría toda la lista. En un celular de gama
// media eso bloqueaba la página más de 40 s (Lighthouse, nov 2026). La clave
// incluye el título porque disambiguateEditions() puede renombrarlo.
function priorityScore(g) {
  if (g._prioTitle === g.title) return g._prio;
  const p = computePriorityScore(g.title);
  g._prioTitle = g.title;
  g._prio = p;
  return p;
}
function computePriorityScore(title) {
  const n = normTitleForPriority(title);
  if (_priorityMap.has(n)) return _priorityMap.get(n);
  // Coincidencia parcial: uno contiene al otro (maneja variaciones de subtítulo).
  // Se prefiere el overlap más largo para evitar falsos positivos.
  let best = Infinity;
  let bestLen = 0;
  for (const [pt, idx] of _priorityMap) {
    if (n.includes(pt) || pt.includes(n)) {
      const len = Math.min(n.length, pt.length);
      if (len > bestLen) { best = idx; bestLen = len; }
    }
  }
  return best;
}

// Levanta el cache de Metacritic para todos los juegos cargados, así
// las decisiones de isAAA() son consistentes desde el primer render.
function hydrateRawgMetaFromCache(games) {
  for (const g of games || []) {
    const key = matchKey(g.title);
    if (g._rawgMeta === undefined) {
      const cached = readRawgCache(`rawg-meta:${key}`);
      if (cached !== undefined) g._rawgMeta = cached; // puede quedar null = "no AAA según RAWG"
    }
    if (g._rawgIndie === undefined) {
      const cachedIndie = readRawgCache(`rawg-indie:${key}`);
      if (cachedIndie !== undefined) g._rawgIndie = cachedIndie;
    }
  }
}

let _enrichQueue = [];
let _enrichRunning = false;

// Encola juegos para que RAWG les asigne Metacritic y se decida bien si son
// AAA o indies. `priorityList` (lo que el usuario está viendo ahora, p. ej.
// la página de PS4) se enriquece PRIMERO: antes mandábamos solo `allGames` en
// orden global (por descuento), así que los juegos de la plataforma abierta
// casi nunca se enriquecían dentro del tope y la página quedaba sin refinar.
function scheduleAAAEnrichForVisible(priorityList) {
  if (!allGames?.length) return;

  const enqueue = (arr, toFront) => {
    // Al meter al frente, recorremos en reversa para preservar el orden.
    const items = toFront ? [...arr].reverse() : arr;
    for (const g of items) {
      if (!g || g._rawgMeta !== undefined) continue;
      if (_enrichQueue.includes(g)) continue;
      if (toFront) _enrichQueue.unshift(g);
      else _enrichQueue.push(g);
    }
  };

  // 1) Lo que se ve ahora, al frente de la cola.
  if (Array.isArray(priorityList) && priorityList.length) {
    enqueue(priorityList.slice(0, 200), true);
  }
  // 2) Relleno global — procesamos más juegos para poblar el cache más rápido.
  enqueue(allGames.filter(g => g._rawgMeta === undefined).slice(0, 150), false);

  if (!_enrichRunning) runEnrichLoop();
}

async function runEnrichLoop() {
  _enrichRunning = true;
  let changedSinceLastRender = false;
  while (_enrichQueue.length) {
    // Si RAWG está agotado pero IGDB está disponible, seguimos el loop vía IGDB.
    if (rawgQuotaExhausted() && igdbUnavailable()) { _enrichQueue.length = 0; break; }
    const batch = _enrichQueue.splice(0, AAA_ENRICH_BATCH);
    await Promise.all(batch.map(async (g) => {
      const key = matchKey(g.title);
      if (!key) { g._rawgMeta = null; return; }
      const cacheKey = `rawg-meta:${key}`;
      const indieCacheKey = `rawg-indie:${key}`;
      const cached = readRawgCache(cacheKey);
      const cachedIndie = readRawgCache(indieCacheKey);
      // Solo saltamos el fetch si YA tenemos ambas señales cacheadas. Si el
      // Metacritic venía de una corrida vieja (sin flag indie), refrescamos
      // para poblar también el indie — se auto-cura sin invalidar el cache.
      if (cached !== undefined && cachedIndie !== undefined) {
        g._rawgMeta = cached;
        g._rawgIndie = cachedIndie;
        return;
      }
      const json = await rawgFetch(`/api/rawg?mode=search&q=${encodeURIComponent(cleanTitleForRawg(g.title))}&page_size=1`);
      if (json === null) {
        // RAWG sin cupo: usar igdbScore como proxy de calidad para filtro AAA.
        // IGDB total_rating (0-100) es comparable a Metacritic para este fin.
        if (!igdbUnavailable()) {
          const igdbJson = await igdbFetch(`/api/rawg?mode=igdb-search&q=${encodeURIComponent(cleanTitleForRawg(g.title))}`);
          const igdbHit = igdbJson?.games?.[0];
          if (igdbHit) {
            const meta = igdbHit.igdbScore ?? null; // 0-100, mismo rango que Metacritic
            const indie = rawgHitIsIndie({ genres: igdbHit.genres || [], tags: [] });
            g._rawgMeta = meta;
            g._rawgIndie = indie;
            writeRawgCache(cacheKey, meta);
            writeRawgCache(indieCacheKey, indie);
            return;
          }
        }
        g._rawgMeta = null;
        return;
      }
      const hit = json?.games?.[0];
      const meta = hit?.metacritic ?? null;
      const indie = rawgHitIsIndie(hit);
      g._rawgMeta = meta;
      g._rawgIndie = indie;
      writeRawgCache(cacheKey, meta);
      writeRawgCache(indieCacheKey, indie);
    }));
    changedSinceLastRender = true;
    // Re-renderizar el grid si el usuario está en una vista filtrada
    // por AAA — sin esto, los borderline siguen tachados hasta que
    // navegue. applyFilters() es barato, mantiene scroll.
    if (changedSinceLastRender && localFilters.aaaOnly && document.getElementById("grid")) {
      applyFilters();
      changedSinceLastRender = false;
    }
    if (_enrichQueue.length) await new Promise(r => setTimeout(r, AAA_ENRICH_DELAY_MS));
  }
  _enrichRunning = false;
}

// ============================================================
// Switch / bundles Nintendo
// ============================================================

// Convierte "59.2gb" / "1.2 tb" / "850mb" a número en GB para ordenar.
function parseSizeGB(s) {
  if (!s) return 0;
  const m = String(s).toLowerCase().replace(/\s+/g, "").match(/([\d.,]+)\s*(tb|gb|mb|kb)?/);
  if (!m) return 0;
  const n = parseFloat(m[1].replace(",", "."));
  if (!isFinite(n)) return 0;
  const unit = m[2] || "gb";
  if (unit === "tb") return n * 1024;
  if (unit === "mb") return n / 1024;
  if (unit === "kb") return n / (1024 * 1024);
  return n;
}

const nintendoFilters = { q: "", sort: "recent", limit: 60 };
const NINTENDO_PAGE_SIZE = 60;

function applyNintendoBundleFilters(allBundles) {
  const q = normalizeSearch(nintendoFilters.q);
  let list = allBundles;
  if (q) {
    list = list.filter(b => {
      if (normalizeSearch(b.id).includes(q)) return true;
      return (b.games || []).some(g => normalizeSearch(g.name || g.title).includes(q));
    });
  }
  const sorted = [...list];
  switch (nintendoFilters.sort) {
    case "price-asc":  sorted.sort((a, b) => (a.priceCRC || 0) - (b.priceCRC || 0)); break;
    case "price-desc": sorted.sort((a, b) => (b.priceCRC || 0) - (a.priceCRC || 0)); break;
    case "size-asc":   sorted.sort((a, b) => parseSizeGB(a.totalSize) - parseSizeGB(b.totalSize)); break;
    case "size-desc":  sorted.sort((a, b) => parseSizeGB(b.totalSize) - parseSizeGB(a.totalSize)); break;
    case "oldest":     sorted.sort((a, b) => (a.date || "").localeCompare(b.date || "")); break;
    case "recent":
    default:
      // Si tienen date la usamos; si no, respetamos el orden del array
      // (el scraper ya guarda newest-first al frente).
      sorted.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
      break;
  }
  return sorted;
}

function renderNintendoBundleGrid() {
  const all = nintendo.bundles || [];
  const filtered = applyNintendoBundleFilters(all);
  const visible = filtered.slice(0, nintendoFilters.limit);
  const grid = document.getElementById("nin-bundles-grid");
  const meta = document.getElementById("nin-bundles-meta");
  const moreWrap = document.getElementById("nin-bundles-more-wrap");
  if (!grid) return;
  if (!visible.length) {
    grid.innerHTML = `<div class="status">No se encontraron bundles con ese criterio.</div>`;
  } else {
    grid.innerHTML = visible.map(b => bundleCardHTML(b, "nintendo")).join("");
  }
  if (meta) {
    meta.textContent = filtered.length === all.length
      ? `Mostrando ${visible.length} de ${all.length} bundles.`
      : `Mostrando ${visible.length} de ${filtered.length} resultados (${all.length} totales).`;
  }
  if (moreWrap) {
    moreWrap.style.display = visible.length < filtered.length ? "" : "none";
  }
}

async function renderSwitch() {
  setPageMeta("Nintendo Switch | Rey Midas Digitales",
    "Bundles de Nintendo Switch en Costa Rica. Pago con SINPE Móvil. Entrega por WhatsApp.");
  // nintendo-bundles.json (~2.9 MB) se carga AQUI, no en el arranque. Mostramos el
  // shell con un loader mientras baja la primera vez.
  if (!nintendo.bundles.length) {
    app.innerHTML = `
      ${heroSlimHTML("Nintendo Switch")}
      <section class="container catalog-section">
        <div class="section-title"><h2>Bundles Nintendo Switch</h2></div>
        <div class="status">Cargando bundles...</div>
      </section>
    `;
    await ensureNintendo();
    const r = parseRoute();
    if (!(r.name === "platform" && r.platform === "Switch")) return;
  }
  const bundles = nintendo.bundles || [];
  // /plataforma/Switch?q=zelda llega desde la página de resultados del buscador.
  nintendoFilters.q = (new URLSearchParams(location.search).get("q") || "").trim();
  nintendoFilters.sort = "recent";
  nintendoFilters.limit = NINTENDO_PAGE_SIZE;
  app.innerHTML = `
    ${heroSlimHTML("Nintendo Switch")}
    <section class="container catalog-section">
      <div class="section-title">
        <h2>Bundles Nintendo Switch</h2>
        <p>Paquetes con varios juegos por un solo precio. ${bundles.length} ${bundles.length === 1 ? "bundle disponible" : "bundles disponibles"}.</p>
        <a class="telegram-link" href="${escapeAttr(nintendo.telegramChannel || "#")}" target="_blank" rel="noopener">
          Ver todos los bundles en Telegram &rarr;
        </a>
      </div>
      ${bundles.length ? `
        <div class="bundles-toolbar">
          <input id="nin-search" type="search" placeholder="Buscar por juego o ID..." autocomplete="off">
          <select id="nin-sort">
            <option value="recent">Más recientes</option>
            <option value="oldest">Más antiguos</option>
            <option value="price-asc">Precio: menor a mayor</option>
            <option value="price-desc">Precio: mayor a menor</option>
            <option value="size-asc">Tamaño: menor a mayor</option>
            <option value="size-desc">Tamaño: mayor a menor</option>
          </select>
        </div>
        <div id="nin-bundles-meta" class="bundles-meta"></div>
        <div id="nin-bundles-grid" class="grid bundles"></div>
        <div id="nin-bundles-more-wrap" class="bundles-more-wrap" style="display:none">
          <button id="nin-bundles-more" type="button" class="cta">Cargar más</button>
        </div>
      ` : `
        <div class="status">Aún no hay bundles publicados. Mientras tanto pasate por nuestro canal de Telegram.</div>
      `}
    </section>
  `;
  if (!bundles.length) return;

  const search = document.getElementById("nin-search");
  search.value = nintendoFilters.q;
  let debounce;
  search.addEventListener("input", (e) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      nintendoFilters.q = e.target.value.trim();
      nintendoFilters.limit = NINTENDO_PAGE_SIZE;
      renderNintendoBundleGrid();
    }, 150);
  });
  document.getElementById("nin-sort").addEventListener("change", (e) => {
    nintendoFilters.sort = e.target.value;
    nintendoFilters.limit = NINTENDO_PAGE_SIZE;
    renderNintendoBundleGrid();
  });
  document.getElementById("nin-bundles-more").addEventListener("click", () => {
    nintendoFilters.limit += NINTENDO_PAGE_SIZE;
    renderNintendoBundleGrid();
  });
  renderNintendoBundleGrid();
}

async function renderBundlesList(platform) {
  if (!comboInventory) {
    app.innerHTML = `<section class="container empty-state"><p>Cargando bundles...</p></section>`;
    await inventarioListo();
    const r = parseRoute();
    if (!(r.name === "bundles-list" && r.platform === platform)) return;
  }
  const cfg = {
    PS: { source: psBundles, title: "Bundles PlayStation", subtitle: "Bundles de PS5/PS4 con varios juegos por un solo precio.", type: "ps" },
    Xbox: { source: xboxBundles, title: "Bundles Xbox", subtitle: "Bundles de Xbox con varios juegos por un solo precio.", type: "xbox" },
  }[platform];
  setPageMeta(`Bundles ${platform || ""} | Rey Midas Digitales`,
    `Bundles de juegos digitales ${platform || ""} en Costa Rica. Varios juegos a un solo precio.`);
  if (!cfg) {
    app.innerHTML = `<section class="container empty-state"><h2>Plataforma no encontrada</h2><a class="cta" href="/">Inicio</a></section>`;
    return;
  }
  const bundles = (cfg.source.bundles || []).filter(b => !bundleLleno(b));
  app.innerHTML = `
    ${heroSlimHTML(cfg.title)}
    <section class="container catalog-section">
      <div class="section-title">
        <h2>${escapeHtml(cfg.title)}</h2>
        <p>${escapeHtml(cfg.subtitle)} ${bundles.length} ${bundles.length === 1 ? "bundle disponible" : "bundles disponibles"}.</p>
        ${cfg.source.telegramChannel ? `
          <a class="telegram-link" href="${escapeAttr(cfg.source.telegramChannel)}" target="_blank" rel="noopener">
            Ver más en Telegram &rarr;
          </a>
        ` : ""}
      </div>
      ${bundles.length ? `
        <div class="grid bundles">
          ${bundles.map(b => bundleCardHTML(b, cfg.type)).join("")}
        </div>
      ` : `
        <div class="status">Aún no hay bundles publicados. Escribinos por WhatsApp para consultar.</div>
      `}
    </section>
  `;
}

// Normaliza un string para búsqueda: minúsculas + sin tildes.
// Así "acción", "ACCIÓN" y "accion" matchean igual.
function normalizeSearch(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// ── Buscador ──────────────────────────────────────────────────────────────
// Busca por palabras, en cualquier orden y sin importar símbolos ni tildes:
// "fc 25" encuentra "EA SPORTS FC™ 25", "spiderman" encuentra "Marvel's
// Spider-Man", "gta 5" encuentra "Grand Theft Auto V" y "cra" encuentra
// "Crash Bandicoot" (cada palabra puede ser el comienzo de una palabra).
const SEARCH_ALIASES = {
  gta: "grand theft auto", cod: "call of duty", rdr: "red dead redemption",
  gow: "god of war", nfs: "need for speed", mk: "mortal kombat", ac: "assassins creed",
  re: "resident evil", ff: "final fantasy", tlou: "the last of us", gt: "gran turismo",
  fifa: "fc", fc: "fifa", spiderman: "spider man", dbz: "dragon ball",
};
const ROMAN = ["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];

// Texto normalizado para buscar: minúsculas, sin tildes, sin ™®, sin
// apóstrofos ("Marvel's" → "marvels") y todo lo demás que no sea letra o
// número pasa a espacio.
function searchText(s) {
  return normalizeSearch(s).replace(/[™®©]/g, "").replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

// Una palabra buscada coincide con el título si es el comienzo de alguna de
// sus palabras (con 1–2 letras, la palabra completa; los números, enteros: "2" no encuentra "2077"), si es un
// número y el título lo trae en romano o al revés ("5" ↔ "v"), o si aparece
// dentro del título sin espacios ("spiderman" en "marvels spider man 2").
function tokenMatches(tok, words, squashed) {
  if (/^\d+$/.test(tok)) {
    const roman = ROMAN[+tok];
    return words.includes(tok) || (!!roman && words.includes(roman));
  }
  const ri = ROMAN.indexOf(tok);
  if (ri > 0 && words.includes(String(ri))) return true;
  if (tok.length < 3) return words.includes(tok); // "re", "fc": palabra completa
  if (words.some(w => w.startsWith(tok))) return true;
  return tok.length >= 4 && squashed.includes(tok);
}

// Arma la búsqueda una vez (no por cada juego). Cada palabra puede cumplirse
// con ella misma o con su abreviatura expandida ("gta" o "grand theft auto").
function compileSearch(q) {
  const toks = searchText(q).split(" ").filter(Boolean);
  return toks.map(t => {
    const alts = [[t]];
    if (SEARCH_ALIASES[t]) alts.push(SEARCH_ALIASES[t].split(" "));
    return alts;
  });
}

// Matchea un juego contra un texto: busca en título y en los géneros
// que el scraper le asignó (acción, terror, shooter, etc).
function gameMatchesQuery(g, q) {
  if (!q) return true;
  const compiled = typeof q === "string" ? compileSearch(q) : q;
  if (!compiled.length) return true;
  const title = searchText(g.title);
  const words = title.split(" ");
  const squashed = title.replace(/ /g, "");
  const ok = compiled.every(alts => alts.some(seq => seq.every(t => tokenMatches(t, words, squashed))));
  if (ok) return true;
  const nq = normalizeSearch(typeof q === "string" ? q : "");
  return !!nq && Array.isArray(g.genres) && g.genres.some(genre => normalizeSearch(genre).includes(nq));
}

// Orden de los resultados: primero los títulos que empiezan con lo buscado,
// después los que traen cada palabra completa y al final el resto, respetando
// dentro de cada grupo el orden por relevancia del catálogo.
function searchRank(g, q) {
  const t = searchText(g.title), nq = searchText(q);
  if (!nq) return 2;
  // También con las abreviaturas expandidas: "cod" pone primero Call of Duty.
  const expanded = nq.split(" ").map(w => SEARCH_ALIASES[w] || w).join(" ");
  if (t.startsWith(expanded)) return 0;
  if (t.startsWith(nq)) return 1;
  const words = t.split(" ");
  if (expanded.split(" ").every(w => words.includes(w))) return 1;
  return nq.split(" ").every(w => words.includes(w)) ? 2 : 3;
}
function searchCatalog(q) {
  const compiled = compileSearch(q);
  const nq = normalizeSearch(q);
  const genreHit = g => !!nq && Array.isArray(g.genres) && g.genres.some(x => normalizeSearch(x).includes(nq));
  return (allGames || [])
    .filter(g => gameMatchesQuery(g, compiled) || genreHit(g))
    .map((g, i) => ({ g, i, r: searchRank(g, q) }))
    .sort((a, b) => (a.r - b.r) || (a.i - b.i))
    .map(x => x.g);
}

// Lo mismo que la búsqueda de la tienda pero sobre cualquier texto (el panel:
// cuentas, juegos de un bundle). "spiderman", "gow 2", "re 4" o "gta"
// encuentran aunque el texto no sea idéntico ni esté en el mismo orden.
function textMatchesQuery(text, compiled) {
  return searchTextMatches(searchText(text), compiled);
}
// Igual, con el texto ya pasado por searchText (para listas largas).
function searchTextMatches(t, compiled) {
  if (!compiled?.length) return true;
  if (!t) return false;
  const words = t.split(" ");
  const squashed = t.replace(/ /g, "");
  return compiled.every(alts => alts.some(seq => seq.every(tok => tokenMatches(tok, words, squashed))));
}

function busquedaTitleHTML(term, n) {
  // Los juegos de Switch se venden en bundles (no están en este catálogo):
  // enlace para buscar lo mismo ahí.
  const switchLink = `<a class="search-switch-link" href="/plataforma/Switch?q=${encodeURIComponent(term)}">Buscar "${escapeHtml(term)}" en los bundles de Nintendo Switch →</a>`;
  return `
    <h2>${n} ${n === 1 ? "resultado" : "resultados"} para "${escapeHtml(term)}"</h2>
    ${n === 0 ? `<p>Probá con otro nombre o consultanos por WhatsApp por ese título específico.</p>` : `<p>Tocá un juego para ver el detalle.</p>`}
    <p>${switchLink}</p>
  `;
}

// Página de resultados. El cuadro de búsqueda de esta página busca en TODO el
// catálogo (igual que el de arriba), no solo dentro de los resultados: antes,
// después de buscar "crash" arriba, escribir "fc" abajo no encontraba nada.
function renderBusqueda(term, page = 1) {
  // Si llega el catálogo completo mientras la persona escribe en esta página,
  // se actualizan los resultados sin volver a pintar (no pierde lo escrito).
  const box = document.getElementById("search");
  if (box && document.activeElement === box && document.getElementById("busquedaTitle")) {
    const t = box.value.trim() || term;
    localList = searchCatalog(t);
    document.getElementById("busquedaTitle").innerHTML = busquedaTitleHTML(t, localList.length);
    const hero = app.querySelector(".hero.slim .slim-title");
    if (hero) hero.textContent = `Resultados para "${t}"`;
    applyFilters();
    return;
  }
  setPageMeta(`Búsqueda: ${term} | Rey Midas Digitales`);
  const list = searchCatalog(term);
  app.innerHTML = `
    ${heroSlimHTML(`Resultados para "${term}"`)}
    <section class="container catalog-section">
      <div class="section-title" id="busquedaTitle">${busquedaTitleHTML(term, list.length)}</div>
      ${toolbarHTML(false)}
      <div id="grid" class="grid"></div>
      <div id="pagination" class="pagination"></div>
    </section>
  `;
  syncTopSearch(term);
  mountToolbar(list, page, `/buscar/${encodeURIComponent(term)}`, false, { searchTerm: term });
}

// Deja el cuadro de búsqueda de arriba con el mismo texto que la página.
function syncTopSearch(term) {
  const input = document.querySelector("#topSearch input");
  if (input && document.activeElement !== input) input.value = term;
}

// Catálogo filtrado por género (categoría). Mismo comportamiento que la
// página de plataforma: arranca con el filtro "Solo AAA" activo (indies
// ocultos) y deja las tarjetas de plataforma/oferta para refinar.
function renderCategoria(genre, page = 1) {
  const label = GENRE_LABELS[genre] || (genre ? genre[0].toUpperCase() + genre.slice(1) : "Categoría");
  setPageMeta(`${label} — Juegos en Costa Rica | Rey Midas Digitales`,
    `Juegos de ${label} para PS5, PS4 y Xbox en Costa Rica. Entrega por WhatsApp.`);
  const list = (allGames || []).filter(g => Array.isArray(g.genres) && g.genres.includes(genre));
  app.innerHTML = `
    ${heroSlimHTML(label)}
    ${categoryCardsHTML(genre)}
    <section class="container catalog-section">
      <div class="section-title">
        <h2>${escapeHtml(label)}</h2>
        <p>${list.length} ${list.length === 1 ? "juego en esta categoría" : "juegos en esta categoría"}.</p>
      </div>
      ${toolbarHTML(true)}
      <div id="grid" class="grid"></div>
      <div id="pagination" class="pagination"></div>
    </section>
  `;
  mountToolbar(list, page, `/categoria/${encodeURIComponent(genre)}`, true);
}

function renderOfertas(page = 1) {
  setPageMeta("Ofertas y descuentos | Rey Midas Digitales",
    "Los mejores descuentos en juegos PS5, PS4, Xbox y Switch en Costa Rica. Actualizados diariamente.");
  const list = (allGames || []).filter(g => g.onSale);
  app.innerHTML = `
    ${heroSlimHTML("Ofertas")}
    <section class="container catalog-section">
      <div class="section-title">
        <h2>Ofertas y promos</h2>
        <p>${list.length} ${list.length === 1 ? "juego en oferta" : "juegos en oferta"}.</p>
      </div>
      ${remateFranjaHTML()}
      ${toolbarHTML()}
      <div id="grid" class="grid"></div>
      <div id="pagination" class="pagination"></div>
    </section>
  `;
  mountToolbar(list, page, "/ofertas", false);
  mountShmupHero();
}

// ============================================================
// Suscripciones (PS Plus / Game Pass)
// ============================================================
function renderSubscriptions(service) {
  const serviceTitle = service === "psplus" ? "PlayStation Plus" : service === "gamepass" ? "Xbox Game Pass" : "Suscripciones";
  setPageMeta(`${serviceTitle} en Costa Rica | Rey Midas Digitales`,
    `Comprá ${serviceTitle} en Costa Rica. Pago con SINPE Móvil. Entrega inmediata por WhatsApp.`);
  const cfg = {
    psplus: {
      plans: psPlusPlans,
      title: "PlayStation Plus",
      subtitle: "Essential, Extra y Premium — 12 meses. Multijugador online, catálogo de juegos PS4/PS5 y clásicos.",
      brandClass: "brand-ps",
      brandIcon: "🎮",
      themeColor: "cyan",
    },
    gamepass: {
      plans: gamePassPlans,
      title: "Xbox Game Pass",
      subtitle: "Acceso a +400 juegos en Xbox y PC, lanzamientos día 1 y multijugador online.",
      brandClass: "brand-xbox",
      brandIcon: "🟢",
      themeColor: "green",
    },
  }[service];
  if (!cfg) {
    app.innerHTML = `<section class="container empty-state"><h2>Servicio no encontrado</h2><a class="cta" href="/">Inicio</a></section>`;
    return;
  }
  app.innerHTML = `
    ${heroSlimHTML(cfg.title)}
    <section class="container subscriptions-page">
      <div class="section-title centered">
        <h2>${escapeHtml(cfg.title)}</h2>
        <p>${escapeHtml(cfg.subtitle)}</p>
      </div>
      ${cfg.plans.length ? `
        <div class="plans-grid ${escapeAttr(cfg.brandClass)}">
          ${cfg.plans.map(p => planCardHTML(p, cfg.title)).join("")}
        </div>
        <div class="subs-note">
          <p><strong>¿Cómo funciona?</strong> Elegí el plan que necesitás, hacé click en "Comprar por WhatsApp" y te coordinamos el alta inmediata. Activamos el código en tu cuenta de PSN/Xbox sin necesidad de darnos tu contraseña.</p>
          <p><strong>Métodos de pago:</strong> SINPE Móvil o transferencia bancaria.</p>
        </div>
      ` : `
        <div class="empty-purchases">
          <p>Próximamente tendrás los planes acá. Mientras tanto consultanos por WhatsApp.</p>
          <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, me interesa una suscripción de " + cfg.title + ", ¿qué planes manejan?")}" target="_blank" rel="noopener">Consultar por WhatsApp</a>
        </div>
      `}
    </section>
  `;
}

function planCardHTML(p, serviceTitle) {
  const waMsg = encodeURIComponent(`Hola, me interesa el plan ${serviceTitle} ${p.tier} (${p.duration}) por ${formatCRC(p.priceCRC)}. ¿Sigue disponible?`);
  return `
    <article class="plan-card ${p.popular ? "popular" : ""}">
      ${p.popular ? `<span class="plan-badge">Más popular</span>` : ""}
      <div class="plan-head">
        <span class="plan-tier">${escapeHtml(p.tier)}</span>
        <span class="plan-duration">${escapeHtml(p.duration)}</span>
      </div>
      <div class="plan-price">
        <span class="plan-amount">${formatCRC(p.priceCRC)}</span>
      </div>
      <ul class="plan-features">
        ${(p.features || []).map(f => `<li>${escapeHtml(f)}</li>`).join("")}
      </ul>
      <a class="cta cta-wa plan-cta" href="https://wa.me/${CONFIG.whatsapp}?text=${waMsg}" target="_blank" rel="noopener">
        Comprar por WhatsApp
      </a>
    </article>
  `;
}

// ============================================================
// Reservaciones (pre-orders)
// ============================================================
function renderReservaciones() {
  setPageMeta("Ofertas de Oportunidad VIP | Rey Midas Digitales",
    "Aprovechá descuentos exclusivos de oportunidad para clientes VIP en Costa Rica.");
  // Ofertas de Oportunidad curadas desde el panel admin (reservaciones.json).
  // Cada oferta lleva precio de cuenta primaria y secundaria (o segundo plano
  // en Xbox) y, si tiene precio regular, cuánto ahorra el cliente.
  const ofertas = reservaciones || [];
  const total = ofertas.length;
  const hasAny = total > 0;
  app.innerHTML = `
    ${heroSlimHTML("Ofertas de Oportunidad")}
    <section class="container catalog-section">
      <div class="section-title centered">
        <h2>Aprovecha descuentos exclusivos de oportunidad para clientes VIP</h2>
        <p>Ofertas por tiempo limitado, seleccionadas para nuestra clientela VIP.</p>
      </div>
      ${hasAny ? `
        <div class="grid">
          ${ofertas.map(reservaCardHTML).join("")}
        </div>
      ` : `
        <div class="empty-purchases">
          <p>Por ahora no tenemos ofertas VIP abiertas. Muy pronto vamos a sumar nuevas oportunidades.</p>
          <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, quiero saber qué ofertas VIP tienen disponibles.")}" target="_blank" rel="noopener">Consultar por WhatsApp</a>
        </div>
      `}
    </section>
  `;
  // Si alguna reservación manual no tiene portada, la buscamos (cacheada) y la
  // inyectamos en la tarjeta sin re-renderizar.
  enrichReservaCovers();
}

// Tarjeta compacta de una reserva manual (reservaciones.json). Igual de uniforme
// que las preventas del catálogo; al hacer clic abre la ficha /reserva/<id> con
// precios, señal y el botón de Reservar por WhatsApp.
function reservaCardHTML(r) {
  const img = r.imageUrl
    ? `<img src="${escapeAttr(r.imageUrl)}" alt="${escapeAttr(r.title)}" loading="lazy">`
    : `${placeholderHTML()}`;
  const facets = [];
  if (r.releaseDate) {
    const d = new Date(r.releaseDate + "T00:00:00");
    const txt = isNaN(d.getTime()) ? r.releaseDate : d.toLocaleDateString("es-CR", { year: "numeric", month: "long", day: "numeric" });
    facets.push(`<span class="facet facet-date">Disponible el ${escapeHtml(txt)}</span>`);
  }
  return `
    <a class="card reserva-card" data-reserva-id="${escapeAttr(String(r.id || r.title))}" href="/reserva/${encodeURIComponent(r.id || matchKey(r.title))}">
      <div class="card-image">
        ${img}
        <span class="badge-oferta">Oferta VIP</span>
        <span class="badge-platform">${escapeHtml(r.platform)}</span>
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(r.title)}</div>
        ${facets.length ? `<div class="product-facets">${facets.join("")}</div>` : ""}
        <div class="price-rows">
          ${r.priceCRC_principal != null ? `
            <div class="price-row">
              <span class="price-tag">Primaria</span>
              <span class="price-value">${formatCRC(r.priceCRC_principal)}</span>
            </div>
          ` : ""}
          ${r.priceCRC_secundaria != null ? `
            <div class="price-row secundaria">
              <span class="price-tag">${r.platform === "Xbox" ? "Segundo plano" : "Secundaria"}</span>
              <span class="price-value">${formatCRC(r.priceCRC_secundaria)}</span>
            </div>
          ` : ""}
        </div>
        ${ofertaSavings(r) ? `<div class="reserva-savings">Ahorrás hasta <strong>${formatCRC(ofertaSavings(r))}</strong></div>` : ""}
      </div>
    </a>
  `;
}

// Ficha completa de una reserva manual. Se abre desde la tarjeta (/reserva/<id>)
// y muestra portada grande, precios, señal y el botón de Reservar por WhatsApp.
function renderReserva(id) {
  if (!loaded) {
    app.innerHTML = `<section class="container empty-state"><p>Cargando reserva...</p></section>`;
    return;
  }
  const list = reservaciones || [];
  const r = list.find(x => String(x.id) === String(id)) || list.find(x => matchKey(x.title) === String(id));
  if (!r) {
    app.innerHTML = `
      <section class="container empty-state">
        <h2>Oferta no encontrada</h2>
        <p>Esta oferta ya no está disponible.</p>
        <a class="cta" href="/vip">Ver Ofertas VIP</a>
      </section>
    `;
    return;
  }
  const img = r.imageUrl
    ? `<img src="${escapeAttr(r.imageUrl)}" alt="${escapeAttr(r.title)}" loading="lazy">`
    : `${placeholderHTML()}`;
  const ahorro = ofertaSavings(r);
  const secLabel = r.platform === "Xbox" ? "Segundo plano" : "Secundaria";
  const waMsg = encodeURIComponent(`Hola, quiero aprovechar la oferta VIP de ${r.title} (${r.platform}). Confirmen disponibilidad y precio, gracias.`);
  app.innerHTML = `
    <section class="container product-page">
      <nav class="breadcrumb" aria-label="Migas de pan">
        <a href="/">Inicio</a>
        <span class="breadcrumb-sep">›</span>
        <a href="/vip">Ofertas VIP</a>
        <span class="breadcrumb-sep">›</span>
        <span class="breadcrumb-current">${escapeHtml(r.title)}</span>
      </nav>
      <div class="product-grid">
        <div class="product-image" data-reserva-id="${escapeAttr(String(r.id || r.title))}">
          ${img}
          <span class="badge-oferta">Oferta VIP</span>
        </div>
        <div class="product-info">
          <span class="badge-platform">${escapeHtml(r.platform)}</span>
          <h1 class="product-title">${escapeHtml(r.title)}</h1>
          ${r.description ? `<p class="product-desc">${escapeHtml(r.description)}</p>` : ""}
          <div class="price-rows">
            ${r.priceCRC_principal != null ? `
              <div class="price-row">
                <span class="price-tag">Primaria</span>
                <span class="price-value">${formatCRC(r.priceCRC_principal)}</span>
              </div>
            ` : ""}
            ${r.priceCRC_secundaria != null ? `
              <div class="price-row secundaria">
                <span class="price-tag">${secLabel}</span>
                <span class="price-value">${formatCRC(r.priceCRC_secundaria)}</span>
              </div>
            ` : ""}
            ${r.priceCRC_regular != null && r.priceCRC_regular > 0 ? `
              <div class="price-row regular">
                <span class="price-tag">Precio regular</span>
                <span class="price-value price-strike">${formatCRC(r.priceCRC_regular)}</span>
              </div>
            ` : ""}
          </div>
          ${ahorro ? `<div class="reserva-savings">Ahorrás hasta <strong>${formatCRC(ahorro)}</strong></div>` : ""}
          <a class="cta cta-wa reserva-cta" href="https://wa.me/${CONFIG.whatsapp}?text=${waMsg}" target="_blank" rel="noopener">
            Comprar por WhatsApp
          </a>
        </div>
      </div>
    </section>
  `;
  enrichReservaCovers();
}

// Card de un juego en preventa del catálogo (comingSoon). Muestra los labels
// (Preventa, plataforma) y los tags (tipo/edición, fecha de lanzamiento y
// géneros), y enlaza a la ficha del producto. Reutiliza el CSS de .card/.facet.
function preorderCardHTML(g) {
  const principal = g._manualPrices ? g.priceCRC_principal : principalCRC(g.priceUSD, g.platform);
  const secundaria = g._manualPrices ? g.priceCRC_secundaria : secundariaCRC(g.priceUSD, g.platform);
  const img = g.imageUrl
    ? `<img src="${escapeAttr(g.imageUrl)}" alt="${escapeAttr(g.title)}" loading="lazy">`
    : `${placeholderHTML()}`;
  const facets = [];
  const TYPE_LABEL = { edition: "Edición especial", bundle: "Bundle" };
  if (TYPE_LABEL[g.type]) facets.push(`<span class="facet facet-type">${TYPE_LABEL[g.type]}</span>`);
  if (g.releaseDate) {
    const d = new Date(g.releaseDate + "T00:00:00");
    const txt = isNaN(d.getTime()) ? g.releaseDate : d.toLocaleDateString("es-CR", { year: "numeric", month: "long", day: "numeric" });
    facets.push(`<span class="facet facet-date">Disponible el ${escapeHtml(txt)}</span>`);
  }
  // Géneros reales como tags (excluye las pseudo-facetas preventa/estreno/edicion).
  const PSEUDO = ["preventa", "estreno", "edicion"];
  for (const t of (g.genres || [])) {
    if (GENRE_LABELS[t] && !PSEUDO.includes(t) && facets.length < 6) {
      facets.push(`<span class="facet">${escapeHtml(GENRE_LABELS[t])}</span>`);
    }
  }
  return `
    <a class="card" href="/producto/${encodeURIComponent(g.id)}">
      <div class="card-image">
        ${img}
        <span class="badge-preventa">Preventa</span>
        <span class="badge-platform">${escapeHtml(g.platform)}</span>
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(g.title)}</div>
        ${facets.length ? `<div class="product-facets">${facets.join("")}</div>` : ""}
        <div class="price-rows">
          ${principal != null ? `
            <div class="price-row">
              <span class="price-tag">Principal</span>
              <span class="price-value">${formatCRC(principal)}</span>
            </div>
          ` : ""}
          ${secundaria != null ? `
            <div class="price-row secundaria">
              <span class="price-tag">Secundaria</span>
              <span class="price-value">${formatCRC(secundaria)}</span>
            </div>
          ` : ""}
        </div>
      </div>
    </a>
  `;
}

// ¿Este renglón del bundle es SOLO el complemento, sin el juego base? El
// proveedor lo escribe "[DLC Only]", "| only dlc", "| no game" o "Juego DLC" (sin "+":
// confirmado por el dueño, 30/12/2026); un pase de expansión suelto tampoco trae
// el juego. "Juego + dlc" sí lo trae.
const SOLO_DLC = /\b(?:dlc\s+only|only\s+dlc)\b|\|\s*(?:only\s+)?no\s+game\b/i;
const EXTRA_SUELTO = /\bdlc\b|\b(?:expansion|season|booster\s+course|fighters)\s+pass\b/i;
const TRAE_JUEGO = /[+&]\s*(?:dlc|expansion|season|booster|fighters)\b|\b(?:with|includes?|incluye|con)\b/i;
function esSoloDlc(nombre) {
  const n = String(nombre || "");
  return SOLO_DLC.test(n) || (EXTRA_SUELTO.test(n) && !TRAE_JUEGO.test(n));
}
// Nombre sin las marcas del proveedor ni el tamaño ("Zelda | only dlc" → "Zelda").
function nombreLimpio(nombre) {
  return String(nombre || "")
    .replace(/\[\s*[\d.,]+\s*[GM]B\s*\]/gi, " ")
    .replace(/[[(|]?\s*\b(?:dlc\s+only|only\s+dlc)\b\s*[\])]?/gi, " ")
    .replace(/\|\s*(?:only\s+)?no\s+game\b/gi, " ")
    .replace(/\s+/g, " ").replace(/[\s/|]+$/, "").replace(/([^+&\s])\s+dlc$/i, "$1").trim();
}
const nombreConDlc = n => esSoloDlc(n) ? `${nombreLimpio(n)} (solo DLC)` : nombreLimpio(n);
// Bundle de Nintendo en el que NINGÚN renglón trae el juego: "" o el aviso.
// Misma regla que api/_nintendo-cover.js (vista previa del enlace).
function avisoSoloDlc(b, type) {
  const g = b?.games || [];
  if (type !== "nintendo" || !g.length || !g.every(x => esSoloDlc(x.name))) return "";
  return `Solo DLC, no incluye ${g.length === 1 ? "el juego" : "los juegos"}`;
}

function bundleCardHTML(b, type = "nintendo") {
  const soloDlc = avisoSoloDlc(b, type);
  const routes = { nintendo: "nintendo", ps: "ps-bundle", xbox: "xbox-bundle" };
  const badges = { nintendo: "Switch", ps: "PlayStation", xbox: "Xbox" };
  const cover = b.coverUrl
    ? `<img src="${escapeAttr(b.coverUrl)}" alt="${escapeAttr(b.id)}" loading="lazy">`
    : `${placeholderHTML()}`;
  const firstGame = b.games && b.games[0] ? b.games[0].name : "";
  const hasDual = b.priceCRC_principal !== undefined || b.priceCRC_secundaria !== undefined;
  const pub = type !== "nintendo" ? bundlePrecioPublico(b, type) : null;
  const priceRows = pub ? `
      <div class="price-row${pub.modo === "secundaria" ? " secundaria" : ""}">
        <span class="price-tag">${pub.label}</span>
        <span class="price-value">${formatCRC(pub.precio)}</span>
      </div>
  ` : hasDual ? `
    ${b.priceCRC_principal != null ? `
      <div class="price-row">
        <span class="price-tag">Principal</span>
        <span class="price-value">${formatCRC(b.priceCRC_principal)}</span>
      </div>
    ` : ""}
    ${b.priceCRC_secundaria != null ? `
      <div class="price-row secundaria">
        <span class="price-tag">${type === "xbox" ? "Segundo plano" : "Secundaria"}</span>
        <span class="price-value">${formatCRC(b.priceCRC_secundaria)}</span>
      </div>
    ` : ""}
  ` : `
    <div class="price-row">
      <span class="price-tag">Precio</span>
      <span class="price-value">${formatCRC(b.priceCRC)}</span>
    </div>
  `;
  return `
    <a class="card bundle-card" href="/${routes[type]}/${encodeURIComponent(b.id)}">
      <div class="card-image">
        ${cover}
        <span class="badge-platform">${badges[type]}</span>
        ${b.discountPct && pub?.modo !== "secundaria" ? `<span class="badge-discount">−${b.discountPct}%</span>` : ""}
        ${bundleShareButtonHTML(b, type, "card-share-btn")}
      </div>
      <div class="card-body">
        <div class="card-title">${b.title ? escapeHtml(b.title) : `Bundle ${escapeHtml(b.id)}`}</div>
        ${pub?.modo === "secundaria" ? `<div class="card-offer bundle-solo-sec">Solo queda ${pub.label === "Segundo plano" ? "el Segundo plano" : "la secundaria"}</div>` : b.discountPct ? `<div class="card-offer">Ahorra un ${b.discountPct}%</div>` : ""}
        ${soloDlc ? `<div class="bundle-solo-dlc">⚠️ ${soloDlc}</div>` : ""}
        <div class="bundle-meta">
          <span>${b.games?.length || 0} ${soloDlc ? "DLC" : (b.games?.length || 0) === 1 ? "juego" : "juegos"}</span>
          ${b.totalSize ? `<span>&middot; ${escapeHtml(b.totalSize)}</span>` : ""}
        </div>
        ${firstGame ? `<div class="bundle-first">Incluye: ${escapeHtml(type === "nintendo" ? nombreConDlc(firstGame) : firstGame)}…</div>` : ""}
        <div class="price-rows">
          ${priceRows}
        </div>
      </div>
    </a>
  `;
}

async function renderBundle(id, type = "nintendo") {
  if (!loaded) {
    app.innerHTML = `<section class="container empty-state"><p>Cargando bundle...</p></section>`;
    return;
  }
  // Los bundles de Nintendo se bajan bajo demanda (ver ensureNintendo).
  if (type === "nintendo" && !nintendo.bundles.length) {
    app.innerHTML = `<section class="container empty-state"><p>Cargando bundle...</p></section>`;
    await ensureNintendo();
    const r = parseRoute();
    if (!(r.name === "bundle" && String(r.id) === String(id))) return;
  }
  const sources = {
    nintendo: { list: nintendo.bundles || [], platform: "Nintendo Switch", backHref: "/plataforma/Switch", telegram: nintendo.telegramChannel },
    ps: { list: psBundles.bundles || [], platform: "PlayStation", backHref: "/bundles/PS", telegram: psBundles.telegramChannel },
    xbox: { list: xboxBundles.bundles || [], platform: "Xbox", backHref: "/bundles/Xbox", telegram: xboxBundles.telegramChannel },
  };
  const src = sources[type] || sources.nintendo;
  if (type !== "nintendo" && !comboInventory) {
    app.innerHTML = `<section class="container empty-state"><p>Cargando bundle...</p></section>`;
    await inventarioListo();
    const r = parseRoute();
    if (!(r.name === "bundle" && String(r.id) === String(id))) return;
  }
  const b = src.list.find(x => String(x.id) === String(id) && (type === "nintendo" || !bundleLleno(x)));
  if (!b) {
    app.innerHTML = `
      <section class="container empty-state">
        <h2>Bundle no encontrado</h2>
        <p>Ese bundle ya no está disponible o fue retirado.</p>
        <a class="cta" href="${src.backHref}">Ver bundles</a>
      </section>
    `;
    return;
  }
  const soloDlc = avisoSoloDlc(b, type);
  // Título y vista previa propios (Google y al compartir por WhatsApp).
  {
    const nombres = (b.games || []).map(x => type === "nintendo" ? nombreConDlc(x.name) : String(x.name || x).replace(/\s*\|.*$/, "").trim()).filter(Boolean);
    setPageMeta(`${b.title || "Bundle"} | Rey Midas Digitales`,
      nombres.length ? `${soloDlc ? `${soloDlc}. ${nombres.length} DLC` : `${nombres.length} ${nombres.length === 1 ? "juego" : "juegos"}`}: ${nombres.slice(0, 4).join(", ")}${nombres.length > 4 ? " y más" : ""}. Cuenta digital lista para jugar.` : "Bundle de juegos digitales en Rey Midas Digitales.",
      b.coverUrl || b.imageUrl || undefined);
  }
  const cover = b.coverUrl
    ? `<img src="${escapeAttr(b.coverUrl)}" alt="${escapeAttr(b.id)}">`
    : `${placeholderHTML()}`;

  // Bundles PS/Xbox tienen 2 precios (principal/secundaria), Nintendo tiene 1.
  const hasDual = b.priceCRC_principal !== undefined || b.priceCRC_secundaria !== undefined;
  const pub = type !== "nintendo" ? bundlePrecioPublico(b, type) : null;
  const priceForMsg = pub ? pub.precio : hasDual
    ? (b.priceCRC_principal || b.priceCRC_secundaria)
    : b.priceCRC;
  const waMsg = encodeURIComponent(`Hola, me interesa el BUNDLE ${b.id}${pub?.modo === "secundaria" ? ` en ${pub.label.toUpperCase()}` : ""} (${b.games?.length || 0} ${soloDlc ? "DLC" : (b.games?.length || 0) === 1 ? "juego" : "juegos"} por ${formatCRC(priceForMsg)}).${soloDlc ? ` Entiendo que es ${soloDlc.replace(/^S/, "s")}.` : ""} ¿Sigue disponible?`);

  const priceBlock = pub ? `
    <div class="price-options">
      <div class="price-card ${pub.modo}">
        <div class="price-label">${pub.modo === "secundaria" ? (type === "xbox" ? "Segundo plano" : "Cuenta Secundaria") : "Cuenta Principal"}</div>
        <div class="price-amount">${formatCRC(pub.precio)}</div>
        <div class="price-note">${pub.modo === "secundaria"
          ? `Solo queda ${type === "xbox" ? "el Segundo plano" : "la secundaria"} · jugás con internet, desde la cuenta que te damos`
          : "Jugás con tu usuario personal · Una sola consola · No necesita internet"}</div>
      </div>
    </div>
  ` : hasDual ? `
    <div class="price-options">
      ${b.priceCRC_principal != null ? `
        <div class="price-card principal">
          <div class="price-label">Cuenta Principal</div>
          <div class="price-amount">${formatCRC(b.priceCRC_principal)}</div>
          <div class="price-note">Jugás con tu usuario personal · Una sola consola · No necesita internet</div>
        </div>
      ` : ""}
      ${b.priceCRC_secundaria != null ? `
        <div class="price-card secundaria">
          <div class="price-label">${type === "xbox" ? "Segundo plano" : "Cuenta Secundaria"}</div>
          <div class="price-amount">${formatCRC(b.priceCRC_secundaria)}</div>
          <div class="price-note">Más económico · jugás con internet, desde la cuenta que te damos</div>
        </div>
      ` : ""}
    </div>
  ` : `
    <div class="bundle-price">
      <span class="price-label">Precio del bundle</span>
      <span class="price-amount">${formatCRC(b.priceCRC)}</span>
    </div>
  `;

  app.innerHTML = `
    <section class="container product-page">
      <a class="back-link" href="${src.backHref}">&larr; Volver a bundles</a>
      <div class="product-grid">
        <div class="product-image">
          ${cover}
          ${b.discountPct && pub?.modo !== "secundaria" ? `<span class="badge-discount badge-discount-lg">−${b.discountPct}%</span>` : ""}
          ${bundleShareButtonHTML(b, type, "product-share-btn bundle-share-btn")}
        </div>
        <div class="product-info">
          <span class="product-platform">${escapeHtml(src.platform)}</span>
          <h1>${b.title ? escapeHtml(b.title) : `Bundle ${escapeHtml(b.id)}`}</h1>
          <p class="product-desc">Cuenta ${escapeHtml(src.platform)} con ${soloDlc ? "los siguientes DLC (contenido adicional)" : "los siguientes juegos preinstalados"}. Total: ${b.games?.length || 0} ${soloDlc ? "DLC" : (b.games?.length || 0) === 1 ? "juego" : "juegos"}${b.totalSize ? ` &middot; ${escapeHtml(b.totalSize)}` : ""}.</p>

          ${soloDlc ? `
            <div class="bundle-solo-dlc bundle-solo-dlc-lg">⚠️ ${soloDlc}
              <span>Es contenido adicional: para usarlo necesitás tener el juego.</span>
            </div>
          ` : ""}
          ${b.discountPct && pub?.modo !== "secundaria" ? `
            <div class="bundle-offer">
              <span class="bundle-offer-pct">🔥 Ahorra un ${b.discountPct}%</span>
              <span class="bundle-offer-note">Oferta por tiempo limitado y única</span>
            </div>
          ` : ""}

          ${priceBlock}

          ${(type === "ps" || type === "xbox") && pub?.modo === "principal" && Number(b.priceCRC_principal ?? b.priceCRC) > 0 ? `
            <div class="bundle-carrito">
              <button type="button" class="cta" id="bundleAddBtn">🛒 Agregar al carrito (Principal · ${formatCRC(Number(b.priceCRC_principal ?? b.priceCRC))})</button>
              <div class="cart-entrega" id="bundleEntrega"></div>
            </div>` : ""}
          <div class="bundle-cta-row">
            <a class="cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${waMsg}" target="_blank" rel="noopener">
              Comprar por WhatsApp
            </a>
            ${src.telegram ? `
              <a class="cta-telegram" href="${escapeAttr(src.telegram)}" target="_blank" rel="noopener">
                Ver en Telegram
              </a>
            ` : ""}
          </div>

          <div class="bundle-games">
            <h3>${soloDlc ? "DLC incluidos" : "Juegos incluidos"}</h3>
            <ul>
              ${(b.games || []).map(g => `
                <li>
                  <span class="g-name">${escapeHtml(type === "nintendo" ? nombreConDlc(g.name) : g.name)}</span>
                  ${g.size ? `<span class="g-size">${escapeHtml(g.size)}</span>` : ""}
                </li>
              `).join("")}
            </ul>
          </div>
        </div>
      </div>
    </section>
  `;
  if ((type === "ps" || type === "xbox") && pub?.modo === "principal") montarBundleCarrito(b);
}

// Bundle de la web en el carrito: id "bundle:BPS005" (Xbox "bundle:BXB001"), solo principal.
const esBundleXbox = id => /^(bundle:)?BXB/i.test(String(id || ""));
function bundleItemDe(b) {
  return { id: `bundle:${b.id}`, title: b.title || `Bundle ${b.id}`, platform: esBundleXbox(b.id) ? "Xbox" : "PS5/PS4", imageUrl: b.coverUrl || "",
    _manualPrices: true, priceCRC_principal: Number(b.priceCRC_principal ?? b.priceCRC) };
}
async function montarBundleCarrito(b) {
  const btn = document.getElementById("bundleAddBtn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (addToCart(bundleItemDe(b), "principal")) {
      showToast("Bundle agregado al carrito");
      btn.textContent = "Agregado ✓ · Ver carrito";
      btn.onclick = () => navigate("/carrito");
    } else {
      showToast("Ese bundle ya está en tu carrito");
    }
  });
  await ensureComboInventory().catch(() => null);
  const box = document.getElementById("bundleEntrega");
  if (!box) return;
  const e = entregaCarrito({ ...bundleItemDe(b), modality: "principal" });
  box.innerHTML = `<span class="cart-entrega-tag cart-entrega--${e}">${ETIQUETA_ENTREGA[e]}</span>`;
}

function bindAddButtons(game) {
  document.querySelectorAll("[data-add]").forEach(btn => {
    btn.addEventListener("click", () => {
      const mod = btn.dataset.add;
      const added = addToCart(game, mod);
      if (added) {
        showToast(`Agregado al carrito (${mod === "principal" ? "Principal" : "Secundaria"})`);
        btn.textContent = "Agregado ✓";
        btn.classList.add("added");
        setTimeout(() => {
          btn.textContent = "Agregar al carrito";
          btn.classList.remove("added");
        }, 2000);
      } else {
        showToast("Ese juego ya está en tu carrito");
      }
    });
  });
}

// ============================================================
// Carrito (vista)
// ============================================================
function renderCart() {
  setPageMeta("Carrito | Rey Midas Digitales");
  const items = loadCart();
  if (!items.length) {
    app.innerHTML = `
      <section class="container empty-state">
        <h2>Tu carrito está vacío</h2>
        <p>Agregá juegos desde el catálogo y los pedís todos juntos por WhatsApp.</p>
        <a class="cta" href="/">Ir al catálogo</a>
      </section>
    `;
    return;
  }
  const total = items.reduce((s, i) => s + i.priceCRC, 0);
  app.innerHTML = `
    <section class="container cart-page">
      <a class="back-link" href="/">&larr; Seguir comprando</a>
      <h1 class="cart-title">Tu pedido</h1>
      <div class="cart-list">
        ${items.map(cartItemHTML).join("")}
      </div>
      <div class="cart-summary">
        <div class="cart-cofre-hint">
          ${COIN_IMG} Esta compra suma <strong>1 moneda</strong> al <a href="/cofre">Cofre de Oro del Rey Midas</a>. Con 7 monedas canjeás un juego gratis.
        </div>
        <div class="cart-row total">
          <span>Total</span>
          <span class="cart-total">${formatCRC(total)}</span>
        </div>
        <p class="cart-tiempos">⚡ <strong>Entrega inmediata:</strong> en minutos · 🕐 <strong>Por pedido:</strong> de 1 a 3 horas máximo (preparamos la cuenta)</p>
        <div id="cartTarjeta"></div>
        <button id="checkoutBtn" class="cta cta-wa">Enviar pedido por WhatsApp</button>
        <button id="clearCartBtn" class="cta-secondary">Vaciar carrito</button>
        <p class="cart-note">Te respondemos para confirmar disponibilidad y enviarte los datos de pago (SINPE o transferencia).</p>
      </div>
    </section>
  `;
  bindCartActions();
  marcarEntregaCarrito(items);
}

// ===== Entrega de cada juego del carrito =====
// ⚡ "inmediata": hay un cupo listo en una cuenta ya comprada (el mismo
// inventario de Entrega inmediata). 🕐 "pedido": hay que comprar la licencia y
// preparar la cuenta (1 a 3 h). Una secundaria sin cupo no se puede pagar con
// saldo: casi nunca hay. Misma regla que api/_inventario.js (entregaDe).
// Consola para la entrega: la del perfil o, si el perfil no tiene (cuentas de
// admin), la que se eligió en el carrito.
const CONSOLA_KEY = "rmd_consola";
function consolaCliente() {
  const p = String(currentUser?.console || "").toUpperCase();
  if (["PS5", "PS4", "XBOX"].includes(p)) return p;
  try { const e = localStorage.getItem(CONSOLA_KEY) || ""; return ["PS5", "PS4", "XBOX"].includes(e) ? e : ""; } catch { return ""; }
}
function entregaCarrito(item) {
  // Con la consola del perfil: un cliente de PS5 puede usar el cupo PS5 de un
  // juego de PS4; uno de PS4 solo cupos PS4 (igual que api/_inventario.js).
  const c = consolaCliente();
  if (/^bundle:/i.test(String(item.id))) {
    if (item.modality === "secundaria") return "sin-secundaria";
    const inv = comboBundles[String(item.id).replace(/^bundle:/i, "").toUpperCase()];
    const pl = String(item.platform || "");
    // Bundle Xbox: cupo de Principal (un cliente de PlayStation no lo usa).
    if (/xbox/i.test(pl)) return inv && inv.xbox > 0 && c !== "PS5" && c !== "PS4" ? "inmediata" : "pedido";
    const p5 = pl.includes("PS5") && c !== "PS4", p4 = pl.includes("PS4") && c !== "PS5";
    return inv && ((p5 && inv.ps5 > 0) || (p4 && inv.ps4 > 0)) ? "inmediata" : "pedido";
  }
  const key = invTitleKey(item.title);
  const pl = String(item.platform || "");
  const xbox = /xbox/i.test(pl);
  const inv = comboInvDe(key, xbox);
  let ps5 = pl.includes("PS5"), ps4 = pl.includes("PS4");
  if (c === "PS5" && !xbox) { ps5 = ps5 || ps4; ps4 = false; }
  else if (c === "PS4" && !xbox) { ps5 = false; }
  if (item.modality === "secundaria") {
    const hay = inv && (xbox ? inv.sec > 0 : (ps5 && inv.sec_ps5 > 0) || (ps4 && inv.sec_ps4 > 0) || (!ps4 && !ps5 && inv.sec > 0));
    return hay ? "inmediata" : "sin-secundaria";
  }
  const hay = inv && (xbox ? inv.xbox > 0 : (ps5 && inv.ps5 > 0) || (ps4 && inv.ps4 > 0));
  return hay ? "inmediata" : "pedido";
}
const ETIQUETA_ENTREGA = { inmediata: "⚡ Entrega inmediata", pedido: "🕐 Por pedido: de 1 a 3 horas máximo", "sin-secundaria": "⚠️ Secundaria sin cupo" };

async function marcarEntregaCarrito(items) {
  await ensureComboInventory().catch(() => null);
  if (parseRoute().name !== "cart") return;
  for (const item of items) {
    const box = document.querySelector(`[data-entrega="${CSS.escape(item.id)}|${item.modality}"]`);
    if (!box) continue;
    const e = entregaCarrito(item);
    item.entrega = e;
    if (e !== "sin-secundaria") {
      box.innerHTML = `<span class="cart-entrega-tag cart-entrega--${e}">${ETIQUETA_ENTREGA[e]}</span>`;
      continue;
    }
    const g = allGames.find(x => String(x.id) === String(item.id));
    const pPrincipal = g ? (g._manualPrices ? g.priceCRC_principal : principalCRC(g.priceUSD, g.platform)) : null;
    const wa = `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(`Hola Rey Midas, ¿tienen cuenta SECUNDARIA de ${item.title} (${item.platform})?`)}`;
    box.innerHTML = `
      <div class="cart-sin-sec">
        <p>⚠️ No hay secundaria disponible en este momento, solo principal.</p>
        <div class="cart-sin-sec-btns">
          ${pPrincipal ? `<button type="button" class="pc-btn" data-a-principal="${escapeAttr(item.id)}">Cambiar a principal (${formatCRC(pPrincipal)})</button>` : ""}
          <a class="pc-btn" href="${wa}" target="_blank" rel="noopener">Consultar por WhatsApp</a>
        </div>
      </div>`;
    box.querySelector("[data-a-principal]")?.addEventListener("click", () => {
      removeFromCart(item.id, "secundaria");
      if (!addToCart(g, "principal")) showToast("La principal de ese juego ya está en tu carrito");
      renderCart();
    });
  }
  montarPagoTarjeta(items);
}

function cartItemHTML(item) {
  const img = item.imageUrl
    ? `<img src="${escapeAttr(item.imageUrl)}" alt="${escapeAttr(item.title)}">`
    : `${placeholderHTML()}`;
  const modLabel = item.modality === "principal" ? "Cuenta Principal" : "Cuenta Secundaria";
  const modClass = item.modality === "principal" ? "principal" : "secundaria";
  return `
    <div class="cart-item">
      <div class="cart-img">${img}</div>
      <div class="cart-info">
        <div class="cart-game-title">${escapeHtml(item.title)}</div>
        <div class="cart-meta">
          <span class="cart-platform">${escapeHtml(item.platform)}</span>
          <span class="cart-modality ${modClass}">${modLabel}</span>
        </div>
        <div class="cart-entrega" data-entrega="${escapeAttr(item.id)}|${escapeAttr(item.modality)}"></div>
      </div>
      <div class="cart-price">${formatCRC(item.priceCRC)}</div>
      <button class="cart-remove" data-remove-id="${escapeAttr(item.id)}" data-remove-mod="${item.modality}" aria-label="Quitar del carrito">&times;</button>
    </div>
  `;
}

function bindCartActions() {
  document.querySelectorAll("[data-remove-id]").forEach(btn => {
    btn.addEventListener("click", () => {
      removeFromCart(btn.dataset.removeId, btn.dataset.removeMod);
      renderCart();
    });
  });
  const clearBtn = document.getElementById("clearCartBtn");
  if (clearBtn) clearBtn.addEventListener("click", () => {
    if (confirm("¿Vaciar el carrito?")) { clearCart(); renderCart(); }
  });
  const checkoutBtn = document.getElementById("checkoutBtn");
  if (checkoutBtn) checkoutBtn.addEventListener("click", checkout);
}

function checkout() {
  const items = loadCart();
  if (!items.length) return;
  const total = items.reduce((s, i) => s + i.priceCRC, 0);
  const lines = items.map((i, idx) => {
    const e = comboInventory ? entregaCarrito(i) : null;
    return `${idx + 1}. ${i.title} (${i.platform}) — ${i.modality === "principal" ? "CUENTA PRINCIPAL" : "CUENTA SECUNDARIA"} — ${formatCRC(i.priceCRC)}${e ? ` — ${ETIQUETA_ENTREGA[e]}` : ""}`;
  });
  const msg = [
    "Hola Rey Midas, quiero pedir lo siguiente:",
    "",
    ...lines,
    "",
    `*Total: ${formatCRC(total)}*`,
    "",
    "¿Me confirman disponibilidad y datos de pago? Gracias.",
  ].join("\n");
  window.open(`https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msg)}`, "_blank");
}

// ============================================================
// 👑 Tarjeta del Rey — saldo prepago y tarjetas de regalo (api/tarjeta.js)
// El cliente compra saldo por SINPE (el dueño lo acredita en Admin) y paga
// desde el carrito. Si el saldo no alcanza, se usa lo que hay y el resto va
// por SINPE. El pedido queda pendiente hasta que el dueño lo entrega; si lo
// cancela, el saldo vuelve solo. El saldo no se retira ni se transfiere.
// ============================================================
const TABLA_TARJETA_RESPALDO = [
  { monto: 7500, bono: 0 }, { monto: 10000, bono: 500 }, { monto: 20000, bono: 1500 },
  { monto: 30000, bono: 3000 }, { monto: 50000, bono: 6000 },
];
let tarjetaCache = null, tarjetaT = 0, tablaTarjeta = null;
async function cargarTarjeta(forzar = false) {
  if (!currentUser) return null;
  if (!forzar && tarjetaCache && Date.now() - tarjetaT < 60000) return tarjetaCache;
  try {
    tarjetaCache = await apiPost("/api/tarjeta", { action: "mia" });
  } catch (err) {
    tarjetaCache = { saldo: 0, movimientos: [], pedidos: [], error: err.message, falta: !!err.data?.falta_migracion };
  }
  tarjetaT = Date.now();
  if (tarjetaCache.tabla) tablaTarjeta = tarjetaCache.tabla;
  return tarjetaCache;
}
async function cargarTablaTarjeta() {
  if (tablaTarjeta) return tablaTarjeta;
  try { tablaTarjeta = (await apiPost("/api/tarjeta", { action: "tabla" })).tabla; }
  catch { tablaTarjeta = TABLA_TARJETA_RESPALDO; }
  return tablaTarjeta;
}

function tarjetaVisualHTML({ saldo, nombre, rm, etiqueta = "Saldo" }) {
  return `
    <div class="trey-card" role="img" aria-label="Tarjeta del Rey${saldo != null ? `, ${escapeAttr(etiqueta)} ${escapeAttr(formatCRC(saldo))}` : ""}">
      <div class="trey-brillo" aria-hidden="true"></div>
      <div class="trey-top">
        <span class="trey-marca">👑 TARJETA DEL REY</span>
        <img class="trey-logo" src="/assets/logo-sm.webp" alt="" aria-hidden="true">
      </div>
      <div class="trey-chip" aria-hidden="true"></div>
      <div class="trey-saldo-lbl">${escapeHtml(etiqueta)}</div>
      <div class="trey-saldo">${saldo != null ? escapeHtml(formatCRC(saldo)) : "—"}</div>
      <div class="trey-bottom">
        <span>${escapeHtml((nombre || "REY MIDAS DIGITALES").toUpperCase())}</span>
        <span>${rm ? escapeHtml(rm) : "reymidascr.com"}</span>
      </div>
    </div>`;
}

function waTarjetaUrl(t, regalo) {
  const rm = currentUser?.customer_number ? ` (mi código es ${fmtClientId(currentUser.customer_number)})` : "";
  const recibe = t.bono ? ` (recibe ${formatCRC(t.monto + t.bono)} con el premio)` : "";
  const msg = regalo
    ? `Hola Rey Midas, quiero comprar una Tarjeta del Rey de REGALO de ${formatCRC(t.monto)}${recibe}${rm}. ¿Me pasan los datos del SINPE?`
    : `Hola Rey Midas, quiero recargar mi Tarjeta del Rey con ${formatCRC(t.monto)}${recibe}${rm}. ¿Me pasan los datos del SINPE?`;
  return `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msg)}`;
}

function canjeTarjetaHTML() {
  return `
    <form class="trey-canje" data-trey-canje>
      <label for="treyCodigo">¿Te regalaron una Tarjeta del Rey?</label>
      <div class="trey-canje-fila">
        <input id="treyCodigo" name="codigo" placeholder="RMD-XXXX-XXXX" autocomplete="off" autocapitalize="characters" maxlength="20" required>
        <button type="submit" class="login-submit-btn">Canjear</button>
      </div>
      <p class="form-status" data-trey-canje-st></p>
    </form>`;
}
function bindCanjeTarjeta(root, alTerminar) {
  root.querySelectorAll("[data-trey-canje]").forEach(form => form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const st = form.querySelector("[data-trey-canje-st]");
    const btn = form.querySelector("button");
    btn.disabled = true; st.className = "form-status"; st.textContent = "Canjeando…";
    try {
      const r = await apiPost("/api/tarjeta", { action: "canjear", codigo: form.elements.codigo.value });
      st.className = "form-status ok";
      st.textContent = `✅ Se sumaron ${formatCRC(r.acreditado)}. Tu saldo: ${formatCRC(r.saldo)}`;
      form.reset();
      await cargarTarjeta(true);
      refrescarAvisos(true);
      if (alTerminar) setTimeout(alTerminar, 1500);
    } catch (err) {
      st.className = "form-status error"; st.textContent = err.message;
    } finally { btn.disabled = false; }
  }));
}

async function renderTarjeta() {
  setPageMeta("🎁 Tarjetas de regalo · Tarjeta del Rey | Rey Midas Digitales",
    "Recargá saldo para tus juegos y te regalamos saldo extra: hasta ₡6 000 de premio. Ideal para regalar. Solo en Rey Midas Digitales.");
  const tabla = await cargarTablaTarjeta();
  const t = currentUser ? await cargarTarjeta(true) : null;
  const nombre = currentUser?.full_name || "";
  const rm = currentUser?.customer_number ? fmtClientId(currentUser.customer_number) : "";
  app.innerHTML = `
    <section class="container trey-page">
      <div class="trey-hero">
        <div class="trey-hero-texto">
          <span class="trey-eyebrow">🎁 Tarjetas de regalo</span>
          <h1>👑 Tarjeta del Rey</h1>
          <p class="trey-lead">Saldo prepago para tus juegos. <strong>Recargá y te regalamos saldo extra</strong>, pagá desde el carrito y regalala a quien querás.</p>
          <ul class="trey-ventajas">
            <li>🎁 Hasta <strong>${formatCRC(Math.max(...tabla.map(x => x.bono)))}</strong> de premio por recarga</li>
            <li>🛒 Pagás tus juegos al toque desde el carrito</li>
            <li>🎄 Perfecta para regalar</li>
            <li>♾️ El saldo no vence</li>
          </ul>
        </div>
        <div class="trey-hero-card">
          ${t && !t.falta ? tarjetaVisualHTML({ saldo: t.saldo, nombre, rm }) : tarjetaVisualHTML({ saldo: 56000, nombre: nombre || "Tu nombre", rm: rm || "RM-0000" })}
        </div>
      </div>

      <h2 class="trey-h2">Elegí tu tarjeta</h2>
      <div class="trey-opciones">
        ${tabla.map(x => `
          <div class="trey-opcion${x.bono >= 3000 ? " trey-opcion--top" : ""}">
            ${x.bono ? `<span class="trey-bono">+${formatCRC(x.bono)} de regalo</span>` : `<span class="trey-bono trey-bono--sin">Ideal para un combo</span>`}
            <div class="trey-pagas">Pagás <strong>${formatCRC(x.monto)}</strong></div>
            <div class="trey-recibis">Recibís<br><span>${formatCRC(x.monto + x.bono)}</span></div>
            <a class="cta cta-wa trey-btn" href="${waTarjetaUrl(x, false)}" target="_blank" rel="noopener">Recargar mi tarjeta</a>
            <button type="button" class="cta-secondary trey-btn" data-regalar="${x.monto}">🎁 Regalarla</button>
          </div>`).join("")}
      </div>

      <div class="trey-cols">
        <div class="trey-box">
          <h2>¿Cómo funciona?</h2>
          <ol class="trey-pasos">
            <li>Elegí el monto y escribinos por WhatsApp.</li>
            <li>Pagás por SINPE Móvil y te acreditamos el saldo <strong>con el premio incluido</strong>.</li>
            <li>Agregás tus juegos al carrito y tocás <strong>"Pagar con mi Tarjeta del Rey"</strong>.</li>
            <li>Te entregamos por WhatsApp como siempre. Si el saldo no alcanza, el resto lo pagás por SINPE.</li>
          </ol>
        </div>
        <div class="trey-box">
          <h2>Canjear un regalo</h2>
          ${currentUser ? canjeTarjetaHTML() : `<p>Iniciá sesión para canjear tu código y ver tu saldo.</p><a class="cta" href="/login">Iniciar sesión</a>`}
          <p class="trey-letra">El saldo solo sirve para comprar en Rey Midas Digitales: no se cambia por efectivo ni se pasa a otra cuenta. Las compras con saldo también suman moneda en el Cofre de Oro.</p>
        </div>
      </div>
    </section>`;
  bindCanjeTarjeta(app, () => { if (parseRoute().name === "tarjeta") renderTarjeta(); });
  app.querySelectorAll("[data-regalar]").forEach(b => b.addEventListener("click", () => abrirRegalo(+b.dataset.regalar, tabla)));
}

// Regalar una tarjeta NUEVA: a un cliente de la tienda (por su RM, se le
// acredita sola cuando confirmamos el SINPE) o a alguien sin cuenta (código).
function abrirRegalo(monto, tabla) {
  document.getElementById("regaloSheet")?.remove();
  const hoja = document.createElement("div");
  hoja.id = "regaloSheet";
  hoja.className = "share-sheet";
  const opciones = tabla.map(x => `<option value="${x.monto}"${x.monto === monto ? " selected" : ""}>${formatCRC(x.monto)}${x.bono ? ` → recibe ${formatCRC(x.monto + x.bono)}` : ""}</option>`).join("");
  hoja.innerHTML = `
    <div class="share-sheet-backdrop" data-cerrar></div>
    <div class="share-sheet-card regalo-card" role="dialog" aria-label="Regalar una Tarjeta del Rey">
      <button type="button" class="popup-close" data-cerrar aria-label="Cerrar">✕</button>
      <h2>🎁 Regalar una Tarjeta del Rey</h2>
      <div class="regalo-tabs" role="tablist">
        <button type="button" class="regalo-tab is-active" data-modo="cliente">A un cliente de Rey Midas</button>
        <button type="button" class="regalo-tab" data-modo="codigo">A alguien sin cuenta</button>
      </div>
      <div class="regalo-panel" data-panel-modo="cliente">
        ${currentUser ? `
        <form id="regaloForm" class="aviso-form">
          <label>Código RM de la persona
            <div class="trey-canje-fila"><input name="rm" placeholder="RM-0083" autocomplete="off" required><button type="button" class="cta-secondary" id="regaloBuscar">Buscar</button></div>
          </label>
          <p class="regalo-para" id="regaloPara" hidden></p>
          <label>Tarjeta <select name="monto">${opciones}</select></label>
          <label>Mensaje (opcional) <input name="mensaje" maxlength="160" placeholder="¡Feliz cumple, mae!"></label>
          <button type="submit" class="login-submit-btn" disabled>Pedir regalo</button>
          <p class="form-status" id="regaloSt"></p>
          <p class="field-hint">Pagás por SINPE y, cuando lo confirmamos, se le acredita sola con el premio incluido y le llega un aviso 🔔 con tu mensaje.</p>
        </form>` : `<p>Para regalarle a un cliente por su código RM, <a href="/login">iniciá sesión</a>.</p>`}
      </div>
      <div class="regalo-panel" data-panel-modo="codigo" hidden>
        <p>Te mandamos un código RMD-XXXX-XXXX con una imagen lista para enviar por WhatsApp. La persona lo canjea al crear su cuenta.</p>
        <label class="aviso-form">Tarjeta <select id="regaloCodMonto">${opciones}</select></label>
        <a class="cta cta-wa" id="regaloCodWa" target="_blank" rel="noopener">Pedirla por WhatsApp</a>
      </div>
    </div>`;
  document.body.appendChild(hoja);
  const cerrar = () => hoja.remove();
  hoja.querySelectorAll("[data-cerrar]").forEach(el => el.addEventListener("click", cerrar));
  hoja.querySelectorAll(".regalo-tab").forEach(t => t.addEventListener("click", () => {
    hoja.querySelectorAll(".regalo-tab").forEach(x => x.classList.toggle("is-active", x === t));
    hoja.querySelectorAll("[data-panel-modo]").forEach(p => { p.hidden = p.dataset.panelModo !== t.dataset.modo; });
  }));
  const fila = m => tabla.find(x => x.monto === +m) || { monto: +m, bono: 0 };
  const codSel = hoja.querySelector("#regaloCodMonto"), codWa = hoja.querySelector("#regaloCodWa");
  const pintarWa = () => { codWa.href = waTarjetaUrl(fila(codSel.value), true); };
  codSel.addEventListener("change", pintarWa); pintarWa();

  const form = hoja.querySelector("#regaloForm");
  if (!form) return;
  const st = hoja.querySelector("#regaloSt"), para = hoja.querySelector("#regaloPara"), enviar = form.querySelector("button[type=submit]");
  let elegido = null;
  const buscar = async () => {
    st.textContent = ""; para.hidden = true; enviar.disabled = true; elegido = null;
    if (!form.elements.rm.value.trim()) return;
    try {
      const r = await apiPost("/api/tarjeta", { action: "destinatario", rm: form.elements.rm.value });
      elegido = r; para.hidden = false;
      para.textContent = `🎁 Para: ${r.alias} (${fmtClientId(r.rm)})`;
      enviar.disabled = false;
    } catch (err) { st.className = "form-status error"; st.textContent = err.message; }
  };
  hoja.querySelector("#regaloBuscar").addEventListener("click", buscar);
  form.elements.rm.addEventListener("change", buscar);
  form.elements.rm.addEventListener("input", () => { enviar.disabled = true; para.hidden = true; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!elegido) return buscar();
    const f = fila(form.elements.monto.value);
    if (!confirm(`¿Pedir una Tarjeta del Rey de ${formatCRC(f.monto)} para ${elegido.alias}? La pagás por SINPE.`)) return;
    enviar.disabled = true; st.className = "form-status"; st.textContent = "Un momento…";
    try {
      const r = await apiPost("/api/tarjeta", { action: "regalar", rm: elegido.rm, monto: f.monto, mensaje: form.elements.mensaje.value });
      const en = r.envio;
      const msg = `Hola Rey Midas, quiero pagar un REGALO de Tarjeta del Rey 🎁\nPedido: ${en.codigo}\nPara: ${en.para} (${fmtClientId(en.para_rm)})\nMonto: ${formatCRC(en.monto)}${en.bono ? ` (recibe ${formatCRC(en.monto + en.bono)} con el premio)` : ""}\nDe: ${currentUser.full_name || ""} (${fmtClientId(currentUser.customer_number)})\n¿Me pasan los datos del SINPE?`;
      form.outerHTML = `
        <div class="regalo-ok">
          <p class="form-status ok">✅ Pedido de regalo <strong>${escapeHtml(en.codigo)}</strong> para <strong>${escapeHtml(en.para)}</strong></p>
          <p>Pagá <strong>${formatCRC(en.monto)}</strong> por SINPE y avisanos: cuando lo confirmamos, le llega solo${en.bono ? ` con ${formatCRC(en.bono)} de premio` : ""}.</p>
          <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Pagar por WhatsApp</a>
          <p class="field-hint">Lo ves en Mi cuenta → Tu Tarjeta del Rey → Regalos.</p>
        </div>`;
      tarjetaCache = null;
    } catch (err) { st.className = "form-status error"; st.textContent = err.message; enviar.disabled = false; }
  });
}

const TIPO_MOV = { recarga: "Recarga", bono: "Premio", compra: "Compra", reembolso: "Devolución", regalo: "Tarjeta de regalo", ajuste: "Ajuste" };
function movimientosHTML(movs) {
  if (!movs?.length) return `<p class="trey-vacio">Todavía no tenés movimientos.</p>`;
  return `<ul class="trey-movs">${movs.map(m => `
    <li><span>${escapeHtml(TIPO_MOV[m.tipo] || m.tipo)}<small>${escapeHtml(m.nota || "")} · ${new Date(m.created_at).toLocaleDateString("es-CR")}</small></span>
      <b class="${m.monto < 0 ? "neg" : "pos"}">${m.monto < 0 ? "−" : "+"}${escapeHtml(formatCRC(Math.abs(m.monto)))}</b></li>`).join("")}</ul>`;
}

// Mi cuenta: Tarjeta, Cofre y Embajador van como renglones chicos que se abren
// al tocarlos, para que lo primero que vea el cliente sea su código y sus compras.
function acctFoldHTML(titulo, resumen, cuerpo, abierto = false) {
  return `<details class="acct-fold"${abierto ? " open" : ""}>
    <summary><span class="acct-fold-t">${titulo}</span><span class="acct-fold-v">${resumen}</span></summary>
    <div class="acct-fold-body">${cuerpo}</div>
  </details>`;
}

// Mi cuenta: la tarjeta con su saldo, canje y movimientos.
async function renderMiTarjeta() {
  const box = document.getElementById("acctTarjeta");
  if (!box) return;
  const t = await cargarTarjeta(true);
  if (!t || t.falta) { box.innerHTML = ""; return; }
  // Si la sección se vuelve a dibujar mientras el cliente escribe un código, no se lo borramos.
  const escrito = box.querySelector("#treyCodigo")?.value || "";
  const pend = (t.pedidos || []).filter(p => p.estado === "pendiente");
  const abierta = !!box.querySelector("details.acct-fold")?.open;
  const resumen = `${formatCRC(t.saldo || 0)}${pend.length ? ` · ⏳ ${pend.length}` : ""}`;
  box.innerHTML = acctFoldHTML("👑 Tarjeta del Rey", resumen, `
    <div class="trey-acct">
      <div class="trey-acct-card">${tarjetaVisualHTML({ saldo: t.saldo, nombre: currentUser.full_name, rm: fmtClientId(currentUser.customer_number) })}</div>
      <div class="trey-acct-info">
        <h2>👑 Tu Tarjeta del Rey</h2>
        ${t.error ? `<p class="form-status error">${escapeHtml(t.error)}</p>` : ""}
        <div class="trey-acct-btns">
          <a class="cta" href="/tarjeta">Recargar</a>
          ${t.saldo > 0 ? `<a class="cta-secondary" href="/carrito">Usar mi saldo</a>` : ""}
        </div>
        ${pend.length ? `<p class="trey-pend">⏳ ${pend.length} pedido(s) pagado(s) con saldo esperando entrega.</p>` : ""}
        ${canjeTarjetaHTML()}
        <details class="trey-det"><summary>Movimientos</summary>${movimientosHTML(t.movimientos)}</details>
        ${regalosCuentaHTML(t)}
      </div>
    </div>`, abierta);
  if (escrito) box.querySelector("#treyCodigo").value = escrito;
  bindCanjeTarjeta(box, renderMiTarjeta);
  box.querySelectorAll("[data-envio-cancelar]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("¿Cancelar este pedido de regalo? (Si ya pagaste, escribinos por WhatsApp.)")) return;
    try { await apiPost("/api/tarjeta", { action: "regalo-cancelar", id: b.dataset.envioCancelar }); showToast("Regalo cancelado"); renderMiTarjeta(); }
    catch (err) { showToast(err.message); }
  }));
  box.querySelectorAll("[data-envio-ver]").forEach(b => b.addEventListener("click", () => {
    const r = (t.regalos_recibidos || []).find(x => x.id === b.dataset.envioVer);
    const cont = box.querySelector(`[data-envio-img="${b.dataset.envioVer}"]`);
    // Sin código: el regalo ya está acreditado (el "REG-…" es solo el número de pedido).
    if (r && cont) mostrarImagenRegalo({ ...r, codigo: null, para: currentUser.full_name?.split(/\s+/)[0] || "" }, cont);
  }));
}

function regalosCuentaHTML(t) {
  const env = t.regalos_enviados || [], rec = t.regalos_recibidos || [];
  const est = { pendiente: "⏳ Esperando el pago", acreditado: "✅ Entregado", cancelado: "Cancelado" };
  return `
    <details class="trey-det"${rec.length ? " open" : ""}><summary>🎁 Regalos${rec.length || env.length ? ` (${rec.length + env.length})` : ""}</summary>
      <p class="trey-vacio">¿Querés regalarle saldo a alguien? <a href="/tarjeta">Elegí una tarjeta</a> y tocá "🎁 Regalarla".</p>
      ${rec.length ? `<h4 class="trey-sub">Recibidos</h4><ul class="trey-movs">${rec.map(r => `
        <li><span>De ${escapeHtml(r.de)} · ${escapeHtml(formatCRC(r.monto + r.bono))}${r.mensaje ? `<small>“${escapeHtml(r.mensaje)}”</small>` : ""}<small>${new Date(r.created_at).toLocaleDateString("es-CR")}</small>
          <span class="trey-envio-img" data-envio-img="${escapeAttr(r.id)}"></span></span>
          <button type="button" class="pc-btn" data-envio-ver="${escapeAttr(r.id)}">Ver tarjeta</button></li>`).join("")}</ul>` : ""}
      ${env.length ? `<h4 class="trey-sub">Enviados</h4><ul class="trey-movs">${env.map(e => `
        <li><span>${escapeHtml(e.codigo)} · para ${escapeHtml(e.para)} · ${escapeHtml(formatCRC(e.monto))}<small>${est[e.estado] || e.estado} · ${new Date(e.created_at).toLocaleDateString("es-CR")}</small></span>
          ${e.estado === "pendiente" ? `<button type="button" class="pc-btn" data-envio-cancelar="${escapeAttr(e.id)}">Cancelar</button>` : ""}</li>`).join("")}</ul>` : ""}
    </details>`;
}

// Carrito: pagar con el saldo.
async function montarPagoTarjeta(items) {
  const box = document.getElementById("cartTarjeta");
  if (!box) return;
  const pagables = items.filter(i => i.entrega !== "sin-secundaria");
  const fuera = items.length - pagables.length;
  const total = pagables.reduce((s, i) => s + i.priceCRC, 0);
  if (!currentUser) {
    box.innerHTML = `<p class="trey-cart-hint">👑 ¿Tenés <a href="/tarjeta">Tarjeta del Rey</a>? <a href="/login">Iniciá sesión</a> para pagar con tu saldo.</p>`;
    return;
  }
  const t = await cargarTarjeta(true);
  if (!t || t.falta || !document.getElementById("cartTarjeta")) { box.innerHTML = ""; return; }
  if (!(t.saldo > 0)) {
    box.innerHTML = `<p class="trey-cart-hint">👑 Recargá tu <a href="/tarjeta">Tarjeta del Rey</a> y recibí hasta ${formatCRC(6000)} de regalo.</p>`;
    return;
  }
  if (!pagables.length) {
    box.innerHTML = `<p class="trey-cart-hint">👑 Tenés ${formatCRC(t.saldo)} en tu Tarjeta del Rey. Cambiá la secundaria a principal para pagar con saldo.</p>`;
    return;
  }
  const alcanza = t.saldo >= total;
  const sinConsolaPerfil = !["PS5", "PS4", "XBOX"].includes(String(currentUser?.console || "").toUpperCase());
  const elegida = consolaCliente();
  box.innerHTML = `
    <div class="trey-cart">
      <div class="trey-cart-saldo">👑 Tu Tarjeta del Rey: <strong>${formatCRC(t.saldo)}</strong></div>
      ${sinConsolaPerfil ? `<label class="trey-cart-consola">¿En qué consola vas a jugar?
        <select id="treyConsola"><option value="">Elegí…</option>${["PS5", "PS4", "XBOX"].map(c => `<option value="${c}"${c === elegida ? " selected" : ""}>${c === "XBOX" ? "Xbox" : c}</option>`).join("")}</select></label>` : ""}
      ${fuera ? `<p class="trey-cart-nota">Se pagan ${pagables.length} juego(s); la secundaria sin cupo queda en el carrito.</p>` : ""}
      <button type="button" class="cta trey-cart-btn" id="pagarTarjetaBtn">${alcanza ? `Pagar ${formatCRC(total)} con mi saldo` : `Usar mi saldo (${formatCRC(t.saldo)}) y pagar ${formatCRC(total - t.saldo)} por SINPE`}</button>
      <p class="trey-cart-nota">Si no podemos entregarte, te devolvemos el saldo al instante.</p>
    </div>`;
  document.getElementById("pagarTarjetaBtn").addEventListener("click", () => {
    if (sinConsolaPerfil && !consolaCliente()) { showToast("Elegí en qué consola vas a jugar"); document.getElementById("treyConsola")?.focus(); return; }
    pagarConTarjeta(pagables);
  });
  document.getElementById("treyConsola")?.addEventListener("change", (e) => {
    try { localStorage.setItem(CONSOLA_KEY, e.target.value); } catch {}
    renderCart(); // las etiquetas ⚡/🕐 dependen de la consola
  });
}

let pagandoTarjeta = false; // evita el doble toque (creaba dos pedidos)
async function pagarConTarjeta(pagables) {
  if (pagandoTarjeta) return;
  const items = pagables && pagables.length ? pagables : loadCart();
  if (!items.length) return;
  pagandoTarjeta = true;
  const btn0 = document.getElementById("pagarTarjetaBtn");
  if (btn0) btn0.disabled = true;
  try { await pagarConTarjetaSeguro(items); }
  finally {
    pagandoTarjeta = false;
    const b = document.getElementById("pagarTarjetaBtn");
    if (b && b.textContent !== "Pagando…") b.disabled = false;
  }
}
async function pagarConTarjetaSeguro(items) {
  const total = items.reduce((s, i) => s + i.priceCRC, 0);
  const saldo = tarjetaCache?.saldo || 0;
  const usar = Math.min(saldo, total);
  const porPedido = items.filter(i => i.entrega === "pedido").length;
  if (!confirm(`Se van a descontar ${formatCRC(usar)} de tu Tarjeta del Rey${total > usar ? ` y el resto (${formatCRC(total - usar)}) lo pagás por SINPE` : ""}.${porPedido ? `\n\n🕐 ${porPedido} juego(s) son por pedido: te los entregamos en 1 a 3 horas máximo.` : ""}\n\n¿Seguimos?`)) return;
  const btn = document.getElementById("pagarTarjetaBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Pagando…"; }
  try {
    const r = await apiPost("/api/tarjeta", { action: "pagar", items: items.map(({ entrega, ...i }) => i), consola: consolaCliente() });
    // Salen del carrito solo los que se pagaron (una secundaria sin cupo queda).
    const pagados = new Set(items.map(i => `${i.id}|${i.modality}`));
    saveCart(loadCart().filter(i => !pagados.has(`${i.id}|${i.modality}`)));
    tarjetaCache = null;
    refrescarAvisos(true);
    const p = r.pedido;
    const lineas = items.map((i, idx) => `${idx + 1}. ${i.title} (${i.platform}) — ${i.modality === "principal" ? "CUENTA PRINCIPAL" : "CUENTA SECUNDARIA"} — ${formatCRC(i.priceCRC)}${i.entrega ? ` — ${ETIQUETA_ENTREGA[i.entrega]}` : ""}`);
    const msg = [
      `Hola Rey Midas, hice un pedido pagado con mi Tarjeta del Rey 👑`,
      `Pedido: ${p.codigo}${currentUser?.customer_number ? ` · ${fmtClientId(currentUser.customer_number)}` : ""}`,
      "", ...lineas, "",
      `*Total: ${formatCRC(p.total)}*`,
      `✅ Pagado con saldo: ${formatCRC(p.pagado_saldo)}`,
      ...(p.resto ? [`💳 Me falta pagar por SINPE: ${formatCRC(p.resto)}`] : []),
    ].join("\n");
    const entregados = p.entregados || [];
    const listos = new Set(entregados.map(e => `${e.id}|${e.modality}`));
    const faltan = items.filter(i => !listos.has(`${i.id}|${i.modality}`));
    if (entregados.length) {
      const msgFaltan = [
        `Hola Rey Midas, pagué con mi Tarjeta del Rey 👑 el pedido ${p.codigo}${currentUser?.customer_number ? ` (${fmtClientId(currentUser.customer_number)})` : ""}.`,
        `⚡ Ya me llegó: ${entregados.map(e => e.title).join(", ")}.`,
        ...(faltan.length ? ["", "Me falta:", ...faltan.map((i, idx) => `${idx + 1}. ${i.title} (${i.platform}) — ${i.modality === "principal" ? "CUENTA PRINCIPAL" : "CUENTA SECUNDARIA"} — ${formatCRC(i.priceCRC)}${i.entrega ? ` — ${ETIQUETA_ENTREGA[i.entrega]}` : ""}`)] : []),
      ].join("\n");
      app.innerHTML = `
        <section class="container trey-ok">
          <div class="trey-ok-icono">⚡</div>
          <h1>¡Listo! ${entregados.length === 1 ? "Tu juego ya está" : "Tus juegos ya están"} en Mis compras</h1>
          <ul class="trey-ok-lista">${entregados.map(e => `<li>✅ ${escapeHtml(e.title)} · ${e.modality === "secundaria" ? "Secundaria" : "Principal"} ${escapeHtml(e.platform)}</li>`).join("")}</ul>
          <p>Entrá a Mi cuenta para ver el correo, la contraseña y tus códigos de verificación.</p>
          <a class="cta" href="/mi-cuenta">Ver mis compras</a>
          <p>Pagaste <strong>${formatCRC(p.pagado_saldo)}</strong> · Saldo que te queda: <strong>${formatCRC(r.saldo)}</strong></p>
          ${faltan.length ? `<p class="trey-ok-paso">🕐 ${faltan.length === 1 ? "Otro juego es" : `Otros ${faltan.length} juegos son`} por pedido: avisanos y te ${faltan.length === 1 ? "lo" : "los"} entregamos en 1 a 3 horas máximo.</p>
            <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msgFaltan)}" target="_blank" rel="noopener">Avisar por WhatsApp</a>`
            : `<p class="trey-cart-nota">¿Dudas para activarlo? <a href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msgFaltan)}" target="_blank" rel="noopener">Escribinos por WhatsApp</a>.</p>`}
        </section>`;
      window.scrollTo({ top: 0 });
      return;
    }
    app.innerHTML = `
      <section class="container trey-ok">
        <div class="trey-ok-icono">✅</div>
        <h1>¡Pagado con tu Tarjeta del Rey!</h1>
        <p>Pedido <strong>${escapeHtml(p.codigo)}</strong> · Pagaste <strong>${formatCRC(p.pagado_saldo)}</strong> con saldo${p.resto ? ` · Te faltan <strong>${formatCRC(p.resto)}</strong> por SINPE` : ""}.</p>
        <p>Saldo que te queda: <strong>${formatCRC(r.saldo)}</strong></p>
        <p class="trey-ok-paso">Último paso: avisanos por WhatsApp para entregarte tus juegos.</p>
        <p class="trey-cart-nota">${items.some(i => i.entrega === "pedido") ? "⚡ Los de entrega inmediata te llegan en minutos; los 🕐 por pedido, de 1 a 3 horas máximo." : "⚡ Te los entregamos en minutos."}</p>
        <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Avisar por WhatsApp</a>
        <p><a href="/mi-cuenta">Ver mi cuenta</a></p>
      </section>`;
    window.scrollTo({ top: 0 });
  } catch (err) {
    showToast(err.message, "error");
    if (btn) { btn.disabled = false; }
    tarjetaCache = null;
    montarPagoTarjeta(total);
  }
}

const MOTIVO_NO_AUTO = {
  precio: "el precio pagado no coincide con el de la tienda (revisalo).",
  consola: "no hay cupo libre para la consola del perfil del cliente.",
  "sin-cupo": "no hay una cuenta con ese juego exacto y cupo libre.",
  "sin-consola": "el cliente no tiene consola en su perfil.",
  "cupo-ganado": "otra compra se llevó el último cupo en el mismo instante.",
  error: "error al cargar la venta (mirá el registro de la app).",
};

// Admin → 👑 Tarjeta: interruptor de la ⚡ entrega automática.
async function montarInterruptorAuto() {
  const box = document.getElementById("treyAuto");
  if (!box) return;
  let d;
  try { d = await apiPost("/api/tarjeta", { action: "entrega-auto" }); }
  catch (err) { box.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`; return; }
  const pintar = () => {
    box.innerHTML = `
      <div class="trey-auto-fila">
        <div>
          <b>⚡ Entrega automática: ${d.activa ? `<span class="trey-auto-on">ENCENDIDA</span>` : `<span class="trey-auto-off">APAGADA</span>`}</b>
          <p class="field-hint">${d.falta_migracion ? "Para usarla, corré migrations/add_entrega_auto.sql en Supabase." :
            d.activa ? "Lo que se paga TODO con saldo y tiene cupo listo para la consola del cliente se entrega solo: la venta se carga sola (contraseña y 2 códigos) y te llega un aviso 🔔. Lo demás queda pendiente como siempre."
                     : "Todo lo pagado con saldo queda pendiente para que lo entregués vos."}</p>
        </div>
        ${d.falta_migracion ? "" : `<button type="button" class="${d.activa ? "cta-secondary" : "login-submit-btn"}" id="treyAutoBtn">${d.activa ? "Apagar" : "Encender"}</button>`}
      </div>`;
    box.querySelector("#treyAutoBtn")?.addEventListener("click", async () => {
      const activar = !d.activa;
      if (activar && !confirm("¿Encender la entrega automática? Los juegos con cupo listo pagados con saldo se van a entregar solos, sin que los revisés.")) return;
      try { d = await apiPost("/api/tarjeta", { action: "entrega-auto", activa: activar }); showToast(d.activa ? "Entrega automática encendida" : "Entrega automática apagada"); pintar(); }
      catch (err) { showToast(err.message); }
    });
  };
  pintar();
}

// Imagen de la tarjeta de regalo (para mandarla por WhatsApp o imprimirla).
async function armarImagenRegalo(r) {
  const W = 1080, H = 1350;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  const fuente = getComputedStyle(document.body).fontFamily || "sans-serif";
  ctx.fillStyle = "#07070c"; ctx.fillRect(0, 0, W, H);
  const halo = ctx.createRadialGradient(W / 2, 380, 50, W / 2, 380, 700);
  halo.addColorStop(0, "rgba(245,196,81,0.25)"); halo.addColorStop(1, "rgba(245,196,81,0)");
  ctx.fillStyle = halo; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = "center"; ctx.fillStyle = "#f5c451"; ctx.font = `800 46px ${fuente}`;
  ctx.fillText("🎁 TE REGALARON", W / 2, 110);
  // Tarjeta dorada.
  const x = 90, y = 160, w = W - 180, h = 560;
  const oro = ctx.createLinearGradient(x, y, x + w, y + h);
  oro.addColorStop(0, "#ffe7a0"); oro.addColorStop(0.45, "#f5c451"); oro.addColorStop(1, "#b8862b");
  ctx.save(); ctx.shadowColor = "rgba(245,196,81,0.45)"; ctx.shadowBlur = 60;
  ctx.fillStyle = oro; rectRedondo(ctx, x, y, w, h, 40); ctx.fill(); ctx.restore();
  ctx.textAlign = "left"; ctx.fillStyle = "#1a1206";
  ctx.font = `900 50px ${fuente}`; ctx.fillText("👑 TARJETA DEL REY", x + 56, y + 96);
  const logo = await cargarImagenCompartir("/assets/logo-sm.webp").catch(() => null);
  if (logo) { const lh = 110, lw = lh * logo.naturalWidth / logo.naturalHeight; ctx.drawImage(logo, x + w - 56 - lw, y + 30, lw, lh); }
  ctx.fillStyle = "rgba(26,18,6,0.25)"; rectRedondo(ctx, x + 56, y + 150, 120, 90, 14); ctx.fill();
  ctx.fillStyle = "rgba(26,18,6,0.7)"; ctx.font = `700 36px ${fuente}`; ctx.fillText("Saldo", x + 56, y + 320);
  ctx.fillStyle = "#1a1206"; ctx.font = `900 130px ${fuente}`; ctx.fillText(formatCRC(r.monto + (r.bono || 0)), x + 50, y + 440);
  if (r.bono) { ctx.font = `700 34px ${fuente}`; ctx.fillStyle = "rgba(26,18,6,0.75)"; ctx.fillText(`${formatCRC(r.monto)} + ${formatCRC(r.bono)} de premio`, x + 56, y + 500); }
  ctx.textAlign = "right"; ctx.font = `800 30px ${fuente}`; ctx.fillStyle = "rgba(26,18,6,0.8)"; ctx.fillText("reymidascr.com", x + w - 56, y + h - 40);
  // Para / mensaje.
  ctx.textAlign = "center"; let yy = y + h + 90;
  if (r.para) { ctx.fillStyle = "#f0f0f2"; ctx.font = `800 52px ${fuente}`; ctx.fillText(textoAjustado(ctx, `Para: ${r.para}`, W - 120), W / 2, yy); yy += 66; }
  if (r.mensaje) { ctx.fillStyle = "#c8c8d0"; ctx.font = `italic 500 38px ${fuente}`; ctx.fillText(textoAjustado(ctx, `“${r.mensaje}”`, W - 120), W / 2, yy); yy += 60; }
  if (!r.codigo) {
    // Regalo de otro cliente: ya está en el saldo, no hay código que canjear.
    yy = Math.max(yy + 20, H - 300);
    ctx.fillStyle = "rgba(245,196,81,0.12)"; rectRedondo(ctx, 140, yy, W - 280, 140, 24); ctx.fill();
    ctx.fillStyle = "#ffd770"; ctx.font = `900 54px ${fuente}`; ctx.fillText(textoAjustado(ctx, r.de ? `De: ${r.de}` : "¡Es tuya!", W - 320), W / 2, yy + 88);
    ctx.fillStyle = "#8b8b95"; ctx.font = `600 32px ${fuente}`;
    ctx.fillText("Ya está en tu Tarjeta del Rey · reymidascr.com", W / 2, H - 70);
    return new Promise(ok => c.toBlob(b => ok(b), "image/jpeg", 0.9));
  }
  // Código.
  yy = Math.max(yy + 20, H - 300);
  ctx.setLineDash([16, 12]); ctx.strokeStyle = "#f5c451"; ctx.lineWidth = 4;
  rectRedondo(ctx, 140, yy, W - 280, 140, 24); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = "#8b8b95"; ctx.font = `700 30px ${fuente}`; ctx.fillText("CÓDIGO", W / 2, yy + 44);
  ctx.fillStyle = "#ffd770"; ctx.font = `900 64px ui-monospace, Menlo, Consolas, monospace`; ctx.fillText(r.codigo, W / 2, yy + 112);
  ctx.fillStyle = "#8b8b95"; ctx.font = `600 32px ${fuente}`;
  ctx.fillText("Canjealo en reymidascr.com/tarjeta (con tu cuenta)", W / 2, H - 70);
  return new Promise(ok => c.toBlob(b => ok(b), "image/jpeg", 0.9));
}

async function mostrarImagenRegalo(r, cont) {
  cont.innerHTML = `<p class="field-hint">Armando la imagen…</p>`;
  const blob = await armarImagenRegalo(r).catch(() => null);
  if (!blob) { cont.innerHTML = `<p class="form-status error">No se pudo armar la imagen.</p>`; return; }
  const dataUrl = await new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(blob); });
  const file = new File([blob], `tarjeta-del-rey-${r.codigo || "regalo"}.jpg`, { type: "image/jpeg" });
  const texto = r.codigo
    ? `🎁 ¡Te regalaron una Tarjeta del Rey de ${formatCRC(r.monto + (r.bono || 0))}!\nCódigo: ${r.codigo}\nCanjealo en https://reymidascr.com/tarjeta`
    : `🎁 ¡Me regalaron una Tarjeta del Rey de ${formatCRC(r.monto + (r.bono || 0))}${r.de ? ` (de ${r.de})` : ""}! https://reymidascr.com/tarjeta`;
  const puede = navigator.canShare && navigator.canShare({ files: [file] });
  cont.innerHTML = `
    <div class="trey-regalo-img"><img src="${dataUrl}" alt="Tarjeta de regalo ${escapeAttr(r.codigo)}"></div>
    <div class="trey-regalo-btns">
      ${puede ? `<button type="button" class="login-submit-btn" data-rg="share">Compartir imagen</button>` : ""}
      <button type="button" class="cta-secondary" data-rg="dl">Descargar imagen</button>
      ${r.codigo ? `<button type="button" class="cta-secondary" data-rg="copy">Copiar código</button>` : ""}
    </div>`;
  cont.querySelector('[data-rg="dl"]').addEventListener("click", () => {
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
  });
  cont.querySelector('[data-rg="copy"]')?.addEventListener("click", () => navigator.clipboard?.writeText(texto).then(() => showToast("Código y texto copiados")).catch(() => showToast(r.codigo)));
  cont.querySelector('[data-rg="share"]')?.addEventListener("click", async () => {
    try { await navigator.share({ files: [file], text: texto }); } catch (err) { if (err?.name !== "AbortError") showToast("No se pudo compartir", "error"); }
  });
}

// Admin → 👑 Tarjeta
async function loadAdminTarjeta() {
  const box = document.getElementById("adminTarjeta");
  if (!box) return;
  box.innerHTML = "Cargando…";
  let d;
  try { d = await apiPost("/api/tarjeta", { action: "admin" }); }
  catch (err) { box.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`; return; }
  const opciones = d.tabla.map(x => `<option value="${x.monto}">${formatCRC(x.monto)}${x.bono ? ` → recibe ${formatCRC(x.monto + x.bono)}` : ""}</option>`).join("");
  const pend = d.pedidos.filter(p => p.estado === "pendiente");
  const cli = u => u ? `${escapeHtml(u.full_name || "")} (${escapeHtml(fmtClientId(u.customer_number))})` : "—";
  box.innerHTML = `
    <div class="trey-adm-resumen">
      <div><b>${formatCRC(d.circulante)}</b><span>saldo de clientes sin gastar</span></div>
      <div><b>${formatCRC(d.regalos_sin_canjear)}</b><span>en regalos sin canjear</span></div>
      <div><b>${pend.length}</b><span>pedidos por entregar</span></div>
      <div><b>${(d.envios || []).filter(e => e.estado === "pendiente").length}</b><span>regalos esperando pago</span></div>
    </div>

    <div class="trey-auto" id="treyAuto"><span class="field-hint">Cargando la entrega automática…</span></div>

    <h3>⏳ Pedidos pagados con saldo</h3>
    ${pend.length ? pend.map(p => `
      <div class="trey-adm-pedido">
        <div><b>${escapeHtml(p.id.slice(0, 8).toUpperCase())}</b> · ${cli(p.app_users)}${p.app_users?.phone ? ` · ${escapeHtml(p.app_users.phone)}` : ""}<br>
          <small>${new Date(p.created_at).toLocaleString("es-CR")}</small>
          <ul>${(p.items || []).map(i => `<li>${escapeHtml(i.title)} (${escapeHtml(i.platform)}) — ${i.modality === "principal" ? "Principal" : "Secundaria"} — ${formatCRC(i.priceCRC)}${i.auto?.ok ? ` · <b class="trey-auto-ok">⚡ entregado solo (${i.auto.modality === "secundaria" ? "Secundaria" : "Principal"} ${escapeHtml(i.auto.platform)})</b>` : i.entrega ? ` · <b>${i.entrega === "inmediata" ? "⚡ hay cupo" : "🕐 por pedido"}</b>` : ""}${i.auto && !i.auto.ok && !i.auto.deshecha ? `<br><small class="trey-motivo">No se entregó solo: ${MOTIVO_NO_AUTO[i.auto.motivo] || escapeHtml(String(i.auto.motivo || "motivo desconocido"))}</small>` : ""}</li>`).join("")}</ul>
          Total ${formatCRC(p.total)} · <b>pagó ${formatCRC(p.pagado_saldo)} con saldo</b>${p.resto ? ` · falta ${formatCRC(p.resto)} por SINPE` : ""}
          <br><small>Revisá que los precios sean los de la tienda antes de entregar.</small></div>
        <div class="trey-adm-acc">
          <button type="button" class="pc-btn trey-btn-auto" data-pedido-auto="${escapeAttr(p.id)}">⚡ Entregar automático</button>
          ${["PS5", "PS4", "XBOX"].includes(String(p.app_users?.console || "").toUpperCase()) ? `<small class="field-hint">Consola: ${escapeHtml(p.app_users.console)}</small>` : `<select class="trey-adm-consola" data-pedido-consola="${escapeAttr(p.id)}" aria-label="Consola del cliente"><option value="">Consola del cliente…</option><option value="PS5">PS5</option><option value="PS4">PS4</option><option value="XBOX">Xbox</option></select>`}
          <button type="button" class="pc-btn" data-pedido="${escapeAttr(p.id)}" data-estado="entregado">✅ Entregado</button>
          <button type="button" class="pc-btn" data-pedido="${escapeAttr(p.id)}" data-estado="cancelado">↩️ Cancelar y devolver</button>
        </div>
      </div>`).join("") : `<p class="field-hint">No hay pedidos pendientes.</p>`}

    ${(() => {
      const autos = d.pedidos.filter(p => p.estado === "entregado" && (p.items || []).some(i => i.auto?.ok)).slice(0, 20);
      if (!autos.length) return "";
      return `<h3>⚡ Entregas automáticas</h3>` + autos.map(p => `
        <div class="trey-adm-pedido trey-adm-auto">
          <div><b>${escapeHtml(p.id.slice(0, 8).toUpperCase())}</b> · ${cli(p.app_users)} · ${formatCRC(p.pagado_saldo)}<br>
            <small>${new Date(p.created_at).toLocaleString("es-CR")}</small>
            <ul>${p.items.filter(i => i.auto?.ok).map(i => `<li>${escapeHtml(i.title)} — ${i.auto.modality === "secundaria" ? "Secundaria" : "Principal"} ${escapeHtml(i.auto.platform)}${i.auto.juego ? ` · cuenta de ${escapeHtml(i.auto.juego)}` : ""}</li>`).join("")}</ul></div>
          <div class="trey-adm-acc"><button type="button" class="pc-btn" data-pedido="${escapeAttr(p.id)}" data-estado="cancelado" data-deshacer="1">↩️ Deshacer y devolver saldo</button></div>
        </div>`).join("");
    })()}

    <h3>🎁 Regalos entre clientes</h3>
    ${(() => {
      const envs = d.envios || [];
      const pe = envs.filter(e => e.estado === "pendiente");
      const hist = envs.filter(e => e.estado !== "pendiente").slice(0, 10);
      return (pe.length ? pe.map(e => `
        <div class="trey-adm-pedido">
          <div><b>REG-${escapeHtml(e.id.slice(0, 6).toUpperCase())}</b> · ${formatCRC(e.monto)}${e.bono ? ` (recibe ${formatCRC(e.monto + e.bono)})` : ""}<br>
            De ${cli(e.de)}${e.de?.phone ? ` · ${escapeHtml(e.de.phone)}` : ""}<br>Para ${cli(e.para)}
            ${e.mensaje ? `<br><small>“${escapeHtml(e.mensaje)}”</small>` : ""}<br><small>${new Date(e.created_at).toLocaleString("es-CR")} · Confirmá el SINPE de ${formatCRC(e.monto)} antes de acreditar.</small></div>
          <div class="trey-adm-acc">
            <button type="button" class="pc-btn" data-envio="${escapeAttr(e.id)}" data-estado="acreditado">✅ Pago recibido: acreditar</button>
            <button type="button" class="pc-btn" data-envio="${escapeAttr(e.id)}" data-estado="cancelado">Cancelar</button>
          </div>
        </div>`).join("") : `<p class="field-hint">No hay regalos esperando el pago.</p>`)
        + (hist.length ? `<details class="trey-det"><summary>Últimos regalos</summary><ul class="trey-movs">${hist.map(e => `<li><span>REG-${escapeHtml(e.id.slice(0, 6).toUpperCase())} · ${cli(e.de)} → ${cli(e.para)}<small>${e.estado === "acreditado" ? "Acreditado" : "Cancelado"} · ${new Date(e.resuelto_at || e.created_at).toLocaleDateString("es-CR")}</small></span><b>${formatCRC(e.monto + e.bono)}</b></li>`).join("")}</ul></details>` : "");
    })()}

    <div class="trey-adm-forms">
      <form id="treyRecargaForm" class="aviso-form">
        <h3>💳 Recargar a un cliente</h3>
        <p class="field-hint">Después de recibir el SINPE. Se le suma el premio de la tabla y le llega un aviso 🔔.</p>
        <label>Código RM <input name="rm" placeholder="RM0083" required></label>
        <label>Tarjeta <select name="monto">${opciones}</select></label>
        <label>Nota (opcional) <input name="nota" maxlength="200" placeholder="Ej.: SINPE 12345678"></label>
        <button type="submit" class="login-submit-btn">Acreditar</button>
        <p class="form-status" data-st></p>
      </form>
      <form id="treyRegaloForm" class="aviso-form">
        <h3>🎁 Tarjeta de regalo</h3>
        <p class="field-hint">Genera un código para que otra persona lo canjee en su cuenta. Cobralo antes por SINPE.</p>
        <label>Tarjeta <select name="monto">${opciones}</select></label>
        <label>Para (opcional) <input name="para" maxlength="60" placeholder="Ej.: Andrés"></label>
        <label>Mensaje (opcional) <input name="mensaje" maxlength="160" placeholder="¡Feliz cumpleaños!"></label>
        <button type="submit" class="login-submit-btn">Generar código</button>
        <p class="form-status" data-st></p>
        <div id="treyRegaloImg"></div>
      </form>
    </div>

    <h3>🎁 Tarjetas de regalo</h3>
    ${d.regalos.length ? `<div class="rk-admin-wrap"><table class="cod-table"><thead><tr><th>Código</th><th>Saldo</th><th>Para</th><th>Estado</th><th></th></tr></thead><tbody>
      ${d.regalos.map(r => `<tr><td><code>${escapeHtml(r.codigo)}</code><br><small>${new Date(r.created_at).toLocaleDateString("es-CR")}</small></td>
        <td>${formatCRC(r.monto + r.bono)}</td><td>${escapeHtml(r.para || "")}</td>
        <td>${r.estado === "canjeado" ? `Canjeada por ${cli(r.app_users)}` : r.estado === "anulado" ? "Anulada" : "Activa"}</td>
        <td>${r.estado === "activo" ? `<button type="button" class="pc-btn" data-regalo-img="${escapeAttr(r.id)}">Imagen</button> <button type="button" class="pc-btn" data-regalo-anular="${escapeAttr(r.id)}">Anular</button>` : ""}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="field-hint">Todavía no generaste tarjetas de regalo.</p>`}
    <div id="treyRegaloImg2"></div>

    <h3>👥 Saldos de clientes</h3>
    ${d.saldos.length ? `<div class="rk-admin-wrap"><table class="cod-table"><thead><tr><th>Cliente</th><th>Saldo</th><th>Recargado</th><th>Gastado</th></tr></thead><tbody>
      ${d.saldos.map(s => `<tr><td>${cli(s.cliente)}</td><td><b>${formatCRC(s.saldo)}</b></td><td>${formatCRC(s.recargado)}</td><td>${formatCRC(s.gastado)}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="field-hint">Ningún cliente tiene saldo todavía.</p>`}

    <form id="treyAjusteForm" class="aviso-form trey-ajuste">
      <h3>✏️ Ajuste manual</h3>
      <p class="field-hint">Para corregir un error. Negativo resta (ej. -2500).</p>
      <div class="aviso-form-fila">
        <label>Código RM <input name="rm" placeholder="RM0083" required></label>
        <label>Monto <input name="monto" type="number" step="500" required></label>
      </div>
      <label>Motivo <input name="nota" maxlength="200" required></label>
      <button type="submit" class="cta-secondary">Aplicar ajuste</button>
      <p class="form-status" data-st></p>
    </form>`;

  const enviar = (form, accion, armar, confirmar, alOk) => form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const st = form.querySelector("[data-st]");
    const datos = armar(form.elements);
    if (confirmar && !confirm(confirmar(datos))) return;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; st.className = "form-status"; st.textContent = "Un momento…";
    try {
      const r = await apiPost("/api/tarjeta", { action: accion, ...datos });
      st.className = "form-status ok";
      await alOk(r, st);
    } catch (err) { st.className = "form-status error"; st.textContent = err.message; }
    finally { btn.disabled = false; }
  });
  const fila = m => d.tabla.find(x => x.monto === +m) || { monto: +m, bono: 0 };
  enviar(document.getElementById("treyRecargaForm"), "recargar",
    f => ({ rm: f.rm.value.trim(), monto: f.monto.value, nota: f.nota.value }),
    x => `¿Acreditar ${formatCRC(fila(x.monto).monto + fila(x.monto).bono)} (${formatCRC(fila(x.monto).monto)}${fila(x.monto).bono ? ` + ${formatCRC(fila(x.monto).bono)} de premio` : ""}) a ${x.rm}? Confirmá que ya recibiste el SINPE.`,
    async (r, st) => { st.textContent = `✅ ${r.cliente}: +${formatCRC(r.acreditado)}. Saldo: ${formatCRC(r.saldo)}`; setTimeout(loadAdminTarjeta, 1800); });
  enviar(document.getElementById("treyRegaloForm"), "regalo-crear",
    f => ({ monto: f.monto.value, para: f.para.value, mensaje: f.mensaje.value }),
    x => `¿Generar una tarjeta de regalo de ${formatCRC(fila(x.monto).monto + fila(x.monto).bono)}? Cobrala antes por SINPE.`,
    async (r, st) => { st.textContent = `✅ Código: ${r.regalo.codigo}`; await mostrarImagenRegalo(r.regalo, document.getElementById("treyRegaloImg")); });
  enviar(document.getElementById("treyAjusteForm"), "ajustar",
    f => ({ rm: f.rm.value.trim(), monto: f.monto.value, nota: f.nota.value }),
    x => `¿Aplicar ${+x.monto > 0 ? "+" : ""}${formatCRC(+x.monto)} a ${x.rm}?`,
    async (r, st) => { st.textContent = `✅ ${r.cliente}: saldo ${formatCRC(r.saldo)}`; setTimeout(loadAdminTarjeta, 1800); });
  box.querySelectorAll("[data-pedido]").forEach(b => b.addEventListener("click", async () => {
    const cancelar = b.dataset.estado === "cancelado";
    if (!confirm(b.dataset.deshacer ? "¿Deshacer esta entrega automática? Se borran sus ventas (el cupo y los códigos vuelven a quedar libres) y el saldo vuelve a la tarjeta del cliente. Avisale por WhatsApp." : cancelar ? "¿Cancelar este pedido? El saldo vuelve a la tarjeta del cliente." : "¿Marcar este pedido como entregado? (Cargá la venta como siempre.)")) return;
    try {
      const r = await apiPost("/api/tarjeta", { action: "pedido", id: b.dataset.pedido, estado: b.dataset.estado });
      const borradas = r.ventas_borradas ? ` · ${r.ventas_borradas} venta(s) borrada(s) de Compras` : "";
      showToast(cancelar ? `Pedido cancelado y saldo devuelto${borradas}` : "Pedido entregado", "success");
      loadAdminTarjeta();
      if (r.ventas_borradas) refrescarVentasAdmin();
    }
    catch (err) { showToast(err.message); }
  }));
  montarInterruptorAuto();
  box.querySelectorAll("[data-pedido-auto]").forEach(b => b.addEventListener("click", async () => {
    const id = b.dataset.pedidoAuto;
    const sel = box.querySelector(`[data-pedido-consola="${id}"]`);
    if (sel && !sel.value) { showToast("Elegí la consola del cliente"); sel.focus(); return; }
    if (!confirm("¿Entregar este pedido automáticamente? Se busca cupo y se carga la venta sola (contraseña y 2 códigos). Si hay resto por SINPE, confirmá antes que lo recibiste.")) return;
    b.disabled = true; b.textContent = "Entregando…";
    try {
      const r = await apiPost("/api/tarjeta", { action: "pedido-auto", id, consola: sel?.value || undefined });
      const malos = r.items.filter(i => i.auto && !i.auto.ok).map(i => `${i.title}: ${MOTIVO_NO_AUTO[i.auto.motivo] || i.auto.motivo}`);
      showToast(r.entregados ? `⚡ ${r.entregados} entregado(s)${malos.length ? ` · ${malos.length} no` : ""}` : `No se pudo: ${malos.join(" · ") || "sin cambios"}`, r.entregados ? "success" : "error");
      loadAdminTarjeta();
      if (r.entregados) refrescarVentasAdmin();
    } catch (err) { showToast(err.message, "error"); b.disabled = false; b.textContent = "⚡ Entregar automático"; }
  }));
  box.querySelectorAll("[data-envio]").forEach(b => b.addEventListener("click", async () => {
    const ok = b.dataset.estado === "acreditado";
    if (!confirm(ok ? "¿Ya recibiste el SINPE? Se le acredita al cliente que recibe el regalo (con el premio) y les llega el aviso a los dos." : "¿Cancelar este pedido de regalo?")) return;
    try { const r = await apiPost("/api/tarjeta", { action: "envio", id: b.dataset.envio, estado: b.dataset.estado }); showToast(ok ? `Regalo acreditado a ${r.para}: ${formatCRC(r.acreditado)}` : "Regalo cancelado"); loadAdminTarjeta(); }
    catch (err) { showToast(err.message); }
  }));
  box.querySelectorAll("[data-regalo-anular]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("¿Anular esta tarjeta de regalo? El código deja de servir.")) return;
    try { await apiPost("/api/tarjeta", { action: "regalo-anular", id: b.dataset.regaloAnular }); showToast("Tarjeta anulada"); loadAdminTarjeta(); }
    catch (err) { showToast(err.message); }
  }));
  box.querySelectorAll("[data-regalo-img]").forEach(b => b.addEventListener("click", () => {
    const r = d.regalos.find(x => x.id === b.dataset.regaloImg);
    if (r) { const c = document.getElementById("treyRegaloImg2"); mostrarImagenRegalo(r, c); c.scrollIntoView({ behavior: "smooth" }); }
  }));
}

// ============================================================
// Cofre de Oro del Rey Midas — programa de lealtad
// Cada compra registrada suma 1 moneda. Con 7 monedas se canjea un
// juego gratis del listado especial (cofre-games.json). El canje lo
// registra el admin como una compra con is_redemption = true.
// ============================================================
const COFRE_META = 7; // monedas necesarias para un canje
// El Cofre arranca en esta fecha: solo las compras de este día en adelante
// suman monedas. Las compras anteriores (clientes que ya compraron antes de
// lanzar el programa) no cuentan, así todos arrancan de cero.
const COFRE_START_DATE = "2026-07-22";

// Íconos de moneda y cofre como imágenes SVG (los emojis 🪙/🏆/🎁 salen como
// cuadritos vacíos en varios celulares porque su fuente no los soporta).
const COIN_IMG = `<img class="ico-coin" src="/assets/coin.png" alt="moneda" aria-hidden="true">`;
const CHEST_IMG = `<img class="ico-chest" src="/assets/chest.png" alt="cofre" aria-hidden="true">`;

let cofreGames = null; // cache de cofre-games.json
async function ensureCofreGames() {
  if (cofreGames) return cofreGames;
  try {
    const data = await fetch("/cofre-games.json").then(r => r.json());
    cofreGames = Array.isArray(data?.games) ? data.games : [];
  } catch { cofreGames = []; }
  return cofreGames;
}

// Monedas a partir del historial de compras, tipo "tarjeta de sellos":
// solo cuentan las compras desde COFRE_START_DATE en adelante; recorremos
// esas compras en orden cronológico; cada compra normal suma 1 moneda y cada
// canje REINICIA el cofre a 0 (se arranca de cero). Así, las compras que el
// cliente hace DESPUÉS de canjear siempre vuelven a sumar, sin que los canjes
// viejos generen una "deuda" que se coma las nuevas.
// Los ajustes manuales del admin (tabla cofre_ajustes: +N / −N monedas) entran
// en el mismo recorrido según cuándo se hicieron, y valen sin importar la fecha
// de inicio. El cofre nunca baja de 0.
function cofreCoins(purchases, ajustes = []) {
  const when = x => new Date(x.created_at || x.purchase_date || 0).getTime();
  const list = [
    // Compras anteriores al lanzamiento del programa no suman monedas.
    ...(purchases || []).filter(p => String(p.purchase_date || "") >= COFRE_START_DATE),
    ...(ajustes || []).map(a => ({ ...a, _ajuste: true })),
  ]
    // created_at refleja el orden real de registro; purchase_date es respaldo.
    .sort((a, b) => when(a) - when(b));
  let disponibles = 0, canjes = 0, compras = 0, ajuste = 0;
  for (const p of list) {
    if (p._ajuste) {
      const d = Number(p.delta) || 0;
      ajuste += d;
      disponibles = Math.max(0, disponibles + d);
    } else if (p.is_redemption) {
      canjes++;
      // El canje descuenta 7 (las que sobran siguen); nunca baja de 0.
      disponibles = Math.max(0, disponibles - COFRE_META);
    } else {
      compras++;
      disponibles++;
    }
  }
  return { compras, canjes, disponibles, ajuste };
}

// Panel admin: el cofre del cliente con el porqué de sus monedas, para
// responder "¿por qué no me sumó?" sin entrar a su cuenta.
function adminCofreSummaryHTML(purchases, ajustes) {
  const all = purchases || [];
  const adj = ajustes || [];
  const coins = cofreCoins(all, adj);
  const antes = all.filter(p => String(p.purchase_date || "") < COFRE_START_DATE && !p.is_redemption).length;
  const ordenadas = [...all]
    .filter(p => String(p.purchase_date || "") >= COFRE_START_DATE)
    .sort((a, b) => new Date(a.created_at || a.purchase_date || 0) - new Date(b.created_at || b.purchase_date || 0));
  const ultimoCanje = [...ordenadas].reverse().find(p => p.is_redemption);
  const despuesCanje = ultimoCanje ? ordenadas.slice(ordenadas.indexOf(ultimoCanje) + 1).filter(p => !p.is_redemption).length : null;
  const inicio = new Date(COFRE_START_DATE + "T00:00:00").toLocaleDateString("es-CR", { day: "numeric", month: "short", year: "numeric" });
  const fecha = iso => new Date(iso).toLocaleDateString("es-CR", { day: "numeric", month: "short", year: "numeric" });
  const adjRows = adj.slice().reverse().map(a => `
    <li class="admin-cofre-adj">
      <strong class="${a.delta > 0 ? "is-plus" : "is-minus"}">${a.delta > 0 ? "+" : "−"}${Math.abs(a.delta)}</strong>
      <span>${escapeHtml(a.note || "Ajuste manual")}</span>
      <time>${escapeHtml(fecha(a.created_at))}</time>
      <button type="button" class="admin-cofre-undo" data-cofre-del="${escapeAttr(a.id)}" title="Deshacer este ajuste">×</button>
    </li>`).join("");
  return `
    <div class="admin-cofre">
      <div class="admin-cofre-head">${CHEST_IMG}<strong>Cofre de Oro: ${Math.min(coins.disponibles, COFRE_META)}/${COFRE_META} monedas</strong>${coins.disponibles >= COFRE_META ? `<span class="inv-chip is-free">¡Puede canjear!</span>` : ""}</div>
      <ul class="admin-cofre-why">
        <li>${coins.compras} ${coins.compras === 1 ? "compra" : "compras"} desde el ${escapeHtml(inicio)} (cuando arrancó el Cofre): cada una suma 1 moneda.</li>
        ${antes ? `<li>${antes} ${antes === 1 ? "compra es anterior" : "compras son anteriores"} al ${escapeHtml(inicio)}: no ${antes === 1 ? "suma" : "suman"} monedas.</li>` : ""}
        ${ultimoCanje ? `<li>${coins.canjes} ${coins.canjes === 1 ? "canje" : "canjes"}; el último (${escapeHtml(String(ultimoCanje.purchase_date))}) vació el cofre. Desde entonces: ${despuesCanje} ${despuesCanje === 1 ? "compra" : "compras"}.</li>` : ""}
        ${adj.length ? `<li>Ajustes a mano: ${coins.ajuste > 0 ? "+" : coins.ajuste < 0 ? "−" : ""}${Math.abs(coins.ajuste)} ${Math.abs(coins.ajuste) === 1 ? "moneda" : "monedas"}.</li>` : ""}
      </ul>
      ${ajustes === null
        ? `<p class="admin-cofre-warn">Para sumar o quitar monedas a mano falta crear la tabla de ajustes: en Supabase → SQL Editor → New query, pegá el contenido de <code>migrations/add_cofre_ajustes.sql</code> y dale Run.</p>`
        : `<form class="admin-cofre-form">
            <label class="af-field"><span>Monedas</span><input name="delta" type="number" min="1" max="50" step="1" value="1" required></label>
            <label class="af-field admin-cofre-note"><span>Motivo (opcional)</span><input name="note" type="text" maxlength="200" placeholder="Ej: venta del 18/11 por WhatsApp"></label>
            <div class="admin-cofre-btns">
              <button type="submit" name="op" value="add">＋ Sumar</button>
              <button type="submit" name="op" value="sub" class="is-sub">− Quitar</button>
            </div>
            <p class="form-status admin-cofre-status"></p>
          </form>
          ${adjRows ? `<ul class="admin-cofre-adjs">${adjRows}</ul>` : ""}`}
    </div>`;
}

function setupAdminCofreAdjust(box, client, reload) {
  const form = box.querySelector(".admin-cofre-form");
  if (form) {
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const n = parseInt(form.elements.delta.value, 10);
      const status = form.querySelector(".admin-cofre-status");
      if (!Number.isInteger(n) || n < 1 || n > 50) {
        status.textContent = "Poné una cantidad entre 1 y 50.";
        status.className = "form-status admin-cofre-status error";
        return;
      }
      const sub = e.submitter?.value === "sub";
      const delta = sub ? -n : n;
      status.textContent = "Guardando...";
      status.className = "form-status admin-cofre-status";
      try {
        await apiPost("/api/purchases", { action: "cofre-adjust", client_id: client.id, delta, note: form.elements.note.value || null });
        showToast(`${delta > 0 ? "+" : "−"}${n} ${n === 1 ? "moneda" : "monedas"} al Cofre ✓`);
        reload();
      } catch (err) {
        status.textContent = `Error: ${err.message}`;
        status.className = "form-status admin-cofre-status error";
      }
    });
  }
  box.querySelectorAll("[data-cofre-del]").forEach(btn => btn.addEventListener("click", async () => {
    if (!confirm("¿Deshacer este ajuste de monedas?")) return;
    try {
      await apiPost("/api/purchases", { action: "cofre-adjust-delete", id: btn.dataset.cofreDel });
      showToast("Ajuste deshecho");
      reload();
    } catch (err) {
      showToast(err.message);
    }
  }));
}

function cofreCanjeWaURL(gameTitle) {
  const msg = gameTitle
    ? `Hola Rey Midas, ¡junté mis ${COFRE_META} monedas del Cofre de Oro! 🪙 Quiero canjear mi juego gratis: ${gameTitle}`
    : `Hola Rey Midas, ¡junté mis ${COFRE_META} monedas del Cofre de Oro! 🪙 Quiero canjear mi juego gratis del listado especial.`;
  return `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msg)}`;
}

// Widget del cofre con las 7 monedas. Se usa en /cofre y en Mi cuenta.
function cofreChestHTML(coins) {
  const filled = Math.min(coins.disponibles, COFRE_META);
  const slots = Array.from({ length: COFRE_META }, (_, i) =>
    `<span class="cofre-coin${i < filled ? " filled" : ""}">${i < filled ? COIN_IMG : ""}</span>`
  ).join("");
  const listo = coins.disponibles >= COFRE_META;
  return `
    <div class="cofre-chest${listo ? " cofre-chest--full" : ""}">
      <div class="cofre-chest-head">
        <span class="cofre-chest-title">${CHEST_IMG} Tu Cofre de Oro</span>
        <span class="cofre-chest-count">${filled}/${COFRE_META} monedas</span>
      </div>
      <div class="cofre-coins">${slots}</div>
      ${listo
        ? `<a class="cta cofre-canje-cta" href="${cofreCanjeWaURL()}" target="_blank" rel="noopener">¡Cofre lleno! Canjear mi juego gratis</a>`
        : `<p class="cofre-chest-note">Te ${COFRE_META - filled === 1 ? "falta 1 moneda" : `faltan ${COFRE_META - filled} monedas`} para tu juego gratis. <a href="/cofre">Ver el listado especial</a></p>`}
      ${coins.canjes > 0 ? `<p class="cofre-chest-history">Canjes realizados: ${coins.canjes} 🎉</p>` : ""}
    </div>
  `;
}

async function renderCofre() {
  setPageMeta(
    "Cofre de Oro del Rey Midas | Juego gratis con tus compras",
    `Cada compra suma 1 moneda de oro. Al juntar ${COFRE_META} monedas canjeás un juego gratis del listado especial. Programa de lealtad de Rey Midas Digitales.`
  );
  app.innerHTML = `
    <section class="container cofre-page">
      <div class="cofre-hero">
        <div class="cofre-hero-icon"><img src="/assets/chest.png" alt="Cofre de Oro" width="96" height="96"></div>
        <h1>El Cofre de Oro del Rey Midas</h1>
        <p class="cofre-hero-sub">Cada compra suma <strong>1 moneda de oro</strong> a tu cofre.<br>Al juntar <strong>${COFRE_META} monedas</strong>, canjeás un <strong>juego gratis</strong> del listado especial.</p>
      </div>
      <div id="cofreProgress"></div>
      <div class="cofre-steps">
        <div class="cofre-step"><span class="cofre-step-num">1</span><h3>Comprá como siempre</h3><p>Cada compra que hacés (juego, bundle o suscripción) suma 1 moneda de oro a tu cofre automáticamente.</p></div>
        <div class="cofre-step"><span class="cofre-step-num">2</span><h3>Juntá ${COFRE_META} monedas</h3><p>Seguí tu progreso en <a href="/mi-cuenta">Mi cuenta</a>. Las monedas no se vencen: van quedando en tu cofre.</p></div>
        <div class="cofre-step"><span class="cofre-step-num">3</span><h3>Canjeá tu juego gratis</h3><p>Con el cofre lleno, elegí un juego del listado especial y escribinos por WhatsApp. Te lo entregamos como cualquier compra.</p></div>
      </div>
      <h2 class="cofre-list-title">Listado especial de canje</h2>
      <div id="cofreList" class="cofre-list">Cargando listado...</div>
      <p class="cofre-fine-print">Las monedas se acreditan con cada compra registrada en tu cuenta. El canje entrega el juego en la modalidad secundaria disponible. El listado especial puede cambiar sin previo aviso; las monedas acumuladas no se pierden.</p>
    </section>
  `;

  // Progreso del cofre: solo para clientes con sesión.
  const progressBox = document.getElementById("cofreProgress");
  if (currentUser) {
    try {
      const { purchases, ajustes } = await apiPost("/api/purchases", { action: "mine" });
      progressBox.innerHTML = cofreChestHTML(cofreCoins(purchases, ajustes));
    } catch { progressBox.innerHTML = ""; }
  } else {
    progressBox.innerHTML = `
      <div class="cofre-chest cofre-chest--guest">
        <p>¿Ya compraste con nosotros? <a href="/login">Iniciá sesión</a> para ver cuántas monedas llevás. Si todavía no tenés cuenta, la creamos con tu primera compra.</p>
      </div>
    `;
  }

  const games = await ensureCofreGames();
  const listBox = document.getElementById("cofreList");
  if (!listBox) return;
  if (!games.length) {
    listBox.innerHTML = `<p class="empty-state-small">Estamos actualizando el listado especial. Consultanos por WhatsApp cuáles juegos podés canjear.</p>`;
    return;
  }
  listBox.innerHTML = games.map(g => `
    <article class="cofre-game">
      <div class="cofre-game-img">${g.imageUrl ? `<img src="${escapeAttr(g.imageUrl)}" alt="${escapeAttr(g.title)}" loading="lazy">` : placeholderHTML()}</div>
      <div class="cofre-game-info">
        <span class="cart-platform">${escapeHtml(g.platform || "")}</span>
        <h3>${escapeHtml(g.title)}</h3>
        <div class="cofre-game-price"><span class="cofre-free">GRATIS</span> con ${COFRE_META} ${COIN_IMG}</div>
        <a class="cta-secondary small" href="${cofreCanjeWaURL(g.title)}" target="_blank" rel="noopener">Canjear este juego</a>
      </div>
    </article>
  `).join("");
}


// ============================================================
// 3X1 Combo — el cliente arma 3 juegos (cuenta principal) por un precio fijo
// (₡5.000 / ₡7.500 / ₡10.000) y envía el pedido por WhatsApp. El precio del
// combo funciona como presupuesto: los 3 juegos, a su precio normal de cuenta
// principal, tienen que sumar como máximo el precio del combo. Así nunca se
// vende por debajo del margen. Los tramos se editan en combos.json.
// ============================================================
const COMBO_SLOTS = 3;
const COMBO_KEY = "rmd_combo_v2";
const COMBO_DEFAULT_TRAMOS = [
  { precio: 5000, incluir: [], excluir: [] },
  { precio: 7500, incluir: [], excluir: [] },
  { precio: 10000, incluir: [], excluir: [] },
];
// El filtro general (isAddOnProduct) deja pasar expansiones y DLC con nombre
// propio ("Horizon Forbidden West: The Burning Shores"); en un combo eso no
// sirve porque requieren el juego base. Acá se filtra más estricto.
const COMBO_DLC_WORDS = /\b(?:atuendos?|aspectos?|skins?|avatar(?:es)?|temas?|themes?|soundtrack|banda sonora|upgrade|actualizaci[oó]n|expansi[oó]n|expansion|paquetes?|packs?|trajes?|costumes?|disfraz|kits?|missions?|misi[oó]n|episod(?:e|io)s?|cap[ií]tulos?|chapters?|demo|add-?ons?|complementos?|season|temporada|dlc|bonus|mascota|pet|outfits?|emotes?|stickers?|pegatinas?|gestos?|vestidos?|maps?|mapas?|arma de lujo|llave espada|desbloquead[oa]s?|unlock|tickets?|colgantes?|peinados?|adornos?|ropa|set de|mejoras?|zombies? map|pases?|pass|contenido|genişletme)\b|\((?:pc|windows)\)|\bfor windows\b/i;
// Por encima de este precio, "Juego: Subtítulo" casi siempre es un juego
// completo (Spider-Man: Miles Morales, Call of Duty: Black Ops III).
const COMBO_DLC_MAX_CRC = 4000;
// Sufijos que indican el juego base en otra edición, no un DLC.
const COMBO_EDITION = /^(?:edici[oó]n|edition|premium|remaster|definitive|complete|completa|goty|game of the year|deluxe|ultimate|gold|standard|est[aá]ndar|director'?s cut)\b/i;
// Juegos gratuitos que PSN igual lista con precio (paquetes de inicio, etc.).
const COMBO_F2P = /^(?:roblox|fall guys|rocket league|apex legends|genshin impact|overwatch|destiny 2|efootball|call of duty:?\s*warzone|fortnite|warframe|marvel rivals|the finals|honkai|zenless|brawlhalla|smite|paladins|war thunder|world of (?:tanks|warships)|multiversus|splitgate|pubg|naraka|palia|dauntless|neverwinter|star wars:? hunters|xdefiant|delta force|once human|wuthering waves|infinity nikki)\b/i;
let comboTramos = null;
async function ensureComboTramos() {
  if (comboTramos) return comboTramos;
  try {
    const data = await fetch("/combos.json").then(r => r.json());
    const t = (data?.tramos || []).filter(x => Number(x.precio) > 0);
    comboTramos = t.length ? t : COMBO_DEFAULT_TRAMOS;
  } catch { comboTramos = COMBO_DEFAULT_TRAMOS; }
  return comboTramos;
}
function loadComboState() {
  try { return JSON.parse(localStorage.getItem(COMBO_KEY) || "{}"); } catch { return {}; }
}
function saveComboState(state) {
  try { localStorage.setItem(COMBO_KEY, JSON.stringify(state)); } catch {}
}
// Inventario: juegos con primarias LIBRES en cuentas ya compradas (servidor,
// action "inventario-combo"). El combo los muestra primero con "⚡ Entrega
// inmediata": venderlos no requiere comprar otra licencia.
let comboInventory = null; // Map: "clave del título|Xbox" o "…|PlayStation" → { ps4, ps5, xbox, sec… }
let comboBundles = {}; // BPS005 → principales libres { ps4, ps5 }; BXB001 → { xbox } (cuentas con "Web: BPS005"/"Web: BXB001")
let comboBundlesEnlazados = new Set(); // bundles con cuenta enlazada ("Web: BPS005"), con o sin cupo
let comboInventoryPromise = null;
// Bundle lleno (08/12/2026): su cuenta enlazada ya no tiene principales
// libres. No se muestra en la lista ni en su página. Un bundle sin cuenta
// enlazada no se puede saber: sigue visible.
function bundleLleno(b) {
  const id = String(b?.id || "").toUpperCase();
  return comboBundlesEnlazados.has(id) && !comboBundles[id];
}
// Bundles PS/Xbox (10/12/2026): se publican SOLO con la principal. Cuando a
// su cuenta enlazada ya no le quedan principales pero sí la secundaria
// (`sec` en el inventario del servidor), se publican como secundaria.
const BUNDLE_SEC_PCT = 0.55; // secundaria sin precio cargado: 55 % de la principal (lo que venían costando)
function bundleSoloSecundaria(b) {
  const inv = comboBundles[String(b?.id || "").toUpperCase()];
  return !!inv && inv.sec > 0 && !Object.entries(inv).some(([k, n]) => k !== "sec" && n > 0);
}
function bundleSecCRC(b) {
  const s = Number(b?.priceCRC_secundaria);
  if (s > 0) return s;
  const p = Number(b?.priceCRC_principal ?? b?.priceCRC);
  return p > 0 ? Math.max(1000, Math.round(p * BUNDLE_SEC_PCT / 100) * 100) : null;
}
// Lo que se muestra de un bundle PS/Xbox: un solo precio (principal o secundaria).
function bundlePrecioPublico(b, type) {
  if (bundleSoloSecundaria(b)) return { modo: "secundaria", precio: bundleSecCRC(b), label: type === "xbox" ? "Segundo plano" : "Secundaria" };
  return { modo: "principal", precio: b.priceCRC_principal ?? b.priceCRC, label: "Principal" };
}
// Espera el inventario como mucho `ms` (si tarda, la página sale igual).
function inventarioListo(ms = 3000) {
  return Promise.race([ensureComboInventory().catch(() => null), new Promise(ok => setTimeout(ok, ms))]);
}
function ensureComboInventory() {
  if (!comboInventoryPromise) {
    // Un reintento si falla (p. ej. la API reiniciándose tras publicar): si no,
    // la página quedaba vacía hasta recargar.
    const pedir = () => fetch("/api/purchases", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "inventario-combo" }),
      signal: AbortSignal.timeout(15000),
    }).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); });
    comboInventoryPromise = pedir()
      .catch(() => new Promise(ok => setTimeout(ok, 2500)).then(pedir))
      .catch(() => { setTimeout(() => { comboInventoryPromise = null; }, 30000); return { juegos: [] }; })
      .then(d => {
      const m = new Map();
      // Clave "título|Xbox" o "título|PlayStation": el mismo juego en una cuenta
      // de cada plataforma no se mezcla (sus cupos no se suman).
      for (const j of d.juegos || []) {
        const k0 = invTitleKey(j.juego);
        if (!k0) continue;
        const k = `${k0}|${j.plataforma === "Xbox" ? "Xbox" : "PlayStation"}`;
        const prev = m.get(k) || { juego: j.juego, plataforma: j.plataforma || "PlayStation", ps4: 0, ps5: 0, xbox: 0, sec: 0, sec_ps4: 0, sec_ps5: 0 };
        m.set(k, { ...prev, ps4: prev.ps4 + (j.ps4 || 0), ps5: prev.ps5 + (j.ps5 || 0), xbox: prev.xbox + (j.xbox || 0), sec: prev.sec + (j.sec || 0),
          sec_ps4: prev.sec_ps4 + (j.sec_ps4 || 0), sec_ps5: prev.sec_ps5 + (j.sec_ps5 || 0) });
      }
      comboInventory = m;
      comboBundles = d.bundles || {};
      comboBundlesEnlazados = new Set(d.enlazados || []);
      return m;
    });
  }
  return comboInventoryPromise;
}
// Cupos de un juego (clave de título) en el inventario de su plataforma.
// Estricto: el título buscado puede tener palabras de más, nunca de menos.
function comboInvDe(key, xbox) {
  if (!key || !comboInventory) return null;
  const f = xbox ? "Xbox" : "PlayStation";
  let inv = comboInventory.get(`${key}|${f}`);
  if (!inv) for (const [mk, v] of comboInventory) {
    const i = mk.lastIndexOf("|");
    if (mk.slice(i + 1) === f && key.startsWith(mk.slice(0, i) + " ")) { inv = v; break; }
  }
  return inv || null;
}
// ¿Hay una primaria libre de este juego para su consola?
function comboInStock(g) {
  if (!comboInventory?.size) return false;
  // Estricto: el título del catálogo puede tener palabras DE MÁS que el del
  // inventario ("The Witcher 3: Wild Hunt — Remastered" ↔ "The Witcher 3: Wild
  // Hunt"), nunca de menos: "Black Ops" no es "Black Ops II".
  const key = invTitleKey(g.title);
  if (!key) return false;
  const pl = String(g.platform || "");
  const inv = comboInvDe(key, /xbox/i.test(pl));
  if (!inv) return false;
  if (/xbox/i.test(pl)) return inv.xbox > 0;
  return (pl.includes("PS5") && inv.ps5 > 0) || (pl.includes("PS4") && inv.ps4 > 0);
}

function comboPrice(g) {
  return g._manualPrices ? Number(g.priceCRC_principal) : principalCRC(g.priceUSD, g.platform);
}
function comboTitleKey(t) {
  return String(t || "").toLowerCase().replace(/[™®©]/g, "").replace(/\s+[—–-]\s+edici[oó]n.*$/, "").replace(/\s+/g, " ").trim();
}
// Mapa título base → precio más alto, para reconocer DLC de otro juego del catálogo.
function comboBaseTitles(games) {
  const m = new Map();
  for (const g of games) {
    const k = comboTitleKey(g.title), p = comboPrice(g);
    if (k.length >= 4 && p > (m.get(k) || 0)) m.set(k, p);
  }
  return m;
}
// ¿Es un DLC? Por palabras típicas, o porque el título empieza con el nombre
// de otro juego del catálogo + ":" o "-" y es barato frente a ese juego
// ("Horizon Forbidden West: The Burning Shores", "TEKKEN 8 - Bob"). Lo que se
// escape o sobre se corrige con incluir/excluir en combos.json.
function comboIsDLC(g, baseTitles) {
  const t = String(g.title);
  if (COMBO_DLC_WORDS.test(t)) return true;
  const key = comboTitleKey(t);
  const p = comboPrice(g);
  const words = key.split(" ");
  for (let i = 1; i < words.length; i++) {
    const base = words.slice(0, i).join(" ").replace(/[\s:–—-]+$/, "");
    const basePrice = baseTitles.get(base);
    if (!basePrice || base === key) continue;
    const sep = key.slice(base.length);
    if (!/^\s*[:–—-]/.test(sep)) continue; // "Ghostrunner 2", "RE4 (2005)": secuelas/versiones, no DLC
    const resto = sep.replace(/^[\s:–—-]+/, "");
    if (COMBO_EDITION.test(resto)) continue;
    if (p < COMBO_DLC_MAX_CRC && p < basePrice * 0.6) return true;
  }
  return false;
}
function comboEligible(g, t, baseTitles) {
  if (!g || !g.title || g.isBundle || g.type === "bundle" || g.comingSoon) return false;
  if (!/PS|Xbox/i.test(g.platform || "")) return false;
  if ((t.excluir || []).includes(g.id)) return false;
  if (!hasSellablePrice(g)) return false;
  const p = comboPrice(g);
  // Tiene que caber junto con otros 2 juegos del precio más bajo posible.
  if (!(p > 0 && p <= t.precio - (COMBO_SLOTS - 1) * CONFIG.pricing.minCRC)) return false;
  if ((t.incluir || []).includes(g.id)) return true;
  return !COMBO_F2P.test(g.title) && !comboIsDLC(g, baseTitles);
}
// Consolas de un juego: "PS5/PS4" (cross-gen) sirve para las dos; Xbox aparte.
function comboConsolas(platform) {
  const pl = String(platform || "");
  if (/xbox/i.test(pl)) return ["Xbox"];
  return ["PS5", "PS4"].filter(c => pl.includes(c));
}
// Consolas en común de los juegos elegidos: los 3 tienen que ser de la misma
// consola (no se mezclan PS4, PS5 y Xbox). null = todavía no hay juegos.
function comboConsolaDe(picks) {
  if (!picks.length) return null;
  return picks.reduce((acc, p) => acc.filter(c => comboConsolas(p.platform).includes(c)), ["PS5", "PS4", "Xbox"]);
}
function comboConsolaTexto(consola) {
  return consola && consola.length ? consola.join(" o ") : "";
}
function comboWaURL(t, picks) {
  const lines = picks.map((p, i) => `${i + 1}. ${p.title} (${p.platform}) — CUENTA PRINCIPAL`);
  const msg = [
    `Hola Rey Midas, quiero armar mi *3X1 Combo: 3 juegos por ${formatCRC(t.precio)}*`,
    `Consola: *${comboConsolaTexto(comboConsolaDe(picks))}*`,
    "",
    ...lines,
    "",
    `*Total: ${formatCRC(t.precio)}*`,
    "",
    "¿Me confirman disponibilidad y datos de pago? Gracias.",
  ].join("\n");
  return `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msg)}`;
}

// Refresca la lista del combo ya montado (sin rehacer la página) cuando llega
// más catálogo. Ver renderCombo().
let comboRefresh = null;

async function renderCombo(precio) {
  const tramos = await ensureComboTramos();
  const t = tramos.find(x => x.precio === precio);
  if (!t) return renderComboIndex(tramos);
  // render() vuelve a correr cuando termina load() y cuando llega el catálogo
  // completo. Si este combo ya está en pantalla, solo se actualiza la lista:
  // rehacer la página borraba la búsqueda, el filtro y el "ver más".
  if (comboRefresh && document.querySelector(`.combo-page[data-precio="${t.precio}"]`)) return comboRefresh();
  comboRefresh = null;

  setPageMeta(
    `3X1 Combo: 3 juegos por ${formatCRC(t.precio)} | Rey Midas Digitales`,
    `Armá tu combo de 3 juegos de PS5, PS4 o Xbox por ${formatCRC(t.precio)} y envialo por WhatsApp. Rey Midas Digitales, Costa Rica.`
  );
  const tabs = tramos.map(x => `
    <a class="combo-tab${x.precio === t.precio ? " active" : ""}" href="/combo/${x.precio}">
      <span class="combo-tab-n">3 juegos</span>
      <span class="combo-tab-p">${formatCRC(x.precio)}</span>
    </a>`).join("");
  app.innerHTML = `
    <section class="container combo-page" data-precio="${t.precio}">
      <div class="combo-hero">
        <h1>3X1 Combo</h1>
        <p>Elegí tu combo, escogé <strong>3 juegos en cuenta principal</strong> y envianos el pedido por WhatsApp.</p>
      </div>
      <div class="combo-tabs">${tabs}</div>
      <div class="combo-layout">
        <div class="combo-main">
          <p class="combo-count" id="comboCount"></p>
          <div id="comboGrid" class="combo-grid"><div class="status">Cargando juegos...</div></div>
          <div id="comboMore" class="pagination"></div>
        </div>
        <aside class="combo-side">
          <div class="combo-box">
            <h2>Tu combo</h2>
            <p class="combo-consola" id="comboConsola"></p>
            <div class="combo-slots" id="comboSlots"></div>
            <div class="combo-send" id="comboSend"></div>
          </div>
          <div class="combo-box">
            <input type="search" id="comboSearch" class="combo-search" placeholder="Buscar juego..." aria-label="Buscar juego" autocomplete="off">
            <h2>Ordenar</h2>
            <select id="comboSort" class="combo-search" aria-label="Ordenar">
              <option value="rel">Los más vendidos</option>
              <option value="asc">Precio: menor a mayor</option>
              <option value="desc">Precio: mayor a menor</option>
              <option value="az">Nombre A-Z</option>
            </select>
            <h2>Plataforma</h2>
            <div class="combo-radios" id="comboChips">
              ${["Todos", "PS5", "PS4", "Xbox"].map((p, i) => `<button type="button" class="combo-radio${i === 0 ? " active" : ""}" data-plat="${p}"><span>${p}</span><i></i></button>`).join("")}
            </div>
          </div>
        </aside>
      </div>
      <p class="cofre-fine-print">Los juegos del combo se entregan en <strong>cuenta principal</strong>, por pedido: <strong>de 1 a 3 horas máximo</strong>. Solo podés elegir juegos que entren en el combo junto con los que ya escogiste. Te confirmamos disponibilidad y los datos de pago (SINPE Móvil o transferencia) por WhatsApp.</p>
    </section>
  `;

  const state = loadComboState();
  let picks = Array.isArray(state[t.precio]) ? state[t.precio].slice(0, COMBO_SLOTS) : [];
  let query = "", plat = "Todos", sort = "rel", shown = 24;
  let eligible = [];
  const slotsBox = document.getElementById("comboSlots");
  const consolaBox = document.getElementById("comboConsola");
  const sendBox = document.getElementById("comboSend");
  const gridBox = document.getElementById("comboGrid");
  const moreBox = document.getElementById("comboMore");

  const persist = () => { state[t.precio] = picks; saveComboState(state); };
  const paintSlots = () => {
    slotsBox.innerHTML = Array.from({ length: COMBO_SLOTS }, (_, i) => {
      const p = picks[i];
      if (!p) return `<div class="combo-slot empty"><span class="combo-slot-n">${i + 1}</span><span>Elegí un juego</span></div>`;
      return `<div class="combo-slot filled">
        <div class="combo-slot-img">${p.imageUrl ? `<img src="${escapeAttr(p.imageUrl)}" alt="">` : placeholderHTML()}</div>
        <div class="combo-slot-info"><span class="cart-platform">${escapeHtml(p.platform)}</span><strong>${escapeHtml(p.title)}</strong></div>
        <button type="button" class="combo-slot-x" data-slot="${i}" aria-label="Quitar ${escapeAttr(p.title)}">&times;</button>
      </div>`;
    }).join("");
    const full = picks.length === COMBO_SLOTS;
    const consola = comboConsolaTexto(comboConsolaDe(picks));
    consolaBox.innerHTML = consola
      ? `Tu combo es de <strong>${escapeHtml(consola)}</strong>. Los 3 juegos tienen que ser de la misma consola.`
      : "Los 3 juegos tienen que ser de la misma consola (PS5, PS4 o Xbox).";
    const usado = picks.reduce((sum, p) => sum + p.price, 0);
    const faltan = COMBO_SLOTS - picks.length;
    sendBox.innerHTML = full
      ? `<a class="cta combo-send-btn" href="${comboWaURL(t, picks)}" target="_blank" rel="noopener">Enviar mi combo por WhatsApp · ${formatCRC(t.precio)}</a>`
      : `<p class="combo-send-hint">Llevás <strong>${picks.length}/${COMBO_SLOTS}</strong> juegos. ${picks.length
          ? `Te quedan <strong>${formatCRC(t.precio - usado)}</strong> para ${faltan} ${faltan === 1 ? "juego" : "juegos"}: solo se muestran los que entran.`
          : `Cada juego muestra lo que ocupa de tu combo de ${formatCRC(t.precio)}. Elegí 3 para enviarlo.`}</p>`;
  };
  const paintGrid = () => {
    const q = query.trim().toLowerCase();
    const taken = new Set(picks.map(p => p.id));
    const full = picks.length >= COMBO_SLOTS;
    // Presupuesto: lo que queda del combo, guardando el mínimo para los espacios libres.
    const restante = t.precio - picks.reduce((sum, p) => sum + p.price, 0);
    const libres = COMBO_SLOTS - picks.length - 1;
    const consola = comboConsolaDe(picks);
    const cabe = g => comboPrice(g) + libres * CONFIG.pricing.minCRC <= restante &&
      (!consola || comboConsolas(g.platform).some(c => consola.includes(c)));
    const list = eligible.filter(g =>
      (plat === "Todos" || g.platform.includes(plat)) && (!q || g.title.toLowerCase().includes(q)) &&
      (full || taken.has(g.id) || cabe(g)));
    if (sort === "rel" && comboInventory?.size) {
      // Primero lo que ya está en inventario (orden estable dentro de cada grupo).
      const stock = new Map(list.map(g => [g.id, comboInStock(g)]));
      list.sort((x, y) => (stock.get(y.id) ? 1 : 0) - (stock.get(x.id) ? 1 : 0));
    }
    if (sort === "asc") list.sort((x, y) => comboPrice(x) - comboPrice(y));
    else if (sort === "desc") list.sort((x, y) => comboPrice(y) - comboPrice(x));
    else if (sort === "az") list.sort((x, y) => x.title.localeCompare(y.title, "es"));
    document.getElementById("comboCount").textContent = `Mostrando ${Math.min(shown, list.length)} de ${list.length} juegos` +
      (fullCatalogLoaded ? "" : " · cargando más juegos…");
    if (!list.length) {
      gridBox.innerHTML = fullCatalogLoaded
        ? `<p class="empty-state-small">No encontramos juegos con ese filtro para este combo.</p>`
        : `<div class="status">Cargando juegos...</div>`;
      moreBox.innerHTML = "";
      return;
    }
    gridBox.innerHTML = list.slice(0, shown).map(g => {
      const on = taken.has(g.id);
      return `<button type="button" class="combo-game${on ? " selected" : ""}" data-id="${escapeAttr(g.id)}"${!on && full ? " disabled" : ""}>
        <span class="combo-game-img">${g.imageUrl ? `<img src="${escapeAttr(g.imageUrl)}" alt="" loading="lazy" decoding="async">` : placeholderHTML()}<span class="badge-platform">${escapeHtml(g.platform)}</span></span>
        <span class="combo-game-title">${escapeHtml(g.title)}</span>
        <span class="combo-game-foot"><span class="combo-game-act">${on ? "✓ En tu combo" : "Agregar"}</span><span class="combo-game-price" title="Lo que ocupa de tu combo">${escapeHtml(formatCRC(comboPrice(g)))}</span></span>
      </button>`;
    }).join("");
    moreBox.innerHTML = list.length > shown
      ? `<button type="button" class="cta-secondary" id="comboMoreBtn">Ver más juegos (${list.length - shown})</button>` : "";
  };

  slotsBox.addEventListener("click", e => {
    const b = e.target.closest("[data-slot]");
    if (!b) return;
    picks.splice(Number(b.dataset.slot), 1);
    persist(); paintSlots(); paintGrid();
  });
  gridBox.addEventListener("click", e => {
    const b = e.target.closest("[data-id]");
    if (!b || b.disabled) return;
    const idx = picks.findIndex(p => p.id === b.dataset.id);
    if (idx >= 0) picks.splice(idx, 1);
    else {
      if (picks.length >= COMBO_SLOTS) return;
      const g = eligible.find(x => x.id === b.dataset.id);
      if (!g) return;
      picks.push({ id: g.id, title: g.title, platform: g.platform, imageUrl: g.imageUrl || "", price: comboPrice(g) });
    }
    persist(); paintSlots(); paintGrid();
  });
  moreBox.addEventListener("click", e => {
    if (e.target.closest("#comboMoreBtn")) { shown += 24; paintGrid(); }
  });
  document.getElementById("comboSearch").addEventListener("input", e => { query = e.target.value; shown = 24; paintGrid(); });
  document.getElementById("comboSort").addEventListener("change", e => { sort = e.target.value; shown = 24; paintGrid(); });
  document.getElementById("comboChips").addEventListener("click", e => {
    const b = e.target.closest("[data-plat]");
    if (!b) return;
    plat = b.dataset.plat; shown = 24;
    document.querySelectorAll("#comboChips .combo-radio").forEach(c => c.classList.toggle("active", c === b));
    paintGrid();
  });

  // Lista con lo que ya hay cargado (destacados = los más vendidos) apenas se
  // abre la página; se completa sola cuando llega el catálogo entero. Antes se
  // esperaba todo el catálogo (~2 MB) con la pantalla en "Cargando juegos...".
  const refresh = () => {
    const baseTitles = comboBaseTitles(allGames);
    const seen = new Map();
    eligible = allGames.filter(g => !seen.has(g.id) && comboEligible(g, t, baseTitles) && seen.set(g.id, g));
    // Lo guardado se revalida contra el catálogo completo (con la lista
    // parcial no: el juego elegido puede no haber llegado todavía). Si salió
    // del combo o cambió de precio y ya no entra en el presupuesto, se descarta.
    if (fullCatalogLoaded) {
      let usado = 0;
      const ok = [];
      picks = picks.filter(p => {
        const g = seen.get(p.id);
        if (!g) return false;
        p.price = comboPrice(g);
        if (usado + p.price > t.precio) return false;
        if (!comboConsolaDe([...ok, p]).length) return false; // misma consola
        usado += p.price;
        ok.push(p);
        return true;
      });
      persist();
    }
    paintSlots(); paintGrid();
  };
  comboRefresh = refresh;
  refresh();
  // Al llegar el inventario se reordena (primero lo de entrega inmediata).
  if (!comboInventory) ensureComboInventory().then(() => { if (comboRefresh === refresh) paintGrid(); });
  if (!fullCatalogLoaded) ensureFullCatalog(); // al llegar llama a render() → refresh()
}

// ── ⚡ Entrega inmediata ────────────────────────────────────────────────────
// Se arma sola con el inventario: juegos con cupos LIBRES en cuentas ya
// compradas (ya facturadas). Venderlos no requiere comprar otra licencia, así
// que es la mercadería que más conviene mover. Al llenarse una cuenta, el
// juego desaparece solo.
let stockFilter = "Todas";
let stockRefresh = null;
// Qué se puede comprar ya, SIN cantidades: al cliente le alcanza con saber si
// hay principal (y en qué consola) o secundaria. Las cantidades confundían
// (dos cuentas del mismo juego se leían como "2 secundarias") y mostraban el
// inventario a cualquiera; el dueño las ve en el panel.
function stockSlotsHTML(inv, g) {
  const pl = String(g?.platform || inv.plataforma || "");
  const xbox = /xbox/i.test(pl) || inv.plataforma === "Xbox";
  const chips = [];
  if (xbox) { if (inv.xbox) chips.push("Xbox · Principal"); }
  else {
    if (inv.ps5 && (!g || pl.includes("PS5"))) chips.push("PS5 · Principal");
    if (inv.ps4 && (!g || pl.includes("PS4"))) chips.push("PS4 · Principal");
  }
  if (xbox) { if (inv.sec) chips.push("Secundaria"); }
  else {
    // La secundaria se ofrece solo en la consola cuyas principales ya se vendieron.
    const s4 = stockSec(inv, g, "PS4"), s5 = stockSec(inv, g, "PS5");
    if (s4 && s5) chips.push("Secundaria (PS4 o PS5)");
    else if (s5) chips.push("Secundaria (PS5)");
    else if (s4) chips.push("Secundaria (PS4)");
  }
  return chips.map(c => `<span class="stock-chip">${escapeHtml(c)}</span>`).join("");
}
function stockSec(inv, g, consola) {
  const pl = String(g?.platform || "");
  if (g && !pl.includes(consola)) return 0;
  return consola === "PS4" ? inv.sec_ps4 || 0 : inv.sec_ps5 || 0;
}
// Juego del catálogo para un título del inventario (estricto, como el combo:
// el catálogo puede tener palabras de más, nunca de menos).
// Índice del catálogo por clave de título y por cada prefijo de palabras
// ("the witcher 3 wild hunt" → "the", "the witcher", …): una búsqueda por juego
// del inventario en vez de recorrer los ~20 000 juegos cada vez.
let stockIdx = null, stockIdxSrc = null;
function stockIndex() {
  if (stockIdx && stockIdxSrc === allGames) return stockIdx;
  stockIdx = new Map(); stockIdxSrc = allGames;
  for (const g of allGames || []) {
    const gk = invTitleKey(g.title);
    if (!gk) continue;
    const w = gk.split(" ");
    for (let i = 1; i <= w.length; i++) {
      const p = w.slice(0, i).join(" ");
      let list = stockIdx.get(p);
      if (!list) stockIdx.set(p, list = []);
      list.push(g);
    }
  }
  return stockIdx;
}
// Palabras de edición de un título ("standard", "deluxe"…): la clave las
// borra, así que "Forza Horizon 5 Standard Edition" y "… Deluxe Edition" dan
// la misma. Gana la del catálogo con las mismas palabras que la cuenta: si
// no, se publicaba la Deluxe (más cara) por una cuenta Standard.
function stockEdicion(t) {
  return new Set(invCleanTitle(t).filter(w => w && INV_EDITION_WORDS.has(w)));
}
function stockCatalogGame(key, inv) {
  let best = null;
  const ed = stockEdicion(inv.juego || "");
  for (const g of stockIndex().get(key) || []) {
    const gk = invTitleKey(g.title);
    if (!gk || (gk !== key && !gk.startsWith(key + " "))) continue;
    const pl = String(g.platform || "");
    if (inv.plataforma === "Xbox" ? !/xbox/i.test(pl) : !/PS/.test(pl)) continue;
    const edG = stockEdicion(g.title);
    let difer = 0;
    for (const w of ed) if (!edG.has(w)) difer++;
    for (const w of edG) if (!ed.has(w)) difer++;
    const score = (gk === key ? 0 : 1000) + difer * 100 + g.title.length;
    if (!best || score < best.score) best = { g, score };
  }
  return best?.g || null;
}
async function renderEntregaInmediata() {
  // Al llegar el catálogo completo, render() vuelve a llamar: solo se repinta la lista.
  if (stockRefresh && document.querySelector(".stock-page")) return stockRefresh();
  stockRefresh = null;
  setPageMeta("⚡ Entrega inmediata | Rey Midas Digitales",
    "Juegos de PS5, PS4 y Xbox listos para entregar al instante en cuenta principal o secundaria. Rey Midas Digitales, Costa Rica.");
  app.innerHTML = `
    <section class="container catalog-section stock-page">
      <div class="section-title">
        <h2>⚡ Entrega inmediata</h2>
        <p>Juegos listos para entregarte ya mismo, en cuenta principal o secundaria. Elegí el tuyo y escribinos por WhatsApp.</p>
      </div>
      ${remateFranjaHTML()}
      <div class="filters" id="stockChips">
        ${["Todas", "PS5", "PS4", "Xbox"].map(p => `<button type="button" class="filter${p === stockFilter ? " active" : ""}" data-stock="${p}">${p}</button>`).join("")}
      </div>
      <div id="stockGrid" class="grid"><div class="status">Cargando juegos disponibles...</div></div>
    </section>`;
  if (!fullCatalogLoaded) ensureFullCatalog();
  await ensureComboInventory();
  const paint = () => {
    const grid = document.getElementById("stockGrid");
    if (!grid) return;
    const items = [];
    for (const [mk, inv] of comboInventory || []) {
      const key = mk.slice(0, mk.lastIndexOf("|"));
      const g = stockCatalogGame(key, inv);
      // Sin juego del catálogo no hay precio ni portada: no se publica. El
      // dueño lo ve en el panel y puede corregir el nombre de la cuenta.
      if (!g) continue;
      const pl = String(g?.platform || "");
      const sec = inv.plataforma === "Xbox" ? inv.sec : (stockSec(inv, g, "PS4") || stockSec(inv, g, "PS5"));
      const libres = (inv.plataforma === "Xbox" ? inv.xbox : (pl && !pl.includes("PS4") ? 0 : inv.ps4) + inv.ps5) + sec;
      if (!libres) continue;
      if (stockFilter !== "Todas") {
        if (stockFilter === "Xbox" && inv.plataforma !== "Xbox") continue;
        if (stockFilter === "PS5" && !(inv.plataforma !== "Xbox" && (inv.ps5 || inv.sec_ps5) && (!g || pl.includes("PS5")))) continue;
        if (stockFilter === "PS4" && !(inv.plataforma !== "Xbox" && (inv.ps4 || inv.sec_ps4) && (!g || pl.includes("PS4")))) continue;
      }
      items.push({ key, inv, g, libres });
    }
    items.sort((a, b) => (b.g ? 1 : 0) - (a.g ? 1 : 0) || b.libres - a.libres || a.inv.juego.localeCompare(b.inv.juego, "es"));
    if (!items.length) {
      grid.innerHTML = fullCatalogLoaded || comboInventory
        ? `<p class="empty-state-small">Por ahora no hay juegos con entrega inmediata para ${stockFilter === "Todas" ? "ninguna consola" : stockFilter}. Escribinos por WhatsApp y te lo conseguimos.</p>`
        : `<div class="status">Cargando juegos disponibles...</div>`;
      return;
    }
    grid.innerHTML = items.map(({ inv, g }) => {
      const slots = `<div class="stock-slots">${stockSlotsHTML(inv, g)}</div>`;
      // Sin etiqueta "⚡" en cada tarjeta: toda la página es de entrega inmediata.
      if (g) return cardHTML(g).replace('<div class="card-body">', `<div class="card-body">${slots}`);
      const wa = `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(`Hola Rey Midas, me interesa ${inv.juego} con entrega inmediata.`)}`;
      return `<a class="card" href="${wa}" target="_blank" rel="noopener">
        <div class="card-image">${placeholderHTML()}<span class="badge-platform">${escapeHtml(inv.plataforma)}</span></div>
        <div class="card-body">${slots}<div class="card-title">${escapeHtml(inv.juego)}</div><span class="stock-ask">Consultar por WhatsApp</span></div>
      </a>`;
    }).join("");
  };
  stockRefresh = paint;
  paint();
  document.getElementById("stockChips")?.addEventListener("click", e => {
    const b = e.target.closest("[data-stock]");
    if (!b) return;
    stockFilter = b.dataset.stock;
    document.querySelectorAll("#stockChips .filter").forEach(x => x.classList.toggle("active", x === b));
    paint();
  });
}

// ===== 🔥 Remate de secundarias =====
// Juegos del inventario a los que solo les queda la secundaria (las
// principales ya se vendieron): se venden a la secundaria normal −10 %.
// PlayStation: sin principal libre en ninguna consola del juego; Xbox: sin
// Principal libre. Lo mismo revisa el servidor antes de entregar solo
// (remate en api/_entrega.js).
function remateItems() {
  const out = [];
  for (const [mk, inv] of comboInventory || []) {
    const key = mk.slice(0, mk.lastIndexOf("|"));
    const g = stockCatalogGame(key, inv);
    if (!g || g._manualPrices || !(g.priceUSD > 0) || g.comingSoon) continue;
    const pl = String(g.platform || "");
    let sec, principales;
    if (inv.plataforma === "Xbox") { sec = inv.sec || 0; principales = inv.xbox || 0; }
    else {
      sec = stockSec(inv, g, "PS4") || stockSec(inv, g, "PS5");
      principales = (pl.includes("PS4") ? inv.ps4 || 0 : 0) + (inv.ps5 || 0);
    }
    if (!sec || principales) continue;
    const normal = secundariaCRC(g.priceUSD, g.platform), precio = remateCRC(g.priceUSD, g.platform);
    if (!(precio > 0)) continue;
    out.push({ inv, g, normal, precio });
  }
  return out.sort((a, b) => (b.normal - b.precio) - (a.normal - a.precio) || a.g.title.localeCompare(b.g.title, "es"));
}
function remateFranjaHTML() {
  return `<a class="remate-franja" href="/remate">🔥 <strong>Remate de secundarias</strong>: últimos cupos con un 10 % menos que la secundaria normal. <span>Ver remate →</span></a>`;
}
let remateFilter = "Todas", remateRefresh = null;
async function renderRemate() {
  if (remateRefresh && document.querySelector(".remate-page")) return remateRefresh();
  remateRefresh = null;
  setPageMeta("🔥 Remate de secundarias | Rey Midas Digitales",
    "Últimos cupos de cuenta secundaria de PS5, PS4 y Xbox con un 10 % menos. Entrega inmediata. Rey Midas Digitales, Costa Rica.");
  app.innerHTML = `
    <section class="container catalog-section remate-page">
      <div class="section-title">
        <h2>🔥 Remate de secundarias</h2>
        <p>Últimos cupos: de estas cuentas ya se vendieron las principales y solo queda la <strong>secundaria</strong>, con un <strong>10 % menos</strong> que su precio normal y ⚡ entrega inmediata.</p>
      </div>
      <p class="remate-nota">ℹ️ La secundaria se juega con internet, desde el usuario de la cuenta que te damos (no desde el tuyo). <a href="/como-comprar">¿Cómo funciona?</a></p>
      <div class="filters" id="remateChips">
        ${["Todas", "PS5", "PS4", "Xbox"].map(p => `<button type="button" class="filter${p === remateFilter ? " active" : ""}" data-remate="${p}">${p}</button>`).join("")}
      </div>
      <div id="remateGrid" class="grid"><div class="status">Cargando el remate...</div></div>
    </section>`;
  if (!fullCatalogLoaded) ensureFullCatalog();
  await ensureComboInventory();
  const paint = () => {
    const grid = document.getElementById("remateGrid");
    if (!grid) return;
    const items = remateItems().filter(({ inv, g }) => {
      const pl = String(g.platform || "");
      if (remateFilter === "Todas") return true;
      if (remateFilter === "Xbox") return inv.plataforma === "Xbox";
      if (inv.plataforma === "Xbox") return false;
      return remateFilter === "PS5" ? stockSec(inv, g, "PS5") > 0 : stockSec(inv, g, "PS4") > 0 && pl.includes("PS4");
    });
    if (!items.length) {
      grid.innerHTML = fullCatalogLoaded || comboInventory
        ? `<p class="empty-state-small">Por ahora no hay secundarias en remate${remateFilter === "Todas" ? "" : ` para ${remateFilter}`}. Mirá <a href="/entrega-inmediata">⚡ Entrega inmediata</a>.</p>`
        : `<div class="status">Cargando el remate...</div>`;
      return;
    }
    const enCarrito = new Set(loadCart().filter(i => i.modality === "secundaria").map(i => i.id));
    grid.innerHTML = items.map(({ inv, g, normal, precio }) => {
      const img = g.imageUrl ? `<img src="${escapeAttr(g.imageUrl)}" alt="${escapeAttr(g.title)}" loading="lazy" decoding="async">` : placeholderHTML();
      const consola = inv.plataforma === "Xbox" ? "Xbox · Segundo plano"
        : stockSec(inv, g, "PS4") && stockSec(inv, g, "PS5") ? "Secundaria (PS4 o PS5)"
        : stockSec(inv, g, "PS5") ? "Secundaria (PS5)" : "Secundaria (PS4)";
      const ya = enCarrito.has(g.id);
      return `<div class="card remate-card">
        <a class="card-image" href="/producto/${encodeURIComponent(g.id)}">${img}
          <span class="badge-sale">🔥 Remate</span>
          <span class="badge-platform">${escapeHtml(g.platform)}</span>
        </a>
        <div class="card-body">
          <div class="stock-slots"><span class="stock-chip">${escapeHtml(consola)}</span></div>
          <a class="card-title" href="/producto/${encodeURIComponent(g.id)}">${escapeHtml(g.title)}</a>
          <div class="remate-precio">${precio < normal ? `<s>${formatCRC(normal)}</s> ` : ""}<strong>${formatCRC(precio)}</strong></div>
          <button type="button" class="remate-add${ya ? " is-done" : ""}" data-remate-add="${escapeAttr(g.id)}"${ya ? " disabled" : ""}>${ya ? "✓ En el carrito" : "🛒 Agregar al carrito"}</button>
        </div>
      </div>`;
    }).join("");
  };
  remateRefresh = paint;
  paint();
  document.getElementById("remateChips")?.addEventListener("click", e => {
    const b = e.target.closest("[data-remate]");
    if (!b) return;
    remateFilter = b.dataset.remate;
    document.querySelectorAll("#remateChips .filter").forEach(x => x.classList.toggle("active", x === b));
    paint();
  });
  document.getElementById("remateGrid")?.addEventListener("click", e => {
    const b = e.target.closest("[data-remate-add]");
    if (!b) return;
    const it = remateItems().find(x => x.g.id === b.dataset.remateAdd);
    if (!it) { showToast("Ese cupo ya se vendió"); paint(); return; }
    const items = loadCart();
    // Si ya estaba como secundaria normal, queda con el precio de remate.
    const previo = items.find(i => i.id === it.g.id && i.modality === "secundaria");
    if (previo) previo.priceCRC = it.precio;
    else items.push({ id: it.g.id, title: it.g.title, platform: it.g.platform, imageUrl: it.g.imageUrl, modality: "secundaria", priceCRC: it.precio, remate: true });
    saveCart(items);
    updateCartBadge(true);
    showToast("🔥 Agregado al carrito con precio de remate");
    paint();
  });
}

function renderComboIndex(tramos) {
  setPageMeta(
    "3X1 Combo: armá tu combo de 3 juegos | Rey Midas Digitales",
    "Elegí 3 juegos de PS5, PS4 o Xbox en cuenta principal por ₡5.000, ₡7.500 o ₡10.000 y enviá tu pedido por WhatsApp."
  );
  app.innerHTML = `
    <section class="container combo-page">
      <div class="combo-hero">
        <h1>3X1 Combo</h1>
        <p><strong>Armá tu combo de juegos</strong>: elegí el combo, escogé 3 juegos y enviá el pedido por WhatsApp.</p>
      </div>
      <div class="combo-index">
        ${tramos.map(x => `
          <a class="combo-card" href="/combo/${x.precio}">
            <span class="combo-card-n">3 juegos</span>
            <span class="combo-card-p">${formatCRC(x.precio)}</span>
            <span class="combo-card-sub">Cuenta principal</span>
            <span class="cta combo-card-cta">Armar este combo</span>
          </a>`).join("")}
      </div>
    </section>
  `;
}

// ============================================================
// Páginas informativas (Cómo comprar, FAQ, T&C, etc.)
// ============================================================
function renderInfoPage(slug) {
  const pages = {
    "como-comprar": {
      title: "Cómo comprar e instalar",
      body: comoComprarHTML(),
    },
    "faq": {
      title: "Preguntas frecuentes",
      body: faqInlineHTML(),
    },
    "garantia": {
      title: "Garantía",
      body: garantiaHTML(),
    },
    "terminos": {
      title: "Términos y condiciones",
      body: terminosHTML(),
    },
    "privacidad": {
      title: "Política de privacidad",
      body: privacidadHTML(),
    },
    "nosotros": {
      title: "Sobre nosotros",
      body: nosotrosHTML(),
    },
  };
  const p = pages[slug];
  if (!p) {
    app.innerHTML = `<section class="container empty-state"><h2>Página no encontrada</h2><a class="cta" href="/">Volver al inicio</a></section>`;
    return;
  }
  setPageMeta(`${p.title} | Rey Midas Digitales`);
  app.innerHTML = `
    ${heroSlimHTML(p.title)}
    ${p.body}
  `;
}

function comoComprarHTML() {
  return `
    <section class="container info-page">
      <div class="info-block">
        <h2>Comprar en 4 pasos</h2>
        <ol class="info-steps">
          <li>
            <strong>Elegí tus juegos del catálogo.</strong> Navegá por PS5, PS4, Xbox o Switch. Click en el juego para ver detalles. Decidí si lo querés en <em>Cuenta Principal</em> (jugás con tu usuario personal, en una sola consola, sin necesitar internet) o <em>Cuenta Secundaria</em> (más barata: jugás con internet, desde la cuenta que te damos).
          </li>
          <li>
            <strong>Agregá al carrito y enviá el pedido por WhatsApp.</strong> Click en "Agregar al carrito" en cada juego. Cuando termines, andá al carrito (icono arriba a la derecha) y click en "Enviar pedido por WhatsApp". Te abre el chat con la lista lista para mandar.
          </li>
          <li>
            <strong>Confirmamos disponibilidad y te pasamos los datos de pago.</strong> En horario de atención (lunes a sábado, 8am a 8pm) te respondemos por WhatsApp en minutos confirmando los juegos y el total final, junto con los datos para pagar por SINPE Móvil o transferencia bancaria.
          </li>
          <li>
            <strong>Pagás y recibís la cuenta inmediatamente.</strong> Apenas confirmamos tu pago, te enviamos por WhatsApp: el email de la cuenta, la contraseña, los códigos del verificador 2FA (si los tiene) y la guía de instalación específica para tu consola.
          </li>
        </ol>
      </div>

      <div class="info-block">
        <h2>Instalación en PlayStation 5 / PS4</h2>
        <h3>Si compraste Cuenta Principal</h3>
        <ol class="info-steps">
          <li>Andá a <strong>Configuración → Usuarios y cuentas → Otros</strong>.</li>
          <li>Click en <strong>"Compartir consola y juego sin conexión"</strong> y activala.</li>
          <li>Volvé al menú principal, agregá un usuario nuevo y poné los datos que te mandamos (email + contraseña).</li>
          <li>Una vez dentro, andá a la <strong>Biblioteca de juegos</strong>, descargá los que querés jugar.</li>
          <li>Listo. Podés volver a tu cuenta personal y jugar los juegos descargados desde ahí.</li>
        </ol>
        <h3>Si compraste Cuenta Secundaria</h3>
        <ol class="info-steps">
          <li>Agregá un usuario nuevo en la consola y entrá con el email + contraseña que te dimos.</li>
          <li>Descargá los juegos desde la Biblioteca.</li>
          <li>Para jugar, tenés que estar conectado a internet y entrar con esa cuenta secundaria.</li>
        </ol>
      </div>

      <div class="info-block">
        <h2>Instalación en Xbox</h2>
        <ol class="info-steps">
          <li>Andá a <strong>Configuración → Personalización → Mis aplicaciones y juegos → Compartir mi cuenta</strong> (Mi casa Xbox).</li>
          <li>Iniciá sesión con la cuenta que te enviamos.</li>
          <li>Marcá esta consola como "Mi casa Xbox" (esto activa el acceso para todos los usuarios).</li>
          <li>Descargá los juegos desde tu Biblioteca.</li>
          <li>Podés volver a usar tu cuenta personal — los juegos siguen funcionando para todos los perfiles.</li>
        </ol>
      </div>

      <div class="info-block">
        <h2>Instalación en Nintendo Switch (Bundles)</h2>
        <ol class="info-steps">
          <li>Andá a <strong>Configuración de la consola → Usuarios → Agregar usuario</strong>.</li>
          <li>Click en <strong>"Usuario con cuenta Nintendo existente"</strong> y poné los datos que te enviamos.</li>
          <li>Volvé a la pantalla principal con ese usuario activo.</li>
          <li>Entrá a la <strong>Nintendo eShop</strong> con ese usuario y andá a tu cuenta (esquina superior derecha) → <strong>Volver a descargar</strong>.</li>
          <li>Descargá todos los juegos del bundle (pueden ser muchos GB — usá una microSD si es necesario).</li>
        </ol>
        <p class="info-note"><span class="info-note-icon">${ICONS.warning}</span><strong>Importante:</strong> los juegos del bundle se juegan SOLO con ese usuario de la Switch. Si entrás con otro perfil no los vas a ver. Mantené el usuario de la cuenta que te dimos siempre disponible.</p>
      </div>

      <div class="info-cta">
        <h3>¿Tenés dudas con la instalación?</h3>
        <p>Te ayudamos en vivo por WhatsApp, sin costo. Tenemos guías por consola y te asistimos paso a paso.</p>
        <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, necesito ayuda con la instalación de mi cuenta.")}" target="_blank" rel="noopener">Escribinos al WhatsApp</a>
      </div>
    </section>
  `;
}

function garantiaHTML() {
  return `
    <section class="container info-page">
      <div class="info-block">
        <h2>Garantía Rey Midas Digitales</h2>
        <p>Cada cuenta que vendemos está respaldada por nosotros. Si tenés cualquier problema con el acceso, te lo solucionamos.</p>

        <h3>Cuenta Principal</h3>
        <ul class="info-list">
          <li><strong>Garantía de por vida</strong> mientras la consola permanezca activada con esa cuenta.</li>
          <li>Si necesitás cambiar de consola, te ayudamos a desactivar la vieja y activar la nueva sin costo.</li>
          <li>Si la cuenta presenta cualquier problema técnico, la reemplazamos por una nueva con los mismos juegos.</li>
        </ul>

        <h3>Cuenta Secundaria</h3>
        <ul class="info-list">
          <li><strong>Garantía de 6 meses</strong> desde la fecha de compra.</li>
          <li>Si la cuenta deja de funcionar dentro de la garantía, te la reemplazamos sin costo.</li>
          <li>Pasados los 6 meses, podés renovar el acceso con un costo simbólico de mantenimiento.</li>
        </ul>

        <h3>Bundles</h3>
        <ul class="info-list">
          <li>Garantía de <strong>6 meses</strong> sobre el acceso a la cuenta.</li>
          <li>Los juegos del bundle son permanentes — una vez descargados quedan en tu consola.</li>
        </ul>

        <h3>¿Qué NO cubre la garantía?</h3>
        <ul class="info-list info-list--no">
          <li>Modificaciones que el cliente haga a la cuenta (cambio de email/contraseña sin avisar).</li>
          <li>Uso de la cuenta para revender o compartir con terceros.</li>
          <li>Baneos por hacer trampa, jugar online con jailbreak, o violar términos de uso del fabricante.</li>
        </ul>
      </div>

      <div class="info-cta">
        <h3>¿Problema con tu cuenta?</h3>
        <p>Escribinos por WhatsApp. Respondemos en minutos, de lunes a sábado de 8am a 8pm.</p>
        <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, tengo un problema con mi cuenta.")}" target="_blank" rel="noopener">Reclamar garantía</a>
      </div>
    </section>
  `;
}

function terminosHTML() {
  return `
    <section class="container info-page">
      <div class="info-block">
        <p class="info-meta">Última actualización: enero 2026</p>

        <h2>1. Aceptación de los términos</h2>
        <p>Al usar el sitio reymidascr.com y/o realizar una compra, aceptás los siguientes términos y condiciones. Si no estás de acuerdo, te pedimos no usar el servicio.</p>

        <h2>2. Sobre el servicio</h2>
        <p>Rey Midas Digitales vende acceso a cuentas digitales de PlayStation, Xbox y Nintendo con juegos comprados legalmente en sus tiendas oficiales. Los juegos son originales y se entregan a través de credenciales de acceso.</p>

        <h2>3. Modalidades de compra</h2>
        <p><strong>Cuenta Principal:</strong> activa la consola del cliente como dispositivo principal, permitiendo jugar sin conexión a internet y compartir los juegos con otros usuarios de esa consola.</p>
        <p><strong>Cuenta Secundaria:</strong> permite jugar los juegos pero requiere conexión a internet y sesión activa con la cuenta provista.</p>
        <p><strong>Bundles:</strong> conjuntos de varios juegos en una sola cuenta a precio promocional.</p>

        <h2>4. Pagos y entrega</h2>
        <p>Aceptamos SINPE Móvil y transferencia bancaria. La entrega se realiza por WhatsApp una vez confirmado el pago, en horario de atención (lunes a sábado, 8am a 8pm): en un máximo de 10 minutos si el juego está en stock, o de 1 a 3 horas si es por pedido.</p>

        <h2>5. Garantía</h2>
        <p>Cada compra cuenta con garantía según el detalle publicado en la sección Garantía. Reclamos fuera del período de garantía se evalúan caso por caso.</p>

        <h2>6. Devoluciones</h2>
        <p>Por la naturaleza digital del producto, no aceptamos devoluciones de dinero una vez entregada la cuenta. En caso de falla del servicio, reemplazamos la cuenta o aplicamos crédito para otra compra.</p>

        <h2>7. Uso permitido</h2>
        <p>Las cuentas son para uso personal del comprador. Está prohibida la reventa, distribución o uso compartido fuera del núcleo familiar inmediato.</p>

        <h2>8. Limitación de responsabilidad</h2>
        <p>No nos hacemos responsables por baneos generados por uso indebido por parte del cliente (modificaciones de consola, trampas, violación de términos de PlayStation/Xbox/Nintendo).</p>

        <h2>9. Modificaciones</h2>
        <p>Estos términos pueden actualizarse en cualquier momento. La versión vigente es la publicada en esta página.</p>

        <h2>10. Contacto</h2>
        <p>Cualquier consulta sobre estos términos: WhatsApp <a href="https://wa.me/${CONFIG.whatsapp}">+506 ${formatPhone(CONFIG.whatsapp).replace(/^\+506\s*/, "")}</a></p>
      </div>
    </section>
  `;
}

function privacidadHTML() {
  return `
    <section class="container info-page">
      <div class="info-block">
        <p class="info-meta">Última actualización: enero 2026</p>

        <h2>Datos que recolectamos</h2>
        <p>Para entregarte tus compras necesitamos un mínimo de datos:</p>
        <ul class="info-list">
          <li><strong>Email:</strong> para crear tu cuenta en nuestro sitio y enviarte el acceso.</li>
          <li><strong>Número de WhatsApp:</strong> para coordinar la entrega y el soporte.</li>
          <li><strong>Datos de pago:</strong> el SINPE o la transferencia que vos nos envías. Nosotros no guardamos información de tarjetas.</li>
        </ul>

        <h2>Para qué usamos tus datos</h2>
        <ul class="info-list">
          <li>Procesar y entregar tu compra.</li>
          <li>Darte soporte cuando lo necesites.</li>
          <li>Avisarte de promociones (solo si nos diste autorización).</li>
        </ul>

        <h2>Con quién los compartimos</h2>
        <p><strong>Con nadie.</strong> No vendemos, alquilamos ni compartimos tus datos personales con terceros. Punto.</p>

        <h2>Cómo los protegemos</h2>
        <p>Tu cuenta en el sitio está protegida por contraseña cifrada. Los datos de las cuentas que comprás se guardan en servidores con encriptación y solo se muestran a vos cuando iniciás sesión.</p>

        <h2>Tus derechos</h2>
        <p>Podés pedirnos en cualquier momento: ver tus datos, modificarlos, o eliminarlos completamente. Escribinos por WhatsApp.</p>

        <h2>Cookies</h2>
        <p>Usamos almacenamiento local (localStorage) para guardar tu sesión y tu carrito. No usamos cookies de seguimiento ni publicidad.</p>
      </div>
    </section>
  `;
}

function nosotrosHTML() {
  return `
    <section class="container info-page">
      <div class="info-block">
        <h2>Sobre Rey Midas Digitales</h2>
        <p>Somos una tienda costarricense especializada en juegos digitales para <strong>PlayStation 5, PlayStation 4, Xbox y Nintendo Switch</strong>. Llevamos años conectando gamers con los títulos que quieren al mejor precio posible.</p>

        <h2>Por qué elegirnos</h2>
        <ul class="info-list">
          <li><strong>100% costarricense.</strong> Atención local, pago en colones, entrega por WhatsApp.</li>
          <li><strong>Cuentas legítimas.</strong> Compradas en las tiendas oficiales — PS Store, Xbox Store, eShop.</li>
          <li><strong>Garantía real.</strong> Si algo falla, lo solucionamos. Sin excusas.</li>
          <li><strong>Soporte de verdad.</strong> Te ayudamos con la instalación, con la configuración de tu consola, con todo lo que necesites.</li>
        </ul>

        <h2>Nuestros números</h2>
        <div class="stats-grid">
          <div class="stat-card">
            <div class="stat-num">+500</div>
            <div class="stat-label">Clientes felices</div>
          </div>
          <div class="stat-card">
            <div class="stat-num">+1200</div>
            <div class="stat-label">Cuentas entregadas</div>
          </div>
          <div class="stat-card">
            <div class="stat-num">< 10 min</div>
            <div class="stat-label">Tiempo de entrega</div>
          </div>
          <div class="stat-card">
            <div class="stat-num">${(reviewStats.averageRating || 4.9).toFixed(1)} ★</div>
            <div class="stat-label">Calificación promedio</div>
          </div>
        </div>
      </div>

      <div class="info-cta">
        <h3>¿Listo para comprar?</h3>
        <a class="cta" href="/plataforma/PS5">Ver catálogo</a>
      </div>
    </section>
  `;
}

// ============================================================
// Bloques reutilizables
// ============================================================
function heroHTML() {
  // Si hay banners cargados, mostramos el slider. Sino, hero estático.
  if (banners.length > 0) {
    return `
      <section class="hero-slider" id="heroSlider">
        ${banners.map((b, i) => `
          <div class="hero-slide ${i === 0 ? "active" : ""}" data-index="${i}">
            <img src="${escapeAttr(b.image)}" alt="${escapeAttr(b.title || "")}" loading="${i === 0 ? "eager" : "lazy"}"${i === 0 ? ' fetchpriority="high"' : ""} data-fallback="no-img">
            <div class="hero-slide-overlay">
              <div class="container">
                ${b.title ? `<h1 class="hero-title">${escapeHtml(b.title)}</h1>` : ""}
                ${b.subtitle ? `<p class="hero-subtitle">${escapeHtml(b.subtitle)}</p>` : ""}
                ${b.ctaText && b.ctaHref ? `<a class="cta" href="${escapeAttr(String(b.ctaHref).replace(/^#(?=\/)/, ""))}">${escapeHtml(b.ctaText)}</a>` : ""}
              </div>
            </div>
          </div>
        `).join("")}
        ${banners.length > 1 ? `
          <button class="hero-arrow prev" aria-label="Anterior">${ICONS.chevronLeft}</button>
          <button class="hero-arrow next" aria-label="Siguiente">${ICONS.chevronRight}</button>
          <div class="hero-dots">
            ${banners.map((_, i) => `<button class="hero-dot ${i === 0 ? "active" : ""}" data-go="${i}" aria-label="Ver banner ${i + 1}"></button>`).join("")}
          </div>
        ` : ""}
      </section>
    `;
  }
  return `
    <section class="hero">
      <div class="hero-glow"></div>
      <div class="container hero-inner">
        <img src="/assets/logo-sm.webp?v=1" alt="Rey Midas Digitales" class="logo">
        <p class="tagline">Tu tienda de juegos digitales en Costa Rica</p>
        <a class="cta" href="/plataforma/PS5">Ver juegos PS5</a>
      </div>
    </section>
  `;
}

function mountHeroSlider() {
  const slider = document.getElementById("heroSlider");
  if (!slider || banners.length <= 1) return;
  const slides = slider.querySelectorAll(".hero-slide");
  const dots = slider.querySelectorAll(".hero-dot");
  let current = 0;
  let timer;

  function go(i) {
    current = (i + slides.length) % slides.length;
    slides.forEach((s, j) => s.classList.toggle("active", j === current));
    dots.forEach((d, j) => d.classList.toggle("active", j === current));
  }
  function autoplay() {
    clearInterval(timer);
    timer = setInterval(() => go(current + 1), 6000);
  }
  function pause() { clearInterval(timer); }
  slider.querySelector(".prev")?.addEventListener("click", () => { go(current - 1); autoplay(); });
  slider.querySelector(".next")?.addEventListener("click", () => { go(current + 1); autoplay(); });
  dots.forEach(d => d.addEventListener("click", () => { go(parseInt(d.dataset.go, 10)); autoplay(); }));
  // Pause on hover (desktop)
  slider.addEventListener("mouseenter", pause);
  slider.addEventListener("mouseleave", autoplay);
  // Pause cuando la pestaña está oculta para no gastar batería
  document.addEventListener("visibilitychange", () => {
    document.hidden ? pause() : autoplay();
  });
  autoplay();
}

function trustBarHTML() {
  return `
    <section class="trust-bar">
      <div class="container trust-bar-inner">
        <div class="trust-item">
          <span class="trust-icon">${ICONS.zap}</span>
          <div><strong>Entrega inmediata</strong><span>menos de 10 min si está en stock</span></div>
        </div>
        <div class="trust-item">
          <span class="trust-icon">${ICONS.shield}</span>
          <div><strong>Garantía real</strong><span>respaldamos cada cuenta</span></div>
        </div>
        <div class="trust-item">
          <span class="trust-icon">${ICONS.card}</span>
          <div><strong>Pago fácil</strong><span>SINPE · Transferencia</span></div>
        </div>
        <div class="trust-item">
          <span class="trust-icon">${ICONS.chat}</span>
          <div><strong>Soporte por WhatsApp</strong><span>lunes a sábado, 8am a 8pm</span></div>
        </div>
      </div>
    </section>
  `;
}

function testimonialsHTML(limit = 6) {
  if (!testimonials.length) return "";
  const items = limit ? testimonials.slice(0, limit) : testimonials;
  return `
    <section class="testimonials-section">
      <div class="container">
        <div class="section-title centered">
          <h2>Lo que dicen nuestros clientes</h2>
          <p>${escapeHtml(reviewStats.totalClients)} clientes en Costa Rica nos confían sus compras de juegos digitales.</p>
        </div>
        ${reviewsStatsBarHTML()}
        <div class="testimonials-grid">
          ${items.map(testimonialCardHTML).join("")}
        </div>
        ${limit && testimonials.length > limit ? `
          <div class="testimonials-more">
            <a class="cta-secondary" href="/resenas">Ver todas las reseñas (${testimonials.length})</a>
          </div>
        ` : ""}
      </div>
    </section>
  `;
}

function testimonialCardHTML(t) {
  const stars = `${"★".repeat(t.rating || 5)}${"☆".repeat(5 - (t.rating || 5))}`;
  const sourceBadge = t.source ? `<span class="testimonial-source">${escapeHtml(t.source)}</span>` : "";
  const dateStr = t.date ? new Date(t.date + "T00:00:00").toLocaleDateString("es-CR", { year: "numeric", month: "short" }) : "";
  return `
    <article class="testimonial-card">
      <div class="testimonial-head">
        <div class="testimonial-stars">${stars}</div>
        ${sourceBadge}
      </div>
      <p class="testimonial-text">"${escapeHtml(t.text)}"</p>
      <div class="testimonial-author">
        <strong>${escapeHtml(t.name)}</strong>
        <span>${escapeHtml(t.platform)}${dateStr ? ` · ${dateStr}` : ""}</span>
      </div>
    </article>
  `;
}

function reviewsStatsBarHTML() {
  const rating = reviewStats.averageRating || 0;
  const stars = Math.round(rating);
  return `
    <div class="reviews-stats-bar">
      <div class="rsb-rating">
        <span class="rsb-num">${rating.toFixed(1)}</span>
        <div class="rsb-stars">${"★".repeat(stars)}${"☆".repeat(5 - stars)}</div>
        <span class="rsb-total">${reviewStats.totalReviews} ${reviewStats.totalReviews === 1 ? "reseña" : "reseñas"} · <a class="rsb-fb" href="${FB_RESENAS}" target="_blank" rel="noopener">${reviewStats.facebookReviews ? `${reviewStats.facebookReviews} en Facebook` : "Ver más en Facebook"}</a></span>
      </div>
      <div class="rsb-stat"><strong>${escapeHtml(reviewStats.totalClients)}</strong><span>Clientes felices</span></div>
      <div class="rsb-stat"><strong>${escapeHtml(reviewStats.yearsInBusiness)} años</strong><span>En el mercado</span></div>
      <div class="rsb-stat"><strong>< 10 min</strong><span>Entrega promedio</span></div>
    </div>
  `;
}

// ============================================================
// Sección Cyber Stats — Homepage únicamente
// ============================================================
function cyberStatsHTML() {
  const byPlatform = { PS5: 0, PS4: 0, Xbox: 0, Switch: 0 };
  for (const g of allGames) {
    if (g.platform?.includes("PS5"))  byPlatform.PS5++;
    if (g.platform?.includes("PS4"))  byPlatform.PS4++;
    if (g.platform?.includes("Xbox")) byPlatform.Xbox++;
  }
  // Nintendo Switch: contar títulos únicos de los bundles de Telegram
  const switchTitles = new Set();
  for (const b of (nintendo.bundles || [])) {
    for (const g of (b.games || [])) {
      if (g.name) switchTitles.add(g.name.toLowerCase().trim());
    }
  }
  byPlatform.Switch = switchTitles.size;

  const totalGames = allGames.length + byPlatform.Switch;
  const maxCount = Math.max(1, ...Object.values(byPlatform));

  const platforms = [
    { label: "PS5",    key: "PS5",    clr: "#0070d1" },
    { label: "PS4",    key: "PS4",    clr: "#003791" },
    { label: "XBOX",   key: "Xbox",   clr: "#52b043" },
    { label: "SWITCH", key: "Switch", clr: "#e4000f" },
  ];
  const barsHTML = platforms.map(({ label, key, clr }) => {
    const count = byPlatform[key] || 0;
    // Switch sin contar (los bundles se bajan solo en su página): enlace "Bundles".
    const pct = Math.round((count / maxCount) * 100);
    return `
      <div class="cyber-bar-row">
        <span class="cyber-bar-label">${label}</span>
        <div class="cyber-bar-track">
          <div class="cyber-bar-fill" style="--pct:${pct}%;--clr:${clr}"></div>
        </div>
        <span class="cyber-bar-value">${count > 0 ? count.toLocaleString("es") : key === "Switch" ? `<a href="/plataforma/Switch">Bundles</a>` : "—"}</span>
      </div>`;
  }).join("");

  // Fecha de lanzamiento del sitio — actualizar si es necesario
  const launchDate = new Date("2024-06-01");
  const daysOnline = Math.max(0, Math.floor((Date.now() - launchDate) / 86400000));
  const clients = parseInt(reviewStats.totalClients) || 500;
  const rating  = reviewStats.averageRating || 4.9;

  return `
    <section class="cyber-stats-section" id="cyberStats">
      <div class="container">
        <div class="cyber-header">
          <div class="cyber-tag">La tienda en números</div>
          <h2 class="cyber-title">
            <span class="cyber-title-glitch">REY MIDAS</span>
            <span class="cyber-accent"> STATS</span>
          </h2>
          <p class="cyber-subtitle">Catálogo y clientes de reymidascr.com</p>
        </div>

        <div class="cyber-counters-grid">
          <div class="cyber-counter-card">
            <span class="cyber-counter-icon">◈</span>
            <span class="cyber-counter-num" data-target="${clients}">0</span>
            <span class="cyber-counter-label">Clientes felices</span>
          </div>
          <div class="cyber-counter-card">
            <span class="cyber-counter-icon">◈</span>
            <span class="cyber-counter-num" data-target="${totalGames || 500}">0</span>
            <span class="cyber-counter-label">Títulos en catálogo</span>
          </div>
          <div class="cyber-counter-card">
            <span class="cyber-counter-icon">◈</span>
            <span class="cyber-counter-num" data-target="${daysOnline}">0</span>
            <span class="cyber-counter-label">Días con la tienda web</span>
          </div>
          <div class="cyber-counter-card">
            <span class="cyber-counter-icon">◈</span>
            <span class="cyber-counter-num" data-target="${rating}" data-float="true">${rating.toFixed(1)}</span>
            <span class="cyber-counter-label">Rating promedio</span>
          </div>
        </div>

        <div class="cyber-chart-panel">
          <div class="cyber-chart-title">
            <span>◈ JUEGOS POR PLATAFORMA</span>
            <span class="cyber-total-badge">${totalGames.toLocaleString("es")} JUEGOS</span>
          </div>
          <div class="cyber-bars">${barsHTML}</div>
        </div>

        <div class="cyber-traffic-panel" id="cyberTraffic" hidden>
          <div class="cyber-chart-title">
            <span>◈ TRÁFICO DEL SITIO</span>
            <span class="cyber-live-badge"><span class="cyber-live-dot-anim"></span>EN VIVO</span>
          </div>
          <div class="cyber-traffic-grid">
            <div class="cyber-traffic-stat">
              <span class="cyber-traffic-num" id="cyberStatToday">—</span>
              <span class="cyber-traffic-label">Visitas hoy</span>
            </div>
            <div class="cyber-traffic-stat">
              <span class="cyber-traffic-num" id="cyberStatTotal">—</span>
              <span class="cyber-traffic-label">Total histórico</span>
            </div>
            <div class="cyber-traffic-stat">
              <span class="cyber-traffic-num" id="cyberStatOnline">—</span>
              <span class="cyber-traffic-label">En línea ahora</span>
            </div>
          </div>
        </div>

        <div class="cyber-footer-row">
          <div class="cyber-status-dot"></div>
          <span>Catálogo actualizado todos los días</span>
          <div class="cyber-status-dot"></div>
        </div>
      </div>
    </section>`;
}

function mountCyberStats() {
  const section = document.getElementById("cyberStats");
  if (!section) return;

  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);

      // Animar contadores
      entry.target.querySelectorAll("[data-target]").forEach(el => {
        const isFloat = el.dataset.float === "true";
        const target  = parseFloat(el.dataset.target);
        const duration = 1800;
        const start   = performance.now();
        const tick = now => {
          const p     = Math.max(0, Math.min(1, (now - start) / duration));
          const eased = 1 - Math.pow(1 - p, 3);
          const val   = eased * target;
          el.textContent = isFloat
            ? val.toFixed(1)
            : Math.floor(val).toLocaleString("es");
          if (p < 1) requestAnimationFrame(tick);
          else el.textContent = isFloat
            ? target.toFixed(1)
            : Math.round(target).toLocaleString("es");
        };
        requestAnimationFrame(tick);
      });

      // Animar barras con un pequeño delay
      setTimeout(() => {
        entry.target.querySelectorAll(".cyber-bar-fill")
          .forEach(bar => bar.classList.add("cyber-bar-animated"));
      }, 200);

      // Cargar datos de tráfico en vivo desde la API
      fetch("/api/analytics")
        .then(r => r.json())
        .then(stats => {
          const elToday  = document.getElementById("cyberStatToday");
          const elTotal  = document.getElementById("cyberStatTotal");
          const elOnline = document.getElementById("cyberStatOnline");
          // Sin datos, el bloque queda oculto (antes mostraba solo guiones).
          if (!stats || !(Number(stats.total) > 0)) return;
          const panel = document.getElementById("cyberTraffic");
          if (panel) panel.hidden = false;
          if (elToday)  elToday.textContent  = (stats.today  || 0).toLocaleString("es");
          if (elTotal)  elTotal.textContent  = (stats.total  || 0).toLocaleString("es");
          if (elOnline) {
            elOnline.textContent = String(stats.online || 0);
            if ((stats.online || 0) > 0) elOnline.classList.add("is-live");
          }
        })
        .catch(() => {});
    });
  }, { threshold: 0.15 });

  observer.observe(section);
}

// ============================================================
// Página completa de reseñas
// ============================================================
function renderResenas() {
  setPageMeta("Reseñas de clientes | Rey Midas Digitales",
    "Lee lo que opinan nuestros clientes sobre Rey Midas Digitales. Reseñas de compras reales en Costa Rica.");
  if (!testimonials.length) {
    app.innerHTML = `<section class="container empty-state"><h2>Sin reseñas todavía</h2><a class="cta" href="/">Volver al inicio</a></section>`;
    return;
  }
  const breakdown = [5, 4, 3, 2, 1].map(stars => {
    const count = testimonials.filter(t => (t.rating || 5) === stars).length;
    const pct = testimonials.length ? Math.round((count / testimonials.length) * 100) : 0;
    return { stars, count, pct };
  });
  app.innerHTML = `
    ${heroSlimHTML("Reseñas de clientes")}
    <section class="container resenas-page">
      <div class="resenas-header">
        <div class="resenas-summary">
          <div class="resenas-big-rating">
            <span class="big-num">${(reviewStats.averageRating || 0).toFixed(1)}</span>
            <div class="big-stars">${"★".repeat(Math.round(reviewStats.averageRating))}${"☆".repeat(5 - Math.round(reviewStats.averageRating))}</div>
            <span class="big-total">basado en ${reviewStats.totalReviews} ${reviewStats.totalReviews === 1 ? "reseña" : "reseñas"}</span>
            <a class="rsb-fb" href="${FB_RESENAS}" target="_blank" rel="noopener">${reviewStats.facebookReviews ? `Ver las ${reviewStats.facebookReviews} reseñas en Facebook` : "Ver todas las reseñas en Facebook"}</a>
          </div>
          <div class="resenas-breakdown">
            ${breakdown.map(b => `
              <div class="break-row">
                <span class="break-label">${b.stars}★</span>
                <div class="break-bar"><div class="break-bar-fill" style="width:${b.pct}%"></div></div>
                <span class="break-count">${b.count}</span>
              </div>
            `).join("")}
          </div>
        </div>
        <div class="resenas-cta">
          <h3>¿Ya compraste con nosotros?</h3>
          <p>Compartí tu experiencia y ayudá a otros clientes a elegir con confianza.</p>
          <a class="cta cta-wa" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, quiero dejarles una reseña sobre mi compra.")}" target="_blank" rel="noopener">
            Dejar reseña por WhatsApp
          </a>
          <a class="cta-secondary" href="${FB_RESENAS}" target="_blank" rel="noopener">Dejar reseña en Facebook</a>
        </div>
      </div>

      <div class="testimonials-grid">
        ${testimonials.map(testimonialCardHTML).join("")}
      </div>
    </section>
  `;
}

function faqInlineHTML(limit) {
  if (!faqs.length) return "";
  const items = limit ? faqs.slice(0, limit) : faqs;
  if (!limit) {
    setPageMeta("Preguntas frecuentes | Rey Midas Digitales",
      "Respondemos las dudas más comunes sobre cómo comprar juegos digitales en Rey Midas Digitales.");
    setJsonLd({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": faqs.map(f => ({
        "@type": "Question",
        "name": f.q,
        "acceptedAnswer": { "@type": "Answer", "text": f.a }
      }))
    });
  }
  return `
    <section class="faq-section">
      <div class="container">
        <div class="section-title centered">
          ${limit ? "<h2>Preguntas frecuentes</h2>" : ""}
          <p>Lo que más nos preguntan antes de comprar.</p>
        </div>
        <div class="faq-list">
          ${items.map((f, i) => `
            <details class="faq-item" ${i === 0 ? "open" : ""}>
              <summary>${escapeHtml(f.q)}</summary>
              <div class="faq-answer">${escapeHtml(f.a)}</div>
            </details>
          `).join("")}
        </div>
        ${limit && faqs.length > limit ? `
          <div class="faq-more">
            <a class="cta-secondary" href="/faq">Ver todas las preguntas</a>
          </div>
        ` : ""}
      </div>
    </section>
  `;
}

// ============================================================
// Letreros LED pasamensajes de cada menú.
// Editá los mensajes acá. La clave es el nombre que recibe heroSlimHTML
// (plataforma o título de página). Si un menú no está listado, usa `default`.
// ============================================================
const LED_HERO = {
  // Menús que muestran letrero LED pasamensajes (la clave es el nombre que
  // recibe heroSlimHTML). Para activar el LED en otro menú, agregá su mensaje.
  messages: {
    "Xbox": "🎮 XBOX · Siéntate y disfruta como un Rey · Juegos a precios increíbles · 🎮",
    "Xbox Game Pass": "🎮 XBOX GAME PASS · Disfruta de grandes aventuras a un precio increíble · 🎮",
    "PlayStation Plus": "🕹️ PLAYSTATION PLUS · Planes Plus al mejor precio de la web · Garantía total · 🕹️",
    "Bundles PlayStation": "📦 BUNDLES PLAYSTATION · PRECIOS QUE NO PASAN CON GARANTÍA TOTAL · MÁS DIVERSIÓN POR MENOS DINERO · 🏷️",
  },
};

// ============================================================
// Hero arcade con Pac-Man comiendo. La clave es el nombre que recibe
// heroSlimHTML. El texto corre hacia la boca de Pac-Man y "se lo come".
// ============================================================
const PAC_HERO = {
  messages: {
    "Nintendo Switch": "AHORRA DINERO COMO NUNCA CON NUESTROS BUNDLES REY MIDAS DIGITALES",
  },
};

// ============================================================
// Hero arcade matamarcianos / space shooter (Ofertas).
// Escena espacial animada en <canvas> con HUD arcade encima.
// ============================================================
const SHMUP_HERO = {
  messages: {
    "Ofertas": { main: "OFERTAS EXCLUSIVAS", sub: "POR TIEMPO LIMITADO" },
  },
};

function shmupHeroHTML(platform, msg) {
  return `
    <section class="hero slim shmup-hero" aria-label="${escapeHtml(platform)}">
      <div class="shmup-stage">
        <canvas class="shmup-canvas" aria-hidden="true"></canvas>
        <div class="shmup-hud">
          <div class="shmup-hud-top">
            <span class="shmup-1p">1P <b class="shmup-score">000000</b></span>
            <span class="shmup-hi">HI 102400</span>
          </div>
          <div class="shmup-hud-bottom">
            <span class="shmup-lives">&#128126; &times;03</span>
            <span class="shmup-power">POWER<i></i><i></i><i></i><i></i><i></i><i></i></span>
          </div>
        </div>
        <div class="shmup-title">
          <span class="shmup-title-main">${escapeHtml(msg.main)}</span>
          <span class="shmup-title-sub">${escapeHtml(msg.sub)}</span>
        </div>
      </div>
    </section>
  `;
}

// Divide respetando emojis (grafemas). Usa Intl.Segmenter si está disponible.
function ledGraphemes(str) {
  try {
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      return Array.from(new Intl.Segmenter("es", { granularity: "grapheme" }).segment(str), (s) => s.segment);
    }
  } catch { /* fallback abajo */ }
  return Array.from(str);
}

// Colorea letra por letra con desfase, para el efecto arcoíris que corre.
function ledLetters(msg) {
  return ledGraphemes(msg)
    .map((ch, i) => {
      if (ch === " ") return "&nbsp;";
      const delay = -(i * 0.12).toFixed(2);
      return `<span class="led-ch" style="animation-delay:${delay}s">${escapeHtml(ch)}</span>`;
    })
    .join("");
}

function ledSignHTML(platform, msg) {
  const letters = ledLetters(msg);
  // Velocidad proporcional al largo del texto.
  const dur = Math.max(14, Math.round(msg.length * 0.34));
  return `
    <section class="hero slim led-hero" aria-label="${escapeHtml(platform)}">
      <div class="led-sign">
        <div class="led-marquee" style="--led-dur:${dur}s">
          <div class="led-track">
            <span class="led-text">${letters}</span>
            <span class="led-text" aria-hidden="true">${letters}</span>
          </div>
        </div>
      </div>
    </section>
  `;
}

// Construye el "río" de pellets + palabras que Pac-Man se va comiendo.
function pacStreamInner(msg) {
  const pellet = '<span class="pac-dot" aria-hidden="true"></span>';
  const words = String(msg).trim().split(/\s+/).filter(Boolean);
  const seq = words.map((w) => `<span class="pac-word">${escapeHtml(w)}</span>`).join(pellet);
  const lead = pellet.repeat(6);
  // Fantasmas coloridos que van detrás del texto, como en el arcade.
  const ghosts = ["g-red", "g-pink", "g-cyan", "g-orange"]
    .map((c) => `<span class="pac-ghost ${c}" aria-hidden="true"></span>`)
    .join("");
  return `${lead}${seq}${pellet.repeat(3)}${ghosts}${pellet.repeat(3)}`;
}

function pacHeroHTML(platform, msg) {
  const inner = pacStreamInner(msg);
  // Velocidad proporcional al largo del texto.
  const dur = Math.max(16, Math.round(msg.length * 0.4));
  return `
    <section class="hero slim pac-hero" aria-label="${escapeHtml(platform)}">
      <div class="pac-stage">
        <div class="pac-lane">
          <div class="pac-track" style="--pac-dur:${dur}s">
            <div class="pac-run">${inner}</div>
            <div class="pac-run" aria-hidden="true">${inner}</div>
          </div>
        </div>
        <div class="pac-eater" aria-hidden="true"><span class="pac-body"></span></div>
        <span class="pac-sr">${escapeHtml(msg)}</span>
      </div>
    </section>
  `;
}

// Paleta y sprites pixel-art del hero matamarcianos.
const SHMUP_PAL = {
  s: "#b9c4e0", w: "#ffffff", b: "#2f6bff", c: "#4be0ff", C: "#aef6ff",
  r: "#ff3b3b", o: "#ff7a1a", y: "#ffd23b", p: "#b46bff", g: "#7a5cff", d: "#0a0a1a",
};
// Nave del jugador (mira a la derecha). 'f' = llama (parpadea).
// Caza espacial con alas, franja roja y cabina cian brillante.
const SHMUP_PLAYER = [
  "..rr...........",
  "..bbb..........",
  "...bwwb........",
  "f..swwwwws.....",
  "ff.swwwwwwcCs..",
  "fbwrrwwwwwwcCCw",
  "ff.swwwwwwcCs..",
  "f..swwwwws.....",
  "...bwwb........",
  "..bbb..........",
  "..rr...........",
];
// Invasores pixel-art estilo arcade clásico (cangrejo, calamar, pulpo).
const SHMUP_ENEMIES = [
  [ // cangrejo rojo
    "..r..r..",
    "...rr...",
    ".rrrrrr.",
    "rr.rr.rr",
    "rrrrrrrr",
    ".r.rr.r.",
    "r.r..r.r",
  ],
  [ // calamar morado
    "...pp...",
    "..pppp..",
    ".pppppp.",
    "pp.pp.pp",
    "pppppppp",
    "..g..g..",
    ".g.gg.g.",
  ],
  [ // pulpo cian
    "..cCCc..",
    ".cccccc.",
    "cc.cc.cc",
    "cccccccc",
    "c.cccc.c",
    "c.c..c.c",
    "..c..c..",
  ],
];

function mountShmupHero() {
  const canvas = document.querySelector(".shmup-canvas");
  if (!canvas) return;
  const stage = canvas.parentElement;
  const scoreEl = stage.querySelector(".shmup-score");
  const ctx = canvas.getContext("2d");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let W = 0, H = 0;

  function resize() {
    const r = stage.getBoundingClientRect();
    W = Math.max(320, Math.round(r.width));
    H = Math.max(120, Math.round(r.height));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
  }
  resize();
  const onResize = () => resize();
  window.addEventListener("resize", onResize);

  const rand = (a, b) => a + Math.random() * (b - a);
  // Campo de estrellas en 3 capas (parallax).
  const stars = [];
  for (const L of [{ n: 46, sp: 14, sz: 1, c: "#39406e" }, { n: 30, sp: 30, sz: 2, c: "#8aa0d8" }, { n: 16, sp: 52, sz: 2, c: "#ffffff" }])
    for (let i = 0; i < L.n; i++) stars.push({ x: Math.random() * W, y: Math.random() * H, sp: L.sp, sz: L.sz, c: L.c });

  const player = { x: 0, y: 0, t: rand(0, 10) };
  const bullets = [];
  const enemies = [];
  const booms = [];
  let fireTimer = 0, spawnTimer = 0, score = 0, last = performance.now();

  function unit() { return Math.max(2, Math.round(H / 30)); }

  function drawSprite(grid, cx, cy, u, flame) {
    const rows = grid.length, cols = grid[0].length;
    const ox = Math.round(cx - (cols * u) / 2), oy = Math.round(cy - (rows * u) / 2);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let ch = grid[r][c];
        if (ch === "." || ch === " ") continue;
        if (ch === "f") { if (Math.random() < 0.25) continue; ch = flame; }
        ctx.fillStyle = SHMUP_PAL[ch] || "#fff";
        ctx.fillRect(ox + c * u, oy + r * u, u, u);
      }
    }
  }

  function spawnEnemy(atRight) {
    enemies.push({
      x: atRight ? W + 20 : rand(W * 0.5, W),
      y: rand(H * 0.18, H * 0.82), sp: rand(34, 62),
      t: rand(0, 10), amp: rand(4, 14), kind: Math.floor(rand(0, SHMUP_ENEMIES.length)),
    });
  }
  for (let i = 0; i < 3; i++) spawnEnemy(false);

  function boom(x, y) {
    for (let i = 0; i < 12; i++) {
      const a = rand(0, Math.PI * 2), s = rand(30, 120);
      booms.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: rand(0.3, 0.6), c: Math.random() < 0.5 ? "#ff7a1a" : "#ffd23b" });
    }
  }

  function step(dt) {
    player.t += dt;
    player.x = W * 0.14;
    player.y = H * 0.5 + Math.sin(player.t * 1.6) * (H * 0.12);

    for (const s of stars) { s.x -= s.sp * dt; if (s.x < 0) { s.x = W; s.y = Math.random() * H; } }

    fireTimer -= dt;
    if (fireTimer <= 0) { fireTimer = 0.55; bullets.push({ x: player.x + unit() * 8, y: player.y, sp: 320 }); }
    for (const b of bullets) b.x += b.sp * dt;

    spawnTimer -= dt;
    if (spawnTimer <= 0 && enemies.length < 5) { spawnTimer = rand(0.9, 1.8); spawnEnemy(true); }
    for (const e of enemies) { e.t += dt; e.x -= e.sp * dt; }

    // Colisiones bala-enemigo (caja proporcional al sprite).
    const eu = Math.max(2, Math.round(unit() * 0.85));
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      for (let j = bullets.length - 1; j >= 0; j--) {
        const b = bullets[j];
        if (b.x >= e.x - eu * 4 && b.x <= e.x + eu * 4 && Math.abs(b.y - (e.y + Math.sin(e.t * 3) * e.amp)) < eu * 3.5) {
          boom(e.x, e.y); enemies.splice(i, 1); bullets.splice(j, 1); score += 120; break;
        }
      }
    }
    for (let i = bullets.length - 1; i >= 0; i--) if (bullets[i].x > W + 10) bullets.splice(i, 1);
    for (let i = enemies.length - 1; i >= 0; i--) if (enemies[i].x < -30) enemies.splice(i, 1);
    for (let i = booms.length - 1; i >= 0; i--) {
      const p = booms[i]; p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
      if (p.life <= 0) booms.splice(i, 1);
    }
    score += dt * 90;
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    for (const s of stars) { ctx.fillStyle = s.c; ctx.fillRect(Math.round(s.x), Math.round(s.y), s.sz, s.sz); }
    ctx.fillStyle = "#ffd23b";
    for (const b of bullets) ctx.fillRect(Math.round(b.x), Math.round(b.y) - 1, 8, 3);
    const u = unit();
    const flame = ["o", "y", "r"][Math.floor(Math.random() * 3)];
    for (const e of enemies) drawSprite(SHMUP_ENEMIES[e.kind], e.x, e.y + Math.sin(e.t * 3) * e.amp, Math.max(2, Math.round(u * 0.85)));
    drawSprite(SHMUP_PLAYER, player.x, player.y, u, flame);
    for (const p of booms) { ctx.fillStyle = p.c; ctx.fillRect(Math.round(p.x), Math.round(p.y), u, u); }
    if (scoreEl) scoreEl.textContent = String(Math.floor(score) % 1000000).padStart(6, "0");
  }

  if (reduce) { step(0); draw(); window.removeEventListener("resize", onResize); return; }

  function loop(now) {
    if (!document.body.contains(canvas)) { window.removeEventListener("resize", onResize); return; }
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    step(dt); draw();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

function heroSlimHTML(platform) {
  // Menús con hero arcade matamarcianos (por ahora Ofertas).
  const shmupMsg = SHMUP_HERO.messages && SHMUP_HERO.messages[platform];
  if (shmupMsg) return shmupHeroHTML(platform, shmupMsg);

  // Menús con hero arcade Pac-Man (por ahora Nintendo Switch).
  const pacMsg = PAC_HERO.messages && PAC_HERO.messages[platform];
  if (pacMsg) return pacHeroHTML(platform, pacMsg);

  // Menús con letrero LED pasamensajes (por ahora solo Xbox).
  const ledMsg = LED_HERO.messages && LED_HERO.messages[platform];
  if (ledMsg) return ledSignHTML(platform, ledMsg);

  // Hero normal: nombre sobre degradado; video en PS4/PS5. En pantallas
  // angostas va la versión chica (-m.mp4): un celular no necesita 1920 px.
  const isPs4 = platform === 'PS4';
  const isPs5 = platform === 'PS5';
  const hasVideo = isPs4 || isPs5;
  const extraClass = isPs4 ? ' hero--ps4' : isPs5 ? ' hero--ps5' : '';
  const videoHTML = isPs4
    ? '<video class="ps4-arcade-video" autoplay muted loop playsinline preload="metadata"><source src="/ps4-banner-m.mp4?v=20261109" type="video/mp4" media="(max-width: 760px)"><source src="/ps4-banner.mp4?v=20261109" type="video/mp4"></video>'
    : isPs5
      ? '<video class="ps5-banner-video" autoplay muted loop playsinline preload="metadata"><source src="/ps5-banner-m.mp4?v=20261109" type="video/mp4" media="(max-width: 760px)"><source src="/ps5-banner.mp4?v=20261109" type="video/mp4"></video>'
      : '';
  return `
    <section class="hero slim${extraClass}">
      ${hasVideo ? '' : '<div class="hero-glow"></div>'}
      ${videoHTML}
      <div class="container hero-inner"${hasVideo ? ' style="display:none"' : ''}>
        <h1 class="slim-title">${escapeHtml(platform)}</h1>
      </div>
    </section>
  `;
}

function mountArcadeCanvas() {
  const canvas = document.getElementById('ps4-arcade-canvas');
  if (!canvas) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // Fallback estático
    canvas.style.background = 'linear-gradient(180deg,#030318 0%,#1a0640 60%,#3a0a6a 100%)';
    return;
  }
  const ctx = canvas.getContext('2d');
  const H = 170;
  let W = 0;
  function resize() { W = canvas.width = canvas.offsetWidth || 1280; canvas.height = H; }
  resize();
  const onResize = () => resize();
  window.addEventListener('resize', onResize);

  const imgDragon = new Image(), imgKnight = new Image();
  imgDragon.src = '/dragon.webp?v=20260608a';
  imgKnight.src = '/knight.webp?v=20260608a';

  let t = 0, cloudOff = 0;
  let fire = [], embers = [];

  const HUD_H   = () => Math.round(H * 0.22);
  const GROUND  = () => Math.round(H * 0.84);
  const KNT_X   = () => Math.round(W * 0.27);
  const DRG_X   = () => Math.round(W * 0.66);
  const KNT_H   = () => Math.round((H - HUD_H()) * 0.85);
  const DRG_H   = () => Math.round((H - HUD_H()) * 0.92);
  const MOUTH_X = () => DRG_X() - DRG_H() * 0.42;
  const MOUTH_Y = () => GROUND() - DRG_H() * 0.52;

  // ---- BG ----
  function drawBg() {
    // sky gradient
    const sky = ctx.createLinearGradient(0, HUD_H(), 0, H);
    sky.addColorStop(0,   '#030318');
    sky.addColorStop(0.25,'#0d0830');
    sky.addColorStop(0.55,'#1a0640');
    sky.addColorStop(0.80,'#2d0858');
    sky.addColorStop(1,   '#3a0a6a');
    ctx.fillStyle = sky; ctx.fillRect(0, HUD_H(), W, H - HUD_H());

    // far mountains
    ctx.fillStyle = '#160432';
    ctx.beginPath(); ctx.moveTo(0, GROUND() - 8);
    const step = W / 18;
    const peaks = [0.22,0.15,0.28,0.12,0.24,0.17,0.30,0.10,0.25,0.18,0.20,0.27,0.14,0.22,0.19,0.26,0.13,0.23,0.21];
    for (let i = 0; i <= 18; i++) {
      const px = i * step;
      const py = GROUND() - (H - HUD_H()) * (peaks[i % peaks.length] || 0.20);
      ctx.lineTo(px, py);
    }
    ctx.lineTo(W, GROUND() - 8); ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.fill();

    // ground strip
    ctx.fillStyle = '#0a0418';
    ctx.fillRect(0, GROUND(), W, H - GROUND());

    // pixel clouds
    cloudOff += 0.18;
    [[0.08,0.10,70],[0.32,0.07,52],[0.74,0.13,60]].forEach(([rx,ry,w]) => {
      const cx = ((rx * W + cloudOff * 18) % (W + 80)) - 60;
      const cy = HUD_H() + (ry * (H - HUD_H()));
      ctx.fillStyle = '#280650';
      ctx.fillRect(cx,      cy+6,  w,    7);
      ctx.fillRect(cx+8,    cy,    w-14, 7);
      ctx.fillRect(cx+18,   cy-7,  w-30, 7);
    });

    // castle (right)
    drawCastle(W * 0.89, GROUND());
    // cactus (left)
    drawCactus(W * 0.06, GROUND());

    // horizon glow
    const hg = ctx.createLinearGradient(0, GROUND()-20, 0, GROUND()+4);
    hg.addColorStop(0, 'rgba(140,0,220,0.18)');
    hg.addColorStop(1, 'rgba(140,0,220,0)');
    ctx.fillStyle = hg; ctx.fillRect(0, GROUND()-20, W, 24);

    // scanlines
    for (let y = HUD_H(); y < H; y += 4) {
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(0, y, W, 2);
    }
  }

  function drawCastle(x, gy) {
    const s = H / 220;
    ctx.fillStyle = '#160432';
    ctx.fillRect(x-20*s, gy-40*s, 40*s, 40*s);
    ctx.fillRect(x-27*s, gy-58*s, 15*s, 58*s);
    ctx.fillRect(x+13*s, gy-48*s, 14*s, 48*s);
    for (let i=0;i<3;i++) ctx.fillRect(x-27*s+i*6*s, gy-64*s, 4*s, 8*s);
    for (let i=0;i<3;i++) ctx.fillRect(x+13*s+i*5*s, gy-54*s, 3*s, 7*s);
    ctx.fillStyle = '#ff8800'; ctx.fillRect(x-4*s, gy-30*s, 6*s, 8*s);
    ctx.fillStyle = '#dd00cc';
    ctx.fillRect(x-25*s, gy-76*s, 2*s, 18*s);
    ctx.fillRect(x-23*s, gy-76*s, 10*s, 6*s);
  }

  function drawCactus(x, gy) {
    const s = H / 220;
    ctx.fillStyle = '#0a0418';
    ctx.fillRect(x-3*s, gy-42*s, 6*s, 42*s);
    ctx.fillRect(x-14*s, gy-22*s, 14*s, 5*s);
    ctx.fillRect(x-14*s, gy-32*s, 5*s, 12*s);
    ctx.fillRect(x+3*s,  gy-26*s, 12*s, 5*s);
    ctx.fillRect(x+11*s, gy-36*s, 5*s, 12*s);
  }

  // ---- HUD ----
  function drawHUD() {
    ctx.fillStyle = 'rgba(0,0,15,0.82)';
    ctx.fillRect(0, 0, W, HUD_H());
    ctx.fillStyle = 'rgba(120,0,200,0.4)';
    ctx.fillRect(0, HUD_H()-1, W, 1);

    const fs  = Math.max(9, Math.min(15, W * 0.012));
    const cy  = HUD_H() * 0.52;
    ctx.font  = `bold ${fs}px 'Courier New', monospace`;
    ctx.textBaseline = 'middle';

    // 1UP + score
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ff44ff'; ctx.fillText('1UP', W*0.02, cy);
    ctx.fillStyle = '#ffffff'; ctx.fillText('000850', W*0.068, cy);

    // mini icons (knight + shield)
    drawHudIcons(W*0.17, cy, fs);

    // hearts
    drawHearts(W*0.24, cy, fs);

    // HI-SCORE
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffaa00'; ctx.fillText('HI-SCORE', W*0.5, cy);
    ctx.fillStyle = '#ffffff'; ctx.fillText('025000', W*0.622, cy);

    // INSERT COIN blinking
    if (Math.floor(t / 28) % 2 === 0) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#00ff55'; ctx.fillText('INSERT COIN', W*0.985, cy);
    }
  }

  function drawHudIcons(x, cy, fs) {
    const p = Math.max(2, Math.round(fs * 0.55));
    // knight silhouette
    ctx.fillStyle = '#44aaff';
    ctx.fillRect(x,       cy-p*2.5, p*2, p*2);    // head
    ctx.fillRect(x-p,     cy-p*0.5, p*4, p*2);    // body
    ctx.fillRect(x+p*1.5, cy-p*5,   p,   p*4);    // sword up
    // shield
    ctx.fillStyle = '#ff44ff';
    ctx.fillRect(x+p*5,   cy-p*2.5, p*3, p*4.5);
    ctx.fillStyle = '#fff';
    ctx.fillRect(x+p*5+1, cy-p*1.8, 1,   p*2.5);
    ctx.fillRect(x+p*5+1, cy-p*1.8, p*2, 1);
  }

  function drawHearts(x, cy, fs) {
    const s = Math.max(7, fs * 0.75);
    [true,true,true,false,false,false].forEach((full, i) => {
      ctx.fillStyle = full ? '#ff2244' : '#441122';
      const hx = x + i * s * 1.35;
      ctx.fillRect(hx-s*.3, cy-s*.35, s*.3, s*.35);
      ctx.fillRect(hx,      cy-s*.35, s*.3, s*.35);
      ctx.fillRect(hx-s*.45,cy-s*.02, s*.9, s*.35);
      ctx.beginPath();
      ctx.moveTo(hx-s*.45, cy+s*.33);
      ctx.lineTo(hx+s*.45, cy+s*.33);
      ctx.lineTo(hx, cy+s*.72);
      ctx.closePath(); ctx.fill();
    });
  }

  // ---- FIRE ----
  function spawnFire() {
    const mx = MOUTH_X(), my = MOUTH_Y();
    const tx = KNT_X() + KNT_H()*0.1, ty = GROUND() - KNT_H()*0.45;
    const ang = Math.atan2(ty - my, tx - mx);
    for (let i = 0; i < 4; i++) {
      const spd = 4 + Math.random() * 4;
      const spread = (Math.random()-0.5) * 0.4;
      fire.push({
        x: mx, y: my,
        vx: Math.cos(ang+spread) * spd,
        vy: Math.sin(ang+spread) * spd,
        life: 1, r: 10+Math.random()*12,
        hot: Math.random() > 0.45
      });
    }
    if (fire.length > 120) fire.splice(0, 4);
  }

  function spawnEmbers() {
    const mx = MOUTH_X(), my = MOUTH_Y();
    if (Math.random() < 0.4) {
      embers.push({
        x: mx + (Math.random()-0.5)*20,
        y: my + (Math.random()-0.5)*10,
        vx: -(1+Math.random()*2),
        vy: (Math.random()-0.5)*1.5 - 0.5,
        life: 1, r: 2+Math.random()*3
      });
    }
    if (embers.length > 40) embers.splice(0,1);
  }

  function updateFire() {
    fire.forEach(p => { p.x+=p.vx; p.y+=p.vy; p.vy+=0.08; p.vx*=0.98; p.life-=0.032; p.r*=0.976; });
    fire = fire.filter(p => p.life > 0 && p.r > 0.5);
    embers.forEach(p => { p.x+=p.vx; p.y+=p.vy; p.vy-=0.04; p.life-=0.04; });
    embers = embers.filter(p => p.life > 0);
  }

  function drawFire() {
    fire.forEach(p => {
      ctx.save(); ctx.globalAlpha = p.life * 0.92;
      const g = ctx.createRadialGradient(p.x,p.y,0,p.x,p.y,p.r);
      if (p.hot) {
        g.addColorStop(0, 'rgba(255,255,180,1)');
        g.addColorStop(0.3,'rgba(255,210,0,0.9)');
        g.addColorStop(0.65,'rgba(255,80,0,0.5)');
        g.addColorStop(1, 'rgba(180,0,0,0)');
      } else {
        g.addColorStop(0, 'rgba(255,130,0,1)');
        g.addColorStop(0.5,'rgba(255,30,0,0.6)');
        g.addColorStop(1, 'rgba(150,0,0,0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x,p.y,p.r,0,Math.PI*2); ctx.fill();
      ctx.restore();
    });
    embers.forEach(p => {
      ctx.save(); ctx.globalAlpha = p.life;
      ctx.fillStyle = p.life > 0.5 ? '#ffdd00' : '#ff6600';
      ctx.fillRect(Math.round(p.x), Math.round(p.y), Math.round(p.r), Math.round(p.r));
      ctx.restore();
    });
  }

  // ---- SPRITES ----
  function drawKnight() {
    const kh = KNT_H(), kw = kh * 0.70;
    const x = KNT_X(), gy = GROUND();
    const bob = Math.sin(t*0.10)*2;
    if (imgKnight.complete && imgKnight.naturalWidth) {
      ctx.save();
      ctx.translate(x, gy - kh*0.5 + kh*0.10 + bob);
      // blue sword glow
      ctx.shadowColor = '#00bbff'; ctx.shadowBlur = 16;
      ctx.drawImage(imgKnight, -kw/2, -kh/2, kw, kh);
      ctx.restore();
    }
  }

  function drawDragon() {
    const dh = DRG_H(), dw = dh * 1.15;
    const x = DRG_X(), gy = GROUND();
    const bob = Math.sin(t*0.08)*3;
    if (imgDragon.complete && imgDragon.naturalWidth) {
      ctx.save();
      ctx.translate(x, gy - dh*0.46 + bob);
      ctx.shadowColor = 'rgba(200,0,0,0.4)'; ctx.shadowBlur = 10;
      ctx.drawImage(imgDragon, -dw/2, -dh/2, dw, dh);
      ctx.restore();
    }
  }

  // ---- LOOP ----
  function frame() {
    t++;
    ctx.clearRect(0, 0, W, H);
    drawBg();
    spawnFire();
    spawnEmbers();
    updateFire();
    drawFire();
    drawKnight();
    drawDragon();
    drawHUD();
  }

  let animId = null;
  const obs = new IntersectionObserver(entries => {
    if (entries[0].isIntersecting) { if (!animId) loop(); }
    else { if (animId) { cancelAnimationFrame(animId); animId = null; } }
  }, { threshold: 0.1 });
  obs.observe(canvas);

  function loop() {
    if (!document.contains(canvas)) {
      obs.disconnect(); window.removeEventListener('resize', onResize); return;
    }
    frame();
    animId = requestAnimationFrame(loop);
  }
}

function howToHTML() {
  return `
    <section class="how-to">
      <div class="container">
        <div class="section-title centered">
          <h2>¿Cómo comprar?</h2>
          <p>En 4 pasos simples ya estás jugando tu juego favorito.</p>
        </div>
        <div class="steps-grid">
          <div class="step-card">
            <div class="step-num">1</div>
            <h3>Elegí tus juegos</h3>
            <p>Buscá en el catálogo PS5, PS4, Xbox o Switch. Agregá al carrito en Principal o Secundaria.</p>
          </div>
          <div class="step-card">
            <div class="step-num">2</div>
            <h3>Enviá tu pedido</h3>
            <p>Click en "Enviar pedido por WhatsApp" y nos llega tu lista completa con un click.</p>
          </div>
          <div class="step-card">
            <div class="step-num">3</div>
            <h3>Pagás SINPE o transferencia</h3>
            <p>Te confirmamos disponibilidad y te pasamos los datos. Pago seguro 100% costarricense.</p>
          </div>
          <div class="step-card">
            <div class="step-num">4</div>
            <h3>Recibís tu cuenta</h3>
            <p>Si está en stock, en menos de 10 minutos recibís el correo, contraseña y guía de instalación por WhatsApp (lunes a sábado, 8am a 8pm).</p>
          </div>
        </div>
        <div class="cta-row">
          <a class="cta" href="/como-comprar">Ver guía completa de compra e instalación &rarr;</a>
        </div>
      </div>
    </section>
  `;
}

function toolbarHTML(showPlatformFilters = true) {
  return `
    <div class="toolbar">
      <input id="search" type="search" placeholder="Buscar juego..." autocomplete="off" list="search-suggestions">
      <datalist id="search-suggestions"></datalist>
      ${showPlatformFilters ? `
        <div class="filters">
          <button class="filter active" data-platform="all">Todos</button>
          <button class="filter" data-platform="PS5">PS5</button>
          <button class="filter" data-platform="PS4">PS4</button>
          <button class="filter" data-platform="Xbox">Xbox</button>
          <button class="filter" data-sale="true">En oferta</button>
          <button class="filter active" data-aaa="true" title="Filtrar indies y juegos baratos">Solo AAA</button>
        </div>
      ` : `
        <div class="filters">
          <button class="filter active" data-platform="all">Todos</button>
          <button class="filter" data-sale="true">En oferta</button>
          <button class="filter active" data-aaa="true" title="Filtrar indies y juegos baratos">Solo AAA</button>
        </div>
      `}
      <select id="sort-select" class="sort-select" aria-label="Ordenar por">
        <option value="">Ordenar por...</option>
        <option value="discount-desc">Mayor descuento</option>
        <option value="price-asc">Precio: menor a mayor</option>
        <option value="price-desc">Precio: mayor a menor</option>
        <option value="alpha-asc">Nombre A–Z</option>
      </select>
    </div>
  `;
}

// ============================================================
// Grid + filtros + paginación
// ============================================================
const localFilters = { platform: "all", sale: false, q: "", aaaOnly: true, genre: null, sort: "" };
let localList = [];
let currentPage = 1;
let currentRouteBase = "/";

function mountToolbar(baseList, page = 1, routeBase = "/", aaaDefault = true, opts = {}) {
  localFilters.platform = "all";
  localFilters.sale = false;
  localFilters.q = "";
  localFilters.aaaOnly = aaaDefault;
  localFilters.genre = null;
  localFilters.sort = "";
  localList = baseList || allGames;
  currentPage = page;
  currentRouteBase = routeBase;

  // Autocompletado: alimentar el datalist con los títulos del listado actual
  const datalist = document.getElementById("search-suggestions");
  if (datalist) {
    const titles = (localList || []).slice(0, 200).map(g => g.title);
    datalist.innerHTML = titles.map(t => `<option value="${escapeAttr(t)}">`).join("");
  }

  const sortSel = document.getElementById("sort-select");
  if (sortSel) {
    sortSel.addEventListener("change", () => {
      localFilters.sort = sortSel.value;
      currentPage = 1;
      applyFilters();
    });
  }

  const search = document.getElementById("search");
  if (search && opts.searchTerm != null) {
    // Página de resultados: el cuadro busca en todo el catálogo y actualiza
    // el título, la dirección (sin sumar al historial) y el cuadro de arriba.
    search.value = opts.searchTerm;
    let debounce;
    search.addEventListener("input", (e) => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        const term = e.target.value.trim();
        if (!term) return;
        localList = searchCatalog(term);
        currentPage = 1;
        currentRouteBase = `/buscar/${encodeURIComponent(term)}`;
        history.replaceState(history.state, "", currentRouteBase);
        setPageMeta(`Búsqueda: ${term} | Rey Midas Digitales`);
        const title = document.getElementById("busquedaTitle");
        if (title) title.innerHTML = busquedaTitleHTML(term, localList.length);
        const hero = app.querySelector(".hero.slim .slim-title");
        if (hero) hero.textContent = `Resultados para "${term}"`;
        syncTopSearch(term);
        applyFilters();
      }, 200);
    });
    search.addEventListener("keydown", (e) => { if (e.key === "Enter") search.blur(); });
  } else if (search) {
    let debounce;
    search.addEventListener("input", (e) => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        localFilters.q = e.target.value.trim();
        currentPage = 1;
        applyFilters();
      }, 150);
    });
  }
  document.querySelectorAll(".filter").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.sale) {
        localFilters.sale = !localFilters.sale;
        btn.classList.toggle("active");
      } else if (btn.dataset.aaa) {
        localFilters.aaaOnly = !localFilters.aaaOnly;
        btn.classList.toggle("active", localFilters.aaaOnly);
        btn.textContent = localFilters.aaaOnly ? "Solo AAA" : "Ver todos";
      } else if (btn.dataset.platform) {
        localFilters.platform = btn.dataset.platform;
        document.querySelectorAll(".filter[data-platform]").forEach(b =>
          b.classList.toggle("active", b === btn)
        );
      }
      currentPage = 1;
      applyFilters();
    });
  });
  document.querySelectorAll(".cat-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      localFilters.genre = chip.dataset.genre || null;
      document.querySelectorAll(".cat-chip").forEach(c => c.classList.toggle("active", c === chip));
      currentPage = 1;
      applyFilters();
    });
  });
  const aaaBtn = document.querySelector(".filter[data-aaa]");
  if (aaaBtn) {
    aaaBtn.classList.toggle("active", localFilters.aaaOnly);
    aaaBtn.textContent = localFilters.aaaOnly ? "Solo AAA" : "Ver todos";
  }
  applyFilters();
}

function applyFilters() {
  let list = localList;
  if (localFilters.platform !== "all") {
    list = list.filter(g => g.platform.includes(localFilters.platform));
  }
  if (localFilters.sale) list = list.filter(g => g.onSale);
  if (localFilters.genre) {
    list = list.filter(g => Array.isArray(g.genres) && g.genres.includes(localFilters.genre));
  }
  if (localFilters.aaaOnly) list = list.filter(isAAA);
  if (localFilters.q) {
    const compiled = compileSearch(localFilters.q);
    const genreHit = g => Array.isArray(g.genres) && g.genres.some(x => normalizeSearch(x).includes(normalizeSearch(localFilters.q)));
    list = list.filter(g => gameMatchesQuery(g, compiled) || genreHit(g));
  }
  // Ordenamiento manual (sort selector) tiene prioridad sobre el orden por defecto
  if (localFilters.sort) {
    list = list.slice().sort((a, b) => {
      if (localFilters.sort === "discount-desc") {
        return (b.discount || 0) - (a.discount || 0);
      }
      if (localFilters.sort === "price-asc") {
        const pa = a._manualPrices ? a.priceCRC_principal : (principalCRC(a.priceUSD, a.platform) || Infinity);
        const pb = b._manualPrices ? b.priceCRC_principal : (principalCRC(b.priceUSD, b.platform) || Infinity);
        return pa - pb;
      }
      if (localFilters.sort === "price-desc") {
        const pa = a._manualPrices ? a.priceCRC_principal : (principalCRC(a.priceUSD, a.platform) || 0);
        const pb = b._manualPrices ? b.priceCRC_principal : (principalCRC(b.priceUSD, b.platform) || 0);
        return pb - pa;
      }
      if (localFilters.sort === "alpha-asc") {
        return String(a.title).localeCompare(String(b.title), "es");
      }
      return 0;
    });
  } else {
    // En páginas de plataforma: títulos prioritarios primero, luego AAA, indie al final.
    // En otras páginas (home, búsqueda): solo indie al final cuando se ven todos.
    const onPlatformPage = /\/plataforma\//.test(window.location.pathname);
    if (onPlatformPage) {
      list = list.slice().sort((a, b) => {
        const pa = priorityScore(a), pb = priorityScore(b);
        if (pa !== pb) return pa - pb;
        return (isAAA(a) ? 0 : 1) - (isAAA(b) ? 0 : 1);
      });
    } else if (!localFilters.aaaOnly) {
      list = list.slice().sort((a, b) => (isAAA(a) ? 0 : 1) - (isAAA(b) ? 0 : 1));
    }
  }
  renderGrid(list);
  renderPagination(list.length);
  scheduleAAAEnrichForVisible(localList);
}

function paginate(list) {
  const start = (currentPage - 1) * CONFIG.perPage;
  return list.slice(start, start + CONFIG.perPage);
}

function skeletonCardHTML() {
  return `
    <div class="card-skeleton">
      <div class="skel-image"></div>
      <div class="skel-body">
        <div class="skel-line skel-title"></div>
        <div class="skel-line skel-line-2"></div>
        <div class="skel-price-rows">
          <div class="skel-line skel-price"></div>
          <div class="skel-line skel-price"></div>
        </div>
      </div>
    </div>
  `;
}

function renderGrid(list) {
  const grid = document.getElementById("grid");
  if (!grid) return;
  if (!loaded) {
    grid.innerHTML = Array.from({ length: 12 }, () => skeletonCardHTML()).join("");
    return;
  }
  if (loadError) {
    grid.innerHTML = `<div class="status error">Error: ${escapeHtml(loadError)}</div>`;
    return;
  }
  if (!list.length) {
    grid.innerHTML = `<div class="status">No hay juegos que coincidan.</div>`;
    return;
  }
  const page = paginate(list);
  grid.innerHTML = page.map(cardHTML).join("");
}

function renderPagination(total) {
  const el = document.getElementById("pagination");
  if (!el) return;
  const pages = Math.max(1, Math.ceil(total / CONFIG.perPage));
  if (pages <= 1) { el.innerHTML = ""; return; }

  const items = pageRange(currentPage, pages);
  el.innerHTML = `
    <button class="page-btn" data-page="${currentPage - 1}" ${currentPage === 1 ? "disabled" : ""}>‹ Anterior</button>
    ${items.map(it => it === "..."
      ? `<span class="page-ellipsis">…</span>`
      : `<button class="page-btn ${it === currentPage ? "active" : ""}" data-page="${it}">${it}</button>`
    ).join("")}
    <button class="page-btn" data-page="${currentPage + 1}" ${currentPage === pages ? "disabled" : ""}>Siguiente ›</button>
  `;
  el.querySelectorAll("[data-page]").forEach(btn => {
    btn.addEventListener("click", () => {
      const p = parseInt(btn.dataset.page, 10);
      if (!p || p < 1 || p > pages) return;
      goToPage(p);
    });
  });
}

function pageRange(current, total) {
  const out = [];
  const window_ = 1;
  for (let i = 1; i <= total; i++) {
    if (i === 1 || i === total || (i >= current - window_ && i <= current + window_)) {
      out.push(i);
    } else if (out[out.length - 1] !== "...") {
      out.push("...");
    }
  }
  return out;
}

function goToPage(p) {
  currentPage = p;
  const base = currentRouteBase === "/" ? "" : currentRouteBase;
  const newPath = p === 1 ? (base || "/") : `${base}/p/${p}`;
  if (location.pathname !== newPath) history.replaceState(null, "", newPath);
  applyFilters();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// Chips de generación de consola (solo Xbox). El catálogo Xbox taggea cada
// juego con las generaciones que soporta ("Xbox One", "Xbox Series X|S") según
// el filtro de plataforma de Microsoft. Si el array viene vacío, no mostramos
// nada (generación desconocida).
function consolesHTML(g) {
  if (!Array.isArray(g.consoles) || !g.consoles.length) return "";
  return `<div class="card-consoles">${g.consoles
    .map(c => `<span class="console-chip">${escapeHtml(c)}</span>`)
    .join("")}</div>`;
}

function cardHTML(g) {
  const principal = g._manualPrices ? g.priceCRC_principal : principalCRC(g.priceUSD, g.platform);
  const secundaria = g._manualPrices ? g.priceCRC_secundaria : secundariaCRC(g.priceUSD, g.platform);
  const img = g.imageUrl
    ? `<img src="${escapeAttr(g.imageUrl)}" alt="${escapeAttr(g.title)}" loading="lazy" decoding="async">`
    : `${placeholderHTML()}`;
  return `
    <a class="card" href="/producto/${encodeURIComponent(g.id)}">
      <div class="card-image">
        ${img}
        ${g.onSale && g.discount ? `<span class="badge-sale">-${g.discount}%</span>` : ""}
        ${g.comingSoon ? `<span class="badge-preventa">Preventa</span>` : ""}
        <span class="badge-platform">${escapeHtml(g.platform)}</span>
        ${shareButtonHTML(g, principal, "card-share-btn")}
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(g.title)}</div>
        ${consolesHTML(g)}
        <div class="price-rows">
          ${principal != null ? `
            <div class="price-row">
              <span class="price-tag">Principal</span>
              <span class="price-value">${formatCRC(principal)}</span>
            </div>
          ` : ""}
          ${secundaria != null ? `
            <div class="price-row secundaria">
              <span class="price-tag">Secundaria</span>
              <span class="price-value">${formatCRC(secundaria)}</span>
            </div>
          ` : ""}
        </div>
      </div>
    </a>
  `;
}

const PLANTILLAS_AVISO = [
  { nombre: "🏆 Ranking", icono: "🏆", titulo: "¡Arrancó el ranking de embajadores!", cuerpo: "Compartí tu enlace e invitá a tus amigos: cada visita, registro y compra suma puntos. Los 3 primeros del mes ganan un bundle, un juego de Entrega inmediata y 1 mes de TV (cada premio pide puntos y ventas a tus invitados: mirá los requisitos en el ranking).", enlace: "/ranking", boton: "Ver el ranking" },
  { nombre: "⚡ Entrega inmediata", icono: "⚡", titulo: "Juegos con entrega inmediata", cuerpo: "Tenemos cupos listos para entregarte hoy mismo. Mirá cuáles hay disponibles antes de que se acaben.", enlace: "/entrega-inmediata", boton: "Ver disponibles" },
  { nombre: "🔥 Ofertas", icono: "🔥", titulo: "Nuevas ofertas esta semana", cuerpo: "Bajaron de precio varios juegos de PS5 y PS4. Aprovechá mientras duran.", enlace: "/ofertas", boton: "Ver ofertas" },
  { nombre: "🪙 Cofre de Oro", icono: "🪙", titulo: "Tu Cofre de Oro", cuerpo: "Cada compra suma una moneda. Con 7 monedas canjeás un juego gratis del listado especial.", enlace: "/cofre", boton: "Ver el Cofre" },
];

async function loadAdminAvisos() {
  const form = document.getElementById("avisoForm");
  const box = document.getElementById("adminAvisos");
  if (!form || !box) return;
  if (!form.dataset.listo) {
    form.dataset.listo = "1";
    const pl = document.getElementById("avisosPlantillas");
    pl.innerHTML = `<span class="field-hint">Plantillas:</span> ` + PLANTILLAS_AVISO.map((p, i) => `<button type="button" class="pc-btn" data-plantilla="${i}">${escapeHtml(p.nombre)}</button>`).join(" ");
    pl.querySelectorAll("[data-plantilla]").forEach(b => b.addEventListener("click", () => {
      const p = PLANTILLAS_AVISO[+b.dataset.plantilla];
      for (const k of ["icono", "titulo", "cuerpo", "enlace", "boton"]) form.elements[k].value = p[k];
      form.elements.titulo.focus();
    }));
    form.elements.para.addEventListener("change", () => { form.querySelector(".aviso-form-rm").hidden = form.elements.para.value !== "rm"; });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const st = document.getElementById("avisoStatus");
      const f = form.elements;
      const para = f.para.value === "rm" ? `al cliente ${f.rm.value.trim() || "(sin RM)"}` : "a TODOS los clientes";
      if (!confirm(`¿Publicar "${f.titulo.value.trim()}" ${para}?`)) return;
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true; st.textContent = "Publicando…"; st.className = "form-status";
      try {
        await apiPost("/api/avisos", { action: "crear", icono: f.icono.value, titulo: f.titulo.value, cuerpo: f.cuerpo.value, enlace: f.enlace.value, boton: f.boton.value, rm: f.para.value === "rm" ? f.rm.value : "", dias: f.dias.value });
        st.textContent = "✅ Publicado"; st.className = "form-status ok";
        form.reset(); form.querySelector(".aviso-form-rm").hidden = true;
        loadAdminAvisos();
      } catch (err) {
        st.textContent = err.message; st.className = "form-status error";
      } finally { btn.disabled = false; }
    });
  }
  box.innerHTML = "Cargando…";
  try {
    const { avisos } = await apiPost("/api/avisos", { action: "admin" });
    if (!avisos.length) { box.innerHTML = `<p class="field-hint">Todavía no publicaste avisos.</p>`; return; }
    const ahora = Date.now();
    box.innerHTML = avisos.map(a => {
      const vencido = a.expira && Date.parse(a.expira) < ahora;
      const estado = !a.activo ? "Quitado" : vencido ? "Vencido" : a.expira ? `Hasta el ${new Date(a.expira).toLocaleDateString("es-CR")}` : "Activo";
      const para = a.user_id ? `Para ${escapeHtml(a.app_users?.full_name || "")} (${escapeHtml(fmtClientId(a.app_users?.customer_number))})` : "Para todos";
      return `
        <div class="aviso-admin${!a.activo || vencido ? " aviso-admin--off" : ""}">
          <div><b>${escapeHtml(a.icono || "📣")} ${escapeHtml(a.titulo)}</b><br>
            <small>${new Date(a.created_at).toLocaleString("es-CR")} · ${para} · ${estado}${a.enlace ? ` · ${escapeHtml(a.enlace)}` : ""}</small></div>
          ${a.activo && !vencido ? `<button type="button" class="pc-btn" data-quitar-aviso="${escapeAttr(a.id)}">Quitar</button>` : ""}
        </div>`;
    }).join("");
    box.querySelectorAll("[data-quitar-aviso]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("¿Quitar este aviso del buzón de los clientes?")) return;
      try { await apiPost("/api/avisos", { action: "quitar", id: b.dataset.quitarAviso }); showToast("Aviso quitado"); loadAdminAvisos(); }
      catch (err) { showToast(err.message); }
    }));
  } catch (err) {
    box.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// ============================================================
// Toast
// ============================================================
function showToast(text, type = "success") {
  let t = document.getElementById("toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    t.className = "toast";
    document.body.appendChild(t);
  }
  const icons = {
    success: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    error: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
    info: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
  };
  t.className = `toast toast-${type}`;
  t.innerHTML = `<span class="toast-icon">${icons[type] || icons.info}</span><span class="toast-text">${escapeHtml(text)}</span>`;
  // forzar reflow para reiniciar animación si ya estaba visible
  void t.offsetWidth;
  t.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.remove("show"), 2600);
}

// ============================================================
// Helpers
// ============================================================
function roundTo500(n) {
  return Math.round(n / 500) * 500;
}
function interpolateCRC(usd, colIdx) {
  const tbl = CONFIG.pricing.table;
  if (!usd || usd <= 0) return 0;
  const col = (row) => row[colIdx + 1]; // row[0]=usd, then 4 price columns
  if (usd <= tbl[0][0]) {
    const t = (usd - tbl[0][0]) / (tbl[1][0] - tbl[0][0]);
    return Math.max(0, roundTo500(col(tbl[0]) + t * (col(tbl[1]) - col(tbl[0]))));
  }
  const last = tbl.length - 1;
  if (usd >= tbl[last][0]) {
    const t = (usd - tbl[last - 1][0]) / (tbl[last][0] - tbl[last - 1][0]);
    return roundTo500(col(tbl[last - 1]) + t * (col(tbl[last]) - col(tbl[last - 1])));
  }
  for (let i = 0; i < tbl.length - 1; i++) {
    if (usd >= tbl[i][0] && usd <= tbl[i + 1][0]) {
      const t = (usd - tbl[i][0]) / (tbl[i + 1][0] - tbl[i][0]);
      return roundTo500(col(tbl[i]) + t * (col(tbl[i + 1]) - col(tbl[i])));
    }
  }
  return 0;
}
function withMinCRC(price, usd) {
  // Solo aplica el piso a juegos con precio real; usd<=0 = "sin precio".
  if (!usd || usd <= 0) return price;
  return Math.max(price, CONFIG.pricing.minCRC);
}
function ps5OnlyFloorCRC(usd, platform, pct) {
  // Piso para juegos SOLO PS5 (máx. 3 ventas: 2 principales + 1 secundaria):
  // % de la inversión real (precio PSN con impuestos). Cross-gen ("PS5/PS4") no aplica.
  if (String(platform).trim() !== "PS5" || !usd || usd <= 0) return 0;
  const { taxFactor } = CONFIG.pricing.ps5Only;
  return roundTo500(usd * CONFIG.pricing.exchangeRate * taxFactor * pct);
}
function xboxFloorCRC(usd, platform, pct) {
  if (!/Xbox/i.test(String(platform)) || !usd || usd <= 0) return 0;
  return roundTo500(usd * CONFIG.pricing.exchangeRate * CONFIG.pricing.xbox.taxFactor * pct);
}
function officialCapCRC(usd, platform) {
  // Tope para la cuenta principal PlayStation: siempre por debajo del precio
  // oficial vigente en playstation.com. Xbox/Switch no aplican (otro costo base).
  if (!/PS/i.test(platform) || !usd || usd <= 0) return Infinity;
  const cfg = CONFIG.pricing.underOficial;
  const oficial = usd * CONFIG.pricing.exchangeRate;
  const rebaja = oficial >= cfg.highCRC ? cfg.highRebaja
    : oficial >= cfg.midCRC ? cfg.midRebaja
    : Math.max(roundTo500(oficial * cfg.cheapPct), 500);
  return Math.max(roundTo500(oficial) - rebaja, 0);
}
function principalCRC(usd, platform = "") {
  const base = /PS|Xbox/i.test(platform)
    ? interpolateCRC(usd, 0)
    : Math.round(usd * CONFIG.pricing.exchangeRate * CONFIG.pricing.principalMarkup);
  const floor = Math.max(ps5OnlyFloorCRC(usd, platform, CONFIG.pricing.ps5Only.principalPct),
    xboxFloorCRC(usd, platform, CONFIG.pricing.xbox.principalPct));
  const cap = officialCapCRC(usd, platform);
  return withMinCRC(Math.min(Math.max(base, floor), cap), usd);
}
function secundariaCRC(usd, platform = "") {
  const base = /PS|Xbox/i.test(platform)
    ? interpolateCRC(usd, 1)
    : Math.round(usd * CONFIG.pricing.exchangeRate * CONFIG.pricing.secundariaMarkup);
  const floor = Math.max(ps5OnlyFloorCRC(usd, platform, CONFIG.pricing.ps5Only.secundariaPct),
    xboxFloorCRC(usd, platform, CONFIG.pricing.xbox.secundariaPct));
  return withMinCRC(Math.max(base, floor), usd);
}
// 🔥 Remate: secundaria −10 %, redondeada hacia abajo a ₡100 (nunca menos de ₡1 000).
function remateCRC(usd, platform = "") {
  const sec = secundariaCRC(usd, platform);
  if (!(sec > 0)) return 0;
  return Math.max(Math.floor(sec * (1 - CONFIG.pricing.rematePct) / 100) * 100, Math.min(sec, 1000));
}
// Un solo formateador (creado la primera vez que se usa): crear un
// Intl.NumberFormat por cada precio era de lo más caro al pintar la grilla.
var crcFormat = null; // var: puede usarse antes de llegar a esta línea al cargar el script
function formatCRC(amount) {
  if (!crcFormat) crcFormat = new Intl.NumberFormat("es-CR", { style: "currency", currency: "CRC", maximumFractionDigits: 0 });
  return crcFormat.format(amount);
}

// ============================================================
// Compartir juego
// ============================================================
// El middleware (middleware.js) prerenderiza og:image/og:title/og:description
// con la portada, el nombre y el precio de cuenta principal para bots como
// WhatsApp/Facebook, así que basta con compartir la URL del producto: la
// vista previa ya sale con portada + precio + nombre sin generar nada extra.
function productUrl(g) {
  return `${location.origin}/producto/${encodeURIComponent(g.id)}`;
}

function shareButtonHTML(g, principal, extraClass = "") {
  const priceLabel = principal != null ? formatCRC(principal) : "";
  const sec = g._manualPrices ? g.priceCRC_secundaria : secundariaCRC(g.priceUSD, g.platform);
  return `
    <button type="button" class="share-btn ${extraClass}" data-share-url="${escapeAttr(productUrl(g))}" data-share-title="${escapeAttr(g.title)}" data-share-price="${escapeAttr(priceLabel)}" data-share-sec="${escapeAttr(sec != null ? formatCRC(sec) : "")}" data-share-img="${escapeAttr(g.imageUrl || "")}" data-share-plat="${escapeAttr(g.platform || "")}" data-share-desc="${escapeAttr(g.onSale && g.discount ? String(g.discount) : "")}" aria-label="Compartir ${escapeAttr(g.title)}" title="Compartir">
      ${ICONS.share}
    </button>
  `;
}

// Compartir un bundle (Nintendo, PS o Xbox) con la misma ficha que los juegos:
// la lista de juegos va en el texto y en Xbox la segunda opción es "Segundo plano".
const BUNDLE_RUTAS = { nintendo: "nintendo", ps: "ps-bundle", xbox: "xbox-bundle" };
const BUNDLE_PLAT = { nintendo: "Switch", ps: "PS5/PS4", xbox: "Xbox" };
function bundleShareButtonHTML(b, type = "nintendo", extraClass = "") {
  const hasDual = b.priceCRC_principal !== undefined || b.priceCRC_secundaria !== undefined;
  const pub = type !== "nintendo" ? bundlePrecioPublico(b, type) : null;
  // PS/Xbox: un solo precio en la ficha (principal, o secundaria si es lo único que queda).
  const pri = pub ? (pub.modo === "principal" ? pub.precio : null) : hasDual ? b.priceCRC_principal : b.priceCRC;
  const secShare = pub ? (pub.modo === "secundaria" ? pub.precio : null) : hasDual ? b.priceCRC_secundaria : null;
  const titulo = b.title || `Bundle ${b.id}`;
  const juegos = (b.games || []).map(g => type === "nintendo" ? nombreConDlc(g.name) : g.name).filter(Boolean).join(" | ");
  const soloDlc = avisoSoloDlc(b, type);
  return `
    <button type="button" class="share-btn ${extraClass}" data-share-url="${escapeAttr(`${location.origin}/${BUNDLE_RUTAS[type] || "nintendo"}/${encodeURIComponent(b.id)}`)}" data-share-title="${escapeAttr(titulo)}" data-share-price="${escapeAttr(pri != null ? formatCRC(pri) : "")}" data-share-sec="${escapeAttr(secShare != null ? formatCRC(secShare) : "")}" data-share-sec-label="${type === "xbox" ? "Segundo plano" : ""}" data-share-img="${escapeAttr(b.coverUrl || "")}" data-share-plat="${escapeAttr(BUNDLE_PLAT[type] || "")}" data-share-desc="${escapeAttr(b.discountPct && pub?.modo !== "secundaria" ? String(b.discountPct) : "")}" data-share-juegos="${escapeAttr(juegos)}" data-share-dlc="${escapeAttr(soloDlc)}" aria-label="Compartir ${escapeAttr(titulo)}" title="Compartir">
      ${ICONS.share}
    </button>
  `;
}

// ===== Compartir con la ficha como imagen =====
// Al tocar Compartir se arma en un <canvas> una imagen como la tarjeta de la
// tienda (portada, consola, descuento, Principal y Secundaria con su precio) y
// se comparte como FOTO con el texto y el enlace (WhatsApp la muestra completa,
// sin depender de la vista previa del enlace). Se abre una ventanita con la
// ficha y los botones: iPhone solo deja compartir archivos en el mismo toque,
// y armar la ficha lleva un momento, así que el envío es un segundo toque.
function cargarImagenCompartir(url) {
  const intentar = (src, cors) => new Promise((ok, mal) => {
    const im = new Image();
    if (cors) im.crossOrigin = "anonymous";
    const t = setTimeout(() => mal(new Error("tiempo")), 9000);
    im.onload = () => { clearTimeout(t); ok(im); };
    im.onerror = () => { clearTimeout(t); mal(new Error("error")); };
    im.src = src;
  });
  if (!url) return Promise.reject(new Error("sin imagen"));
  const abs = new URL(url, location.href);
  if (abs.origin === location.origin) return intentar(abs.href, false);
  // Directo si la tienda (Sony/Microsoft) permite leerla; si no, por /api/cover.
  return intentar(abs.href, true).catch(() => intentar(`/api/cover?img=${encodeURIComponent(abs.href)}`, false));
}

function textoAjustado(ctx, texto, ancho) {
  if (ctx.measureText(texto).width <= ancho) return texto;
  let t = texto;
  while (t.length > 1 && ctx.measureText(t + "…").width > ancho) t = t.slice(0, -1);
  return t.trimEnd() + "…";
}
function rectRedondo(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

async function armarFichaCompartir(d) {
  // Bundle: portada más baja y, debajo del nombre, la lista de juegos que trae.
  const juegos = String(d.juegos || "").split("|").map(x => x.replace(/\s*\/\s*\d+\s*gb\s*$/i, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  // Con pocos juegos la portada queda más grande; con muchos, baja hasta 560.
  const W = 1080, H = 1350, IMG = juegos.length
    ? Math.max(560, Math.min(860, H - 64 - 124 - 26 - (50 + Math.min(juegos.length, 8) * 52) - 110))
    : 1000;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  const fuente = getComputedStyle(document.body).fontFamily || "sans-serif";
  ctx.fillStyle = "#07070c";
  ctx.fillRect(0, 0, W, H);
  // Portada (recortada como object-fit: cover).
  const [img, logo] = await Promise.all([
    cargarImagenCompartir(d.img).catch(() => null),
    cargarImagenCompartir("/assets/logo-sm.webp").catch(() => null),
  ]);
  if (img) {
    const esc = Math.max(W / img.naturalWidth, IMG / img.naturalHeight);
    const iw = img.naturalWidth * esc, ih = img.naturalHeight * esc;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, IMG); ctx.clip(); // que no se meta en el panel de precios
    ctx.drawImage(img, (W - iw) / 2, (IMG - ih) / 2, iw, ih);
    ctx.restore();
  } else {
    const g = ctx.createLinearGradient(0, 0, W, IMG);
    g.addColorStop(0, "#1c1c26"); g.addColorStop(1, "#07070c");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, IMG);
    if (logo) ctx.drawImage(logo, W / 2 - 220, IMG / 2 - 220 * logo.naturalHeight / logo.naturalWidth, 440, 440 * logo.naturalHeight / logo.naturalWidth);
  }
  // Degradado inferior para que el panel no corte en seco.
  const fade = ctx.createLinearGradient(0, IMG - 160, 0, IMG);
  fade.addColorStop(0, "rgba(7,7,12,0)"); fade.addColorStop(1, "rgba(7,7,12,0.95)");
  ctx.fillStyle = fade; ctx.fillRect(0, IMG - 160, W, 160);
  // Descuento arriba a la derecha.
  if (d.desc) {
    ctx.font = `800 54px ${fuente}`;
    const txt = `-${d.desc}%`, tw = ctx.measureText(txt).width;
    const g = ctx.createLinearGradient(W - tw - 100, 0, W - 30, 0);
    g.addColorStop(0, "#ff2a8e"); g.addColorStop(1, "#c41872");
    ctx.fillStyle = g; rectRedondo(ctx, W - tw - 90, 32, tw + 60, 84, 22); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(txt, W - tw - 60, 76);
  }
  // Consola abajo a la izquierda de la portada.
  if (d.plat) {
    ctx.font = `800 40px ${fuente}`;
    const tw = ctx.measureText(d.plat).width;
    ctx.fillStyle = "rgba(0,0,0,0.8)"; rectRedondo(ctx, 34, IMG - 110, tw + 48, 72, 18); ctx.fill();
    ctx.strokeStyle = "rgba(0,229,255,0.7)"; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = "#00e5ff"; ctx.textBaseline = "middle"; ctx.fillText(d.plat, 58, IMG - 73);
  }
  // Nombre del juego: una línea, o dos más chicas si no cabe.
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#f0f0f2";
  ctx.font = `800 50px ${fuente}`;
  let top = IMG + 96;
  if (ctx.measureText(d.title).width <= W - 80) {
    ctx.fillText(d.title, 40, IMG + 66);
  } else {
    ctx.font = `800 44px ${fuente}`;
    const palabras = d.title.split(/\s+/);
    let l1 = "";
    while (palabras.length && ctx.measureText((l1 ? l1 + " " : "") + palabras[0]).width <= W - 80) l1 += (l1 ? " " : "") + palabras.shift();
    if (!l1) l1 = textoAjustado(ctx, palabras.shift() || "", W - 80);
    ctx.fillText(l1, 40, IMG + 58);
    if (palabras.length) ctx.fillText(textoAjustado(ctx, palabras.join(" "), W - 80), 40, IMG + 112);
    top = IMG + 140;
  }
  // Lista de juegos del bundle: una columna hasta 7, dos columnas hasta 16
  // (letra más chica), y "y N más" si no caben.
  const alto = 124, gap = 24;
  if (juegos.length) {
    const precioTop = H - 64 - alto;
    const libre = precioTop - 26 - (top + 4);
    ctx.fillStyle = "#f5c451"; ctx.font = `800 30px ${fuente}`;
    ctx.fillText(d.dlc ? `⚠️ ${d.dlc.toUpperCase()}` : `INCLUYE ${juegos.length} ${juegos.length === 1 ? "JUEGO" : "JUEGOS"}`, 40, top + 30);
    const cols = juegos.length <= Math.floor((libre - 50) / 52) ? 1 : 2;
    const lineH = cols === 1 ? 52 : 44;
    const porCol = Math.max(1, Math.floor((libre - 50) / lineH));
    const cupo = porCol * cols;
    const lista = juegos.length > cupo ? [...juegos.slice(0, cupo - 1), `y ${juegos.length - cupo + 1} más…`] : juegos;
    const colW = (W - 80 - (cols - 1) * 30) / cols;
    ctx.font = `700 ${cols === 1 ? 38 : 32}px ${fuente}`;
    lista.forEach((j, i) => {
      const col = Math.floor(i / porCol), fila = i % porCol;
      const x = 40 + col * (colW + 30), y = top + 50 + (fila + 1) * lineH - 12;
      const mas = /^y \d+ más/.test(j);
      ctx.fillStyle = mas ? "#8b8b95" : "#00e5ff";
      if (!mas) ctx.fillText("▸", x, y);
      ctx.fillStyle = mas ? "#8b8b95" : "#f0f0f2";
      ctx.fillText(textoAjustado(ctx, j, colW - (mas ? 0 : 40)), x + (mas ? 0 : 40), y);
    });
    top = precioTop;
  }
  // Precios: Principal (dorado) y Secundaria (celeste), como en la tarjeta.
  const filas = [["PRINCIPAL", d.price, "#f5c451", "rgba(245,196,81,0.12)"], [String(d.secLabel || "Secundaria").toUpperCase(), d.sec, "#00e5ff", "rgba(0,229,255,0.10)"]].filter(f => f[1]);
  const ancho = (W - 80 - gap * (filas.length - 1)) / Math.max(filas.length, 1);
  filas.forEach(([etq, precio, color, fondo], i) => {
    const x = 40 + i * (ancho + gap);
    ctx.fillStyle = fondo; rectRedondo(ctx, x, top, ancho, alto, 20); ctx.fill();
    ctx.strokeStyle = color; ctx.globalAlpha = 0.45; ctx.lineWidth = 3; ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = color; ctx.font = `800 30px ${fuente}`; ctx.fillText(etq, x + 28, top + 46);
    ctx.fillStyle = "#fff"; ctx.font = `800 52px ${fuente}`; ctx.fillText(textoAjustado(ctx, precio, ancho - 56), x + 28, top + 104);
  });
  // Pie: logo a la derecha (abajo, para no tapar la portada).
  ctx.fillStyle = "#8b8b95"; ctx.font = `600 30px ${fuente}`;
  ctx.fillText("reymidascr.com · Entrega inmediata por WhatsApp", 40, H - 30);
  if (logo && img) {
    const lh = 62, lw = lh * logo.naturalWidth / logo.naturalHeight;
    ctx.drawImage(logo, W - 40 - lw, H - 22 - lh, lw, lh);
  }
  return new Promise(ok => c.toBlob(b => ok(b), "image/jpeg", 0.86));
}

function textoCompartir(d, url) {
  const lineas = [`🎮 ${d.title}`];
  if (d.dlc) lineas.push(`⚠️ ${d.dlc}`);
  const juegos = String(d.juegos || "").split("|").map(x => x.trim()).filter(Boolean);
  if (juegos.length) lineas.push(`🕹️ Incluye: ${juegos.join(", ")}`);
  if (d.price) lineas.push(`✅ Principal: ${d.price}`);
  if (d.sec) lineas.push(`✅ ${d.secLabel || "Secundaria"}: ${d.sec}`);
  lineas.push(`👉 ${url}`);
  return lineas.join("\n");
}

async function compartirSoloEnlace(url, title, priceLabel) {
  const text = priceLabel ? `${title} — ${priceLabel}` : title;
  if (navigator.share) {
    try { await navigator.share({ title, text, url }); }
    catch (err) { if (err && err.name !== "AbortError") showToast("No se pudo compartir", "error"); }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast("Enlace copiado");
  } catch {
    window.open(`https://wa.me/?text=${encodeURIComponent(text + " " + url)}`, "_blank", "noopener");
  }
}

async function shareGame(d) {
  const url = conInvitacion(d.url); // con sesión iniciada, el enlace suma puntos en el ranking
  const previo = document.getElementById("shareSheet");
  if (previo) previo.remove();
  const hoja = document.createElement("div");
  hoja.id = "shareSheet";
  hoja.className = "share-sheet";
  hoja.innerHTML = `
    <div class="share-sheet-backdrop" data-cerrar></div>
    <div class="share-sheet-card" role="dialog" aria-label="Compartir ${escapeAttr(d.title)}">
      <button type="button" class="popup-close" data-cerrar aria-label="Cerrar">✕</button>
      <div class="share-sheet-preview"><span class="share-sheet-wait">Armando la ficha…</span></div>
      <div class="share-sheet-actions">
        <button type="button" class="login-submit-btn" id="shareImgBtn" disabled>Compartir imagen</button>
        <button type="button" class="cta-secondary" id="shareLinkBtn">Compartir enlace</button>
        <button type="button" class="cta-secondary" id="shareDlBtn" disabled>Descargar imagen</button>
      </div>
    </div>`;
  document.body.appendChild(hoja);
  const cerrar = () => hoja.remove();
  hoja.querySelectorAll("[data-cerrar]").forEach(el => el.addEventListener("click", cerrar));
  hoja.querySelector("#shareLinkBtn").addEventListener("click", () => { cerrar(); compartirSoloEnlace(url, d.dlc ? `${d.title} (${d.dlc})` : d.title, d.price); });

  let blob = null;
  try { blob = await armarFichaCompartir(d); } catch { blob = null; }
  if (!hoja.isConnected) return;
  const prev = hoja.querySelector(".share-sheet-preview");
  if (!blob) {
    prev.innerHTML = `<span class="share-sheet-wait">No se pudo armar la imagen. Compartí el enlace.</span>`;
    return;
  }
  const objUrl = URL.createObjectURL(blob);
  // Vista previa como data: (la CSP no permite imágenes blob:).
  const dataUrl = await new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => ok(""); fr.readAsDataURL(blob); });
  if (!hoja.isConnected) return;
  prev.innerHTML = dataUrl ? `<img src="${dataUrl}" alt="Ficha de ${escapeAttr(d.title)}">` : "";
  const nombre = (d.title || "juego").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 50) || "juego";
  const file = new File([blob], `${nombre}-reymidas.jpg`, { type: "image/jpeg" });
  const texto = textoCompartir(d, url);
  const imgBtn = hoja.querySelector("#shareImgBtn"), dlBtn = hoja.querySelector("#shareDlBtn");
  dlBtn.disabled = false;
  dlBtn.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = objUrl; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    navigator.clipboard?.writeText(texto).then(() => showToast("Imagen descargada y texto copiado")).catch(() => {});
  });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    imgBtn.disabled = false;
    imgBtn.addEventListener("click", async () => {
      try {
        await navigator.share({ files: [file], text: texto });
        cerrar();
      } catch (err) {
        if (err && err.name !== "AbortError") showToast("No se pudo compartir la imagen", "error");
      }
    });
  } else {
    imgBtn.hidden = true; // computadora: descargar la imagen o compartir el enlace
  }
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-share-url]");
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const b = btn.dataset;
  shareGame({ url: b.shareUrl, title: b.shareTitle, price: b.sharePrice || "", sec: b.shareSec || "", img: b.shareImg || "", plat: b.sharePlat || "", desc: b.shareDesc || "", secLabel: b.shareSecLabel || "", juegos: b.shareJuegos || "", dlc: b.shareDlc || "" });
});

// Actualiza <title> y las meta tags og:title / description / og:url de la página.
function setPageMeta(title, description, image) {
  document.title = title;
  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) ogTitle.setAttribute("content", title);
  const twTitle = document.querySelector('meta[name="twitter:title"]');
  if (twTitle) twTitle.setAttribute("content", title);
  if (description) {
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.setAttribute("content", description);
    const ogDesc = document.querySelector('meta[property="og:description"]');
    if (ogDesc) ogDesc.setAttribute("content", description);
    const twDesc = document.querySelector('meta[name="twitter:description"]');
    if (twDesc) twDesc.setAttribute("content", description);
  }
  // URL canónica + og:url limpios (sin query/hash) por ruta.
  const canonicalUrl = location.origin + location.pathname;
  const ogUrl = document.querySelector('meta[property="og:url"]');
  if (ogUrl) ogUrl.setAttribute("content", canonicalUrl);
  let canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement("link");
    canonical.rel = "canonical";
    document.head.appendChild(canonical);
  }
  canonical.setAttribute("href", canonicalUrl);
  // og:image / twitter:image por página (cae al logo si no se pasa imagen).
  const imgSrc = image || "/assets/logo.png?v=2";
  const abs = /^https?:\/\//.test(imgSrc) ? imgSrc : (location.origin + imgSrc);
  const ogImg = document.querySelector('meta[property="og:image"]');
  if (ogImg) ogImg.setAttribute("content", abs);
  const twImg = document.querySelector('meta[name="twitter:image"]');
  if (twImg) twImg.setAttribute("content", abs);
}

// Inyecta (o reemplaza) el bloque JSON-LD principal del documento.
function setJsonLd(data) {
  let el = document.getElementById("jsonld-main");
  if (!el) {
    el = document.createElement("script");
    el.type = "application/ld+json";
    el.id = "jsonld-main";
    document.head.appendChild(el);
  }
  el.textContent = JSON.stringify(data);
}
function formatPhone(p) {
  if (p.startsWith("506") && p.length === 11) {
    return `+506 ${p.slice(3, 7)}-${p.slice(7)}`;
  }
  return `+${p}`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
const escapeAttr = escapeHtml;

function fmtClientId(n) {
  return n ? `RM-${String(n).padStart(4, "0")}` : "";
}

// ============================================================
// Iconos SVG — reemplazan emojis para look profesional
// ============================================================
const ICONS = {
  controller: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="11" x2="10" y2="11"/><line x1="8" y1="9" x2="8" y2="13"/><line x1="15" y1="12" x2="15.01" y2="12"/><line x1="18" y1="10" x2="18.01" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258a4.019 4.019 0 0 0-.017-.152A4 4 0 0 0 17.32 5z"/></svg>`,
  zap: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>`,
  card: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>`,
  chat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  warning: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  chevronLeft: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  chevronRight: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
  share: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`,
};

function placeholderHTML() {
  return `<div class="placeholder">${ICONS.controller}</div>`;
}


// ============================================================
// Login / Mi cuenta / Admin
// ============================================================
// Botón "Continuar con Google" — reusado en login y en crear-cuenta.
// Es un link normal a /api/auth-google (GET): el server redirige a Google y
// vuelve con la sesión ya creada, no hace falta JS ni tocar la CSP.
function googleAuthButtonHTML() {
  return `
    <div class="auth-divider">o</div>
    <a class="google-btn" href="/api/auth-google">
      <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
        <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/>
        <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.85.87-3.04.87-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/>
        <path fill="#FBBC05" d="M3.97 10.73A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.19.29-1.73V4.94H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.06l3.01-2.33z"/>
        <path fill="#EA4335" d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.94l3.01 2.33C4.68 5.15 6.66 3.58 9 3.58z"/>
      </svg>
      Continuar con Google
    </a>
  `;
}

function renderLogin() {
  setPageMeta("Iniciar sesión | Rey Midas Digitales");
  if (currentUser) { navigate(currentUser.is_admin ? "/admin" : "/mi-cuenta"); return; }

  const googleError = new URLSearchParams(location.search).get("google_error");
  if (googleError) {
    history.replaceState(null, "", location.pathname);
    showToast(googleError, "error");
  }

  // Si NO existe ningún usuario todavía, mostramos el form de "Crear primer admin".
  if (!usersExist) {
    app.innerHTML = `
      <section class="container auth-page">
        <div class="auth-card">
          <h1>Crear primer admin</h1>
          <p>Como sos el primero en entrar, esta cuenta va a ser administradora del sistema.</p>
          <form id="bootstrapForm" class="login-form">
            <label>Email
              <input id="bsEmail" type="email" required placeholder="vos@ejemplo.com" autocomplete="email">
            </label>
            <label>Nombre (opcional)
              <input id="bsName" type="text" placeholder="Tu nombre">
            </label>
            <label>Contraseña (mínimo 6 caracteres)
              <input id="bsPassword" type="password" required minlength="6" autocomplete="new-password">
            </label>
            <button type="submit" class="login-submit-btn">Crear cuenta admin</button>
          </form>
        </div>
      </section>
    `;
    document.getElementById("bootstrapForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("bsEmail").value.trim();
      const name = document.getElementById("bsName").value.trim();
      const password = document.getElementById("bsPassword").value;
      const btn = e.target.querySelector("button[type='submit']");
      btn.disabled = true;
      btn.textContent = "Creando...";
      const error = await bootstrapAdmin(email, password, name);
      if (error) {
        btn.disabled = false;
        btn.textContent = "Crear cuenta admin";
        showToast(error.message || "Error creando la cuenta.");
        return;
      }
      showToast("Cuenta creada ✓");
      navigate("/admin");
    });
    return;
  }

  app.innerHTML = `
    <section class="container auth-page">
      <div class="auth-card">
        <h1>Iniciá sesión</h1>
        <p>Ingresá el email y la contraseña que te dimos por WhatsApp.</p>
        <form id="loginForm" class="login-form">
          <label>Email
            <input id="loginEmail" type="email" required placeholder="vos@ejemplo.com" autocomplete="email">
          </label>
          <label>Contraseña
            <input id="loginPassword" type="password" required placeholder="Tu contraseña" autocomplete="current-password">
          </label>
          <button type="submit" class="login-submit-btn">Entrar</button>
        </form>
        ${googleAuthButtonHTML()}
        <p class="auth-note">¿No tenés cuenta? <a href="/crear-cuenta" data-route="crear-cuenta">Creá la tuya gratis</a>, es un minuto.</p>
        <a class="cta-secondary" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent("Hola, necesito ayuda para crear mi cuenta.")}" target="_blank" rel="noopener" style="display:block;text-align:center;margin-top:0.6rem;">Pedir ayuda por WhatsApp</a>

        <div class="auth-download" id="authDownload">
          <span class="auth-download-sep">o descargá la app</span>
          <button type="button" id="downloadAppBtn" class="auth-download-btn">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            Descargar aplicación
          </button>
          <span class="auth-download-hint">Instalala en tu celular para entrar más rápido</span>
        </div>
      </div>
    </section>
  `;

  setupDownloadAppButton();

  const form = document.getElementById("loginForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;
    const btn = form.querySelector("button[type='submit']");
    btn.disabled = true;
    btn.textContent = "Entrando...";
    const error = await loginWithPassword(email, password);
    if (error?.dosPasos) { pedirCodigoDosPasos(error.dosPasos); return; }
    if (error) {
      btn.disabled = false;
      btn.textContent = "Entrar";
      showToast(error.message || "No pudimos entrar. Intentá de nuevo.");
      return;
    }
    navigate(currentUser.is_admin ? "/admin" : "/mi-cuenta");
  });
  // Vuelta de Google de un admin con verificación en dos pasos.
  const dosfa = new URLSearchParams(location.search).get("dosfa");
  if (dosfa) { history.replaceState(null, "", location.pathname); pedirCodigoDosPasos(dosfa); }
}

// 🔐 Segundo paso del login de un admin (api/auth.js login-2fa): el código de
// 6 dígitos de la app de autenticación. El pase dura 5 minutos.
function pedirCodigoDosPasos(ticket) {
  const card = document.querySelector(".auth-page .auth-card");
  if (!card) return;
  card.innerHTML = `
    <h1>🔐 Verificación en dos pasos</h1>
    <p>Abrí tu app de autenticación (Google Authenticator u otra) y escribí el código de 6 dígitos de <b>Rey Midas</b>.</p>
    <form id="dosPasosForm" class="login-form">
      <label>Código
        <input id="dosPasosCodigo" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" pattern="[0-9 ]*" required placeholder="123456">
      </label>
      <button type="submit" class="login-submit-btn">Verificar</button>
    </form>
    <p class="auth-note"><a href="/login" data-route="login">Volver a empezar</a></p>`;
  const input = document.getElementById("dosPasosCodigo");
  input.focus();
  document.getElementById("dosPasosForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button[type='submit']");
    btn.disabled = true; btn.textContent = "Verificando...";
    try {
      const { user } = await apiPost("/api/auth", { action: "login-2fa", ticket, codigo: input.value });
      setSessionHint();
      currentUser = user;
      usersExist = true;
      renderAuthSlot();
      navigate(user.is_admin ? "/admin" : "/mi-cuenta");
    } catch (err) {
      btn.disabled = false; btn.textContent = "Verificar";
      input.value = ""; input.focus();
      showToast(err.message || "Código incorrecto.");
      if (/venció|Volvé a poner/i.test(err.message || "")) setTimeout(() => navigate("/login"), 1500);
    }
  });
}

// 🔐 Activar / apagar la verificación en dos pasos (solo admin, en Mi cuenta).
async function abrirDosPasos(box) {
  box.hidden = false;
  box.innerHTML = `<p>Cargando…</p>`;
  let st;
  try { st = await apiPost("/api/auth", { action: "2fa-estado" }); }
  catch (err) { box.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`; return; }
  if (st.falta_migracion) {
    box.innerHTML = `<h3>🔐 Verificación en dos pasos</h3><p class="form-status error">Falta activar esta función: corré <code>migrations/add_admin_2fa.sql</code> en Supabase (SQL Editor → New query → Run).</p>`;
    return;
  }
  if (st.activo) {
    box.innerHTML = `
      <h3>🔐 Verificación en dos pasos: <span class="dosfa-on">ACTIVA ✓</span></h3>
      <p>Para entrar como admin hace falta tu contraseña (o Google) <b>y</b> el código de la app. Para apagarla, escribí un código de la app.</p>
      <label>Código de la app <input id="dosfaOff" type="text" inputmode="numeric" maxlength="7" autocomplete="one-time-code"></label>
      <div class="pwd-actions"><button type="button" class="cta-secondary" id="dosfaOffBtn">Apagar</button></div>
      <p class="form-status" id="dosfaSt"></p>`;
    box.querySelector("#dosfaOffBtn").addEventListener("click", async () => {
      if (!confirm("Sin la verificación en dos pasos, con tu contraseña sola se entra al panel. ¿Apagarla igual?")) return;
      try { await apiPost("/api/auth", { action: "2fa-desactivar", codigo: box.querySelector("#dosfaOff").value }); showToast("Verificación en dos pasos apagada"); abrirDosPasos(box); }
      catch (err) { const st2 = box.querySelector("#dosfaSt"); st2.textContent = err.message; st2.className = "form-status error"; }
    });
    return;
  }
  let ini;
  try { ini = await apiPost("/api/auth", { action: "2fa-iniciar" }); }
  catch (err) { box.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`; return; }
  const clave = ini.secreto.match(/.{1,4}/g).join(" ");
  box.innerHTML = `
    <h3>🔐 Activar verificación en dos pasos</h3>
    <ol class="dosfa-pasos">
      <li>Instalá <b>Google Authenticator</b> (o Microsoft Authenticator) en tu celular.</li>
      <li>En el celular: <a href="${escapeAttr(ini.uri)}">tocá aquí para agregar Rey Midas</a>. Si no abre, en la app tocá <b>＋ → Ingresar clave de configuración</b>, nombre <b>Rey Midas</b> y esta clave (basada en tiempo):
        <div class="pc-value-row"><code class="pc-value dosfa-clave">${escapeHtml(clave)}</code><button type="button" class="pc-btn pc-copy" data-copy-value="${escapeAttr(ini.secreto)}">${COPY_ICON}<span>Copiar</span></button></div></li>
      <li>Escribí el código de 6 dígitos que muestra la app:</li>
    </ol>
    <label>Código <input id="dosfaOn" type="text" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="123456"></label>
    <div class="pwd-actions"><button type="button" class="login-submit-btn" id="dosfaOnBtn">Activar</button></div>
    <p class="field-hint">Al activarla se cierra tu sesión en los demás dispositivos. Guardá la clave en un lugar seguro: si perdés el celular, con ella cargás Rey Midas en otro.</p>
    <p class="form-status" id="dosfaSt"></p>`;
  box.querySelector("#dosfaOnBtn").addEventListener("click", async (ev) => {
    const st2 = box.querySelector("#dosfaSt");
    ev.currentTarget.disabled = true;
    try {
      await apiPost("/api/auth", { action: "2fa-activar", pase: ini.pase, codigo: box.querySelector("#dosfaOn").value });
      showToast("🔐 Verificación en dos pasos activada ✓");
      abrirDosPasos(box);
    } catch (err) { st2.textContent = err.message; st2.className = "form-status error"; ev.currentTarget.disabled = false; }
  });
}

function renderRegister() {
  setPageMeta("Crear cuenta | Rey Midas Digitales");
  if (currentUser) { navigate("/mi-cuenta"); return; }

  app.innerHTML = `
    <section class="container auth-page">
      <div class="auth-card">
        <h1>Creá tu cuenta</h1>
        <p>Registrate para ver tus compras y tu progreso del Cofre de Oro. Te asignamos un número de cliente al instante.</p>
        <form id="registerForm" class="login-form">
          <label>Email
            <input id="regEmail" type="email" required placeholder="vos@ejemplo.com" autocomplete="email">
          </label>
          <label>Contraseña (mínimo 6 caracteres)
            <input id="regPassword" type="password" required minlength="6" autocomplete="new-password">
          </label>
          ${clientDataFieldsHTML()}
          <label>Código de invitación (opcional)
            <input id="regInvite" type="text" maxlength="12" placeholder="Ej: RM0083" value="${escapeAttr(refGuardado())}" autocomplete="off">
          </label>
          <button type="submit" class="login-submit-btn">Crear cuenta</button>
        </form>
        ${googleAuthButtonHTML()}
        <p class="auth-note">¿Ya tenés cuenta? <a href="/login" data-route="login">Iniciá sesión</a></p>
      </div>
    </section>
  `;

  const form = document.getElementById("registerForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("regEmail").value.trim();
    const password = document.getElementById("regPassword").value;
    const data = readClientDataFields(form);
    if (!data) return;
    const btn = form.querySelector("button[type='submit']");
    btn.disabled = true;
    btn.textContent = "Creando...";
    const error = await registerClient({ email, password, ...data, codigo_invitacion: (document.getElementById("regInvite")?.value || "").trim() || undefined });
    if (error) {
      btn.disabled = false;
      btn.textContent = "Crear cuenta";
      showToast(error.message || "No pudimos crear la cuenta. Intentá de nuevo.");
      return;
    }
    const idLabel = currentUser?.customer_number ? ` Tu número de cliente es ${fmtClientId(currentUser.customer_number)}.` : "";
    showToast(`Cuenta creada ✓${idLabel}`);
    navigate("/mi-cuenta");
  });
}

// ── Datos obligatorios del cliente ──────────────────────────────────────────
// Nombre, primer y segundo apellido, celular (8 dígitos de Costa Rica) y
// consola. Se piden al crear la cuenta y, si faltan (cuentas de Google o
// viejas), en /completar-datos. El servidor valida lo mismo (api/_lib.js).
const CR_PHONE_RE = /^(?:\+?506[\s-]?)?[2-8]\d{3}[\s-]?\d{4}$/;

// Separa "Nombre Apellido1 Apellido2" para rellenar el formulario.
function splitFullName(full) {
  const w = String(full || "").trim().split(/\s+/).filter(Boolean);
  if (w.length === 2) return { first: w[0], last1: w[1], last2: "" }; // Google suele traer "Nombre Apellido"
  if (w.length < 3) return { first: w.join(" "), last1: "", last2: "" };
  return { first: w.slice(0, -2).join(" "), last1: w[w.length - 2], last2: w[w.length - 1] };
}

function clientDataFieldsHTML(u = {}) {
  const n = splitFullName(u.full_name);
  const opt = v => `<option value="${v}"${u.console === v ? " selected" : ""}>${v}</option>`;
  return `
    <label>Nombre
      <input name="first_name" type="text" required maxlength="60" autocomplete="given-name" placeholder="Tu nombre" value="${escapeAttr(n.first)}">
    </label>
    <div class="form-row-2">
      <label>Primer apellido
        <input name="last_name1" type="text" required maxlength="60" autocomplete="family-name" value="${escapeAttr(n.last1)}">
      </label>
      <label>Segundo apellido
        <input name="last_name2" type="text" required maxlength="60" value="${escapeAttr(n.last2)}">
      </label>
    </div>
    <label>Celular
      <input name="phone" type="tel" required inputmode="tel" autocomplete="tel" placeholder="8888-8888" value="${escapeAttr(u.phone || "")}">
    </label>
    <label>Consola
      <select name="console" required>
        <option value="">— Seleccionar —</option>
        ${["PS5", "PS4", "XBOX", "NINTENDO"].map(opt).join("")}
      </select>
    </label>
  `;
}

// Lee y valida los campos; si falta algo, avisa y devuelve null.
function readClientDataFields(form) {
  const val = n => (form.querySelector(`[name="${n}"]`)?.value || "").replace(/\s+/g, " ").trim();
  const data = {
    first_name: val("first_name"), last_name1: val("last_name1"), last_name2: val("last_name2"),
    phone: val("phone"), console: val("console"),
  };
  const fail = (msg, field) => { showToast(msg, "error"); form.querySelector(`[name="${field}"]`)?.focus(); return null; };
  if (!data.first_name) return fail("Ingresá tu nombre", "first_name");
  if (!data.last_name1) return fail("Ingresá tu primer apellido", "last_name1");
  if (!data.last_name2) return fail("Ingresá tu segundo apellido", "last_name2");
  if (!CR_PHONE_RE.test(data.phone)) return fail("Ingresá un celular válido de 8 dígitos (ej. 8888-8888)", "phone");
  if (!data.console) return fail("Elegí tu consola", "console");
  return data;
}

function renderCompletarDatos() {
  setPageMeta("Completá tus datos | Rey Midas Digitales");
  if (!currentUser) { navigate("/login"); return; }
  if (!currentUser.needs_profile) { navigate("/mi-cuenta"); return; }
  app.innerHTML = `
    <section class="container auth-page">
      <div class="auth-card">
        <h1>Completá tus datos</h1>
        <p>Para usar tu cuenta necesitamos tu nombre con los dos apellidos, tu celular y tu consola. Así te identificamos rápido cuando comprás.</p>
        <form id="profileForm" class="login-form">
          ${clientDataFieldsHTML(currentUser)}
          <button type="submit" class="login-submit-btn">Guardar y continuar</button>
        </form>
        <p class="auth-note"><a href="#" id="profileLogout">Cerrar sesión</a></p>
      </div>
    </section>
  `;
  document.getElementById("profileLogout").addEventListener("click", (e) => { e.preventDefault(); logout(); });
  const form = document.getElementById("profileForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = readClientDataFields(form);
    if (!data) return;
    const btn = form.querySelector("button[type='submit']");
    btn.disabled = true;
    btn.textContent = "Guardando...";
    try {
      const { user } = await apiPost("/api/auth", { action: "complete-profile", ...data });
      currentUser = { ...currentUser, ...user };
      renderAuthSlot();
      showToast("Datos guardados ✓");
      navigate("/mi-cuenta");
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "Guardar y continuar";
      showToast(err.message || "No pudimos guardar tus datos. Intentá de nuevo.", "error");
    }
  });
}

// Botón "Descargar aplicación": dispara la instalación de la PWA según el
// dispositivo, apoyándose en la API expuesta por pwa.js (window.rmdPwa).
// Reutilizable: se usa en el login y en "Mi cuenta" (IDs distintos).
function setupDownloadAppButton(boxId = "authDownload", btnId = "downloadAppBtn") {
  const box = document.getElementById(boxId);
  const btn = document.getElementById(btnId);
  if (!box || !btn) return;

  // pwa.js (deferred) puede ejecutarse DESPUÉS que esta vista si se entra directo
  // a /login. Por eso leemos window.rmdPwa de forma diferida y en cada clic, nunca
  // al montar el botón.
  setTimeout(() => {
    const pwa = window.rmdPwa;
    if (pwa && pwa.isStandalone && pwa.isStandalone()) box.hidden = true;
  }, 0);

  btn.addEventListener("click", () => {
    const pwa = window.rmdPwa;
    if (!pwa || typeof pwa.install !== "function") {
      showToast("Abrí el menú de tu navegador y elegí “Instalar aplicación”.", "info");
      return;
    }
    switch (pwa.install()) {
      case "prompted":
        // El navegador abre su propio diálogo de instalación.
        break;
      case "installed":
        box.hidden = true;
        showToast("La app ya está instalada ✓", "success");
        break;
      case "ios":
        showToast("En iPhone: tocá Compartir (↑) y luego “Agregar a inicio”.", "info");
        break;
      default:
        showToast("Navegá unos segundos y probá de nuevo, o usá el menú del navegador → “Instalar aplicación”.", "info");
    }
  });
}

async function renderMyAccount() {
  setPageMeta("Mi cuenta | Rey Midas Digitales");
  if (!currentUser) { navigate("/login"); return; }
  app.innerHTML = `
    <section class="container account-page">
      <div class="account-header">
        <h1>Mi cuenta</h1>
        <p>${escapeHtml(currentUser.full_name || currentUser.email)}</p>
        ${currentUser.customer_number ? `<div class="acct-code"><span>Tu código de cliente</span><b>${escapeHtml(fmtClientId(currentUser.customer_number))}</b></div>` : ""}
      </div>
      <details class="acct-fold acct-fold--ajustes">
        <summary><span class="acct-fold-t">⚙️ Opciones de la cuenta</span></summary>
        <div class="account-actions">
          <button class="cta-secondary small" id="changePwdBtn">Cambiar contraseña</button>
          <button class="cta-secondary small" id="logoutAllBtn" title="Si perdiste un celular o creés que alguien entró con tu cuenta">Cerrar sesión en todos los dispositivos</button>
          ${currentUser.is_admin ? `<button class="cta-secondary small" id="dosPasosBtn">🔐 Verificación en dos pasos</button>` : ""}
          <div id="acctDownload" class="account-download">
            <button type="button" id="acctDownloadBtn" class="account-download-btn">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              Descargar aplicación
            </button>
          </div>
        </div>
      </details>
      <div id="dosPasosBox" hidden class="pwd-change"></div>
      <div id="pwdBox" hidden class="pwd-change">
        <h3>Cambiar contraseña</h3>
        <label>Nueva contraseña
          <input id="newPwd" type="password" minlength="6" required>
        </label>
        <div class="pwd-actions">
          <button id="savePwdBtn" class="login-submit-btn">Guardar</button>
          <button id="cancelPwdBtn" class="cta-secondary">Cancelar</button>
        </div>
      </div>
      <div id="purchasesList">Cargando compras...</div>
      <div class="acct-extras">
        <div id="acctTarjeta"></div>
        <div id="acctCofre"></div>
        <div id="acctEmbajador"></div>
      </div>
    </section>
  `;
  setupDownloadAppButton("acctDownload", "acctDownloadBtn");
  renderMiEmbajador();
  renderMiTarjeta();

  document.getElementById("dosPasosBtn")?.addEventListener("click", () => abrirDosPasos(document.getElementById("dosPasosBox")));
  if (currentUser.is_admin && new URLSearchParams(location.search).get("seguridad")) {
    history.replaceState(null, "", location.pathname);
    abrirDosPasos(document.getElementById("dosPasosBox"));
  }
  document.getElementById("changePwdBtn").addEventListener("click", () => {
    const box = document.getElementById("pwdBox");
    box.hidden = !box.hidden;
    if (!box.hidden) document.getElementById("newPwd").focus();
  });
  document.getElementById("logoutAllBtn").addEventListener("click", async () => {
    if (!confirm("Se va a cerrar tu sesión en todos los celulares y computadoras, también en este. ¿Seguimos?")) return;
    try {
      await apiPost("/api/auth", { action: "logout-all" });
    } catch (err) { showToast(err.message); return; }
    showToast("Listo: cerramos tu sesión en todos los dispositivos.");
    logout();
  });
  document.getElementById("cancelPwdBtn").addEventListener("click", () => {
    document.getElementById("pwdBox").hidden = true;
  });
  document.getElementById("savePwdBtn").addEventListener("click", async () => {
    const newPwd = document.getElementById("newPwd").value;
    if (!newPwd || newPwd.length < 6) {
      showToast("La contraseña debe tener al menos 6 caracteres.");
      return;
    }
    const error = await changePassword(newPwd);
    if (error) { showToast(error.message); return; }
    showToast("Contraseña actualizada ✓");
    document.getElementById("pwdBox").hidden = true;
    document.getElementById("newPwd").value = "";
  });

  const list = document.getElementById("purchasesList");
  try {
    const { purchases, ajustes } = await apiPost("/api/purchases", { action: "mine" });
    // Cofre de Oro: progreso de monedas arriba del historial.
    const cofreBox = document.getElementById("acctCofre");
    if (cofreBox) {
      const coins = cofreCoins(purchases, ajustes);
      const n = Math.min(coins.disponibles, COFRE_META);
      cofreBox.innerHTML = acctFoldHTML("🪙 Cofre de Oro", n >= COFRE_META ? "¡Lleno! 🎉" : `${n}/${COFRE_META} monedas`, cofreChestHTML(coins), n >= COFRE_META);
    }
    if (!purchases?.length) {
      list.innerHTML = `
        <div class="empty-purchases">
          <p>Todavía no tenés compras cargadas.</p>
          <p>Cuando hagamos una venta, vas a ver acá los datos de la cuenta, la contraseña y los códigos del verificador.</p>
        </div>
      `;
      return;
    }
    // Una sola compra: se abre sola. Con varias, quedan cerradas y ordenadas.
    list.innerHTML = `<h2 class="pc-list-title">Mis compras <span>${purchases.length}</span></h2>` +
      purchases.map(p => purchaseCardHTML(p, purchases.length === 1)).join("");
  } catch (err) {
    list.innerHTML = `<div class="status error">Error: ${escapeHtml(err.message)}</div>`;
  }
}

// Modalidades de venta según la plataforma. En Xbox solo existen Primaria
// (1 y 2) y Segundo plano; los valores guardados siguen siendo "principal" y
// "secundaria" para que las ventas viejas y los cupos sigan cuadrando.
const MODALITIES_DEFAULT = [["principal", "Principal"], ["secundaria", "Secundaria"], ["bundle", "Bundle"], ["individual", "Individual"]];
const MODALITIES_XBOX = [["principal", "Primaria"], ["secundaria", "Segundo plano"]];
function modalitiesFor(platform) {
  return /xbox/i.test(String(platform || "")) ? MODALITIES_XBOX : MODALITIES_DEFAULT;
}
function modalityLabel(platform, modality) {
  const m = String(modality || "").toLowerCase();
  return modalitiesFor(platform).find(([v]) => v === m)?.[1] || modality || "";
}
// Rearma el <select> de modalidad para la plataforma; conserva el valor si
// sigue siendo válido (si no, queda en "—").
function fillModalitySelect(select, platform, value = select.value) {
  const opts = modalitiesFor(platform);
  select.innerHTML = `<option value="">—</option>` + opts.map(([v, l]) =>
    `<option value="${escapeAttr(v)}">${escapeHtml(l)}</option>`).join("");
  select.value = opts.some(([v]) => v === value) ? value : "";
}

// ===== "Mis compras": una tarjeta por juego, datos de acceso desplegables =====
// Guía corta según cómo se vendió la cuenta. Es texto para el cliente:
// cambialo acá si querés otras indicaciones.
const PURCHASE_GUIDES = {
  "ps-principal": [
    "En tu consola agregá un usuario nuevo con el correo y la contraseña de la cuenta.",
    "Con ese usuario, activá la consola como principal: en PS5, Ajustes → Usuarios y cuentas → Otros → Compartir consola y juego offline → Habilitar; en PS4, Ajustes → Gestión de cuenta → Activar como tu PS4 principal.",
    "Listo: ya podés jugar desde tu usuario de siempre.",
  ],
  "ps-secundaria": [
    "Jugá siempre entrando con el usuario de la cuenta, no con el tuyo.",
    "Necesitás internet mientras jugás.",
    "No actives la consola como principal ni cambies la contraseña: eso le quita el juego a otro cliente.",
  ],
  "xbox-principal": [
    "Agregá la cuenta en tu Xbox con el correo y la contraseña.",
    "Hacela tu Xbox de inicio: Configuración → General → Personalización → Mi Xbox de inicio.",
    "Después podés jugar desde tu perfil de siempre.",
  ],
  "xbox-secundaria": [
    "Dejá la cuenta iniciada en la consola (puede quedar en segundo plano) y jugá con internet.",
    "No la hagas tu Xbox de inicio ni cambies la contraseña.",
  ],
  "completa": [
    "La cuenta es toda tuya: entrá con el correo y la contraseña en tu consola.",
  ],
};
function purchaseGuideKey(p) {
  const mod = String(p.modality || "").toLowerCase();
  const xbox = /xbox/i.test(p.platform || "");
  if (mod === "bundle" || mod === "individual" || /switch|nintendo/i.test(p.platform || "")) return "completa";
  if (mod.startsWith("secund")) return xbox ? "xbox-secundaria" : "ps-secundaria";
  if (mod === "principal") return xbox ? "xbox-principal" : "ps-principal";
  return "";
}
// Ícono de copiar (SVG en línea, sin pedir nada a la red).
const COPY_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M16 1H6a2 2 0 0 0-2 2v12h2V3h10V1zm3 4H10a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H10V7h9v14z"/></svg>`;

function purchaseCardHTML(p, open = false) {
  const date = new Date(p.purchase_date + "T00:00:00").toLocaleDateString("es-CR", {
    year: "numeric", month: "short", day: "numeric",
  });
  const title = (p.game_name || "").trim() || (p.games || "").split("\n")[0].trim() || "Cuenta de juego";
  const modLabel = p.modality ? `<span class="cart-modality ${escapeAttr(p.modality)}">${escapeHtml(modalityLabel(p.platform, p.modality))}</span>` : "";
  const cover = p.cover
    ? `<img class="pc-cover" src="${escapeAttr(p.cover)}" alt="" width="80" height="80" loading="lazy" decoding="async" data-fallback="cover" data-fallback-text="${escapeAttr(p.platform || "")}">`
    : `<span class="pc-cover pc-cover--none">${escapeHtml(p.platform || "")}</span>`;
  const guide = PURCHASE_GUIDES[purchaseGuideKey(p)] || [];
  const codes = String(p.verifier_codes || "").split("\n").map(x => x.trim()).filter(Boolean);
  const otherGames = String(p.games || "").split("\n").map(x => x.trim()).filter(Boolean)
    .filter(g => { const a = normalizeSearch(g).trim(), t = normalizeSearch(title); return a && !t.startsWith(a) && !a.startsWith(t); });
  const waMsg = `Hola Rey Midas, necesito ayuda con mi compra de ${title} (${p.platform}${p.modality ? " · " + modalityLabel(p.platform, p.modality) : ""}). Cuenta: ${p.account_email}`;
  const field = (label, value, { secret = false, copy = true } = {}) => `
    <div class="pc-field">
      <span class="pc-label">${label}</span>
      <div class="pc-value-row">
        <code class="pc-value${secret ? " is-secret" : ""}" data-secret="${secret ? "1" : ""}" data-value="${escapeAttr(value)}">${secret ? "••••••••" : escapeHtml(value)}</code>
        ${secret ? `<button type="button" class="pc-btn" data-reveal aria-label="Mostrar ${label.toLowerCase()}">Mostrar</button>` : ""}
        ${copy ? `<button type="button" class="pc-btn pc-copy" data-copy-value="${escapeAttr(value)}" aria-label="Copiar ${label.toLowerCase()}">${COPY_ICON}<span>Copiar</span></button>` : ""}
      </div>
    </div>`;
  return `
    <details class="purchase-card pc"${open ? " open" : ""}>
      <summary class="pc-head">
        ${cover}
        <div class="pc-main">
          <h3 class="pc-title">${escapeHtml(title)}</h3>
          <div class="pc-tags">
            <span class="cart-platform">${escapeHtml(p.platform)}</span>
            ${modLabel}
            ${p.is_redemption ? `<span class="cofre-badge">${COIN_IMG} Canje del Cofre</span>` : ""}
            ${esVentaVip(p) ? `<span class="vip-badge">⭐ VIP</span>` : ""}
          </div>
          <time class="pc-date">Comprado el ${escapeHtml(date)}</time>
        </div>
        <span class="pc-toggle"><span class="pc-toggle-open">Ver datos de acceso</span><span class="pc-toggle-close">Ocultar</span><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M7 10l5 5 5-5z"/></svg></span>
      </summary>
      <div class="pc-body">
        <div class="pc-fields">
          ${field("Correo de la cuenta", p.account_email)}
          ${field("Contraseña", p.account_password || "", { secret: true })}
          ${codes.length ? codigosClienteHTML(p.id, codes) : ""}
        </div>
        ${otherGames.length ? `<div class="pc-games"><span class="pc-label">También incluye</span><ul>${otherGames.map(g => `<li>${escapeHtml(g)}</li>`).join("")}</ul></div>` : ""}
        ${esVentaVip(p) ? `<p class="pc-vip">⭐ <strong>Cuenta VIP</strong>: esta cuenta es solo tuya, no la compartimos con nadie.</p>` : ""}
        ${notasSinVip(p.notes) ? `<p class="pc-notes">${escapeHtml(notasSinVip(p.notes))}</p>` : ""}
        ${guide.length ? `<div class="pc-guide"><span class="pc-label">Cómo jugar · ${escapeHtml(modalityLabel(p.platform, p.modality) || "Cuenta completa")}</span><ol>${guide.map(g => `<li>${escapeHtml(g)}</li>`).join("")}</ol></div>` : ""}
        <a class="pc-help" href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(waMsg)}" target="_blank" rel="noopener">¿Problemas con esta cuenta? Escribinos por WhatsApp</a>
      </div>
    </details>
  `;
}

// Códigos de verificación del cliente: Sony acepta cada uno UNA sola vez.
// "Ya lo usé" lo saca de la compra y trae otro (api/purchases.js codigo-usado).
function codigosClienteHTML(ventaId, codes) {
  return `
    <div class="pc-field pc-codes" data-venta="${escapeAttr(ventaId)}">
      <span class="pc-label">Códigos de verificación (${codes.length})</span>
      <p class="pc-codes-hint">Cada código sirve <b>una sola vez</b>. Cuando uses uno, tocá <b>Ya lo usé</b> y te damos otro.</p>
      <ul class="pc-codes-list">
        ${codes.map(c => `<li>
          <code class="pc-value is-secret" data-value="${escapeAttr(c)}">••••••</code>
          <button type="button" class="pc-btn pc-copy" data-copy-value="${escapeAttr(c)}" aria-label="Copiar código">${COPY_ICON}<span>Copiar</span></button>
          <button type="button" class="pc-btn pc-cod-usado" data-cod-usado="${escapeAttr(c)}">Ya lo usé</button>
        </li>`).join("")}
      </ul>
      <button type="button" class="pc-btn" data-codes-reveal>Mostrar códigos</button>
    </div>`;
}
document.addEventListener("click", async (e) => {
  const rev = e.target.closest("[data-codes-reveal]");
  if (rev) {
    const box = rev.closest(".pc-codes");
    const show = !box.classList.contains("is-shown");
    box.classList.toggle("is-shown", show);
    box.querySelectorAll(".pc-value").forEach(v => { v.textContent = show ? v.dataset.value : "••••••"; v.classList.toggle("is-secret", !show); });
    rev.textContent = show ? "Ocultar códigos" : "Mostrar códigos";
    return;
  }
  const b = e.target.closest("[data-cod-usado]");
  if (!b) return;
  const box = b.closest(".pc-codes");
  const codigo = b.dataset.codUsado;
  if (!confirm(`¿Ya usaste el código ${codigo}? Sony no lo acepta dos veces: lo sacamos de tu lista y te damos otro.`)) return;
  b.disabled = true;
  try {
    const r = await apiPost("/api/purchases", { action: "codigo-usado", purchase_id: box.dataset.venta, codigo });
    const shown = box.classList.contains("is-shown");
    const tmp = document.createElement("div");
    tmp.innerHTML = r.codigos.length ? codigosClienteHTML(box.dataset.venta, r.codigos) : `<div class="pc-field pc-codes"><span class="pc-label">Códigos de verificación</span><p class="pc-codes-hint">Ya no te quedan códigos. Escribinos por WhatsApp y te ayudamos.</p></div>`;
    const nuevo = tmp.firstElementChild;
    box.replaceWith(nuevo);
    if (shown && r.codigos.length) nuevo.querySelector("[data-codes-reveal]").click();
    showToast(r.repuestos ? "Listo: te dimos un código nuevo ✓"
      : r.motivo === "tope" ? "Listo. Ya recibiste el máximo de códigos: si necesitás otro, escribinos por WhatsApp."
      : r.motivo === "sin-libres" ? "Listo. Estamos generando códigos nuevos para esta cuenta: escribinos por WhatsApp si lo necesitás ya."
      : "Listo ✓", r.repuestos || !r.motivo ? "success" : "error");
  } catch (err) {
    b.disabled = false;
    showToast(err.message || "No se pudo marcar el código", "error");
  }
});

// Mostrar/ocultar contraseña y códigos; copiar con botón.
document.addEventListener("click", (e) => {
  const reveal = e.target.closest("[data-reveal]");
  if (reveal) {
    const v = reveal.parentElement.querySelector(".pc-value");
    const showing = v.dataset.shown === "1";
    v.textContent = showing ? "••••••••" : v.dataset.value;
    v.dataset.shown = showing ? "" : "1";
    v.classList.toggle("is-secret", showing);
    reveal.textContent = showing ? "Mostrar" : "Ocultar";
    return;
  }
  const copy = e.target.closest("[data-copy-value]");
  if (copy) {
    const text = copy.dataset.copyValue;
    const ok = () => {
      showToast("Copiado ✓");
      copy.classList.add("is-done");
      setTimeout(() => copy.classList.remove("is-done"), 1200);
    };
    try { navigator.clipboard.writeText(text).then(ok, () => showToast("No se pudo copiar: mantené presionado el texto")); }
    catch { showToast("No se pudo copiar: mantené presionado el texto"); }
  }
});

document.addEventListener("click", (e) => {
  const el = e.target.closest(".copy-able");
  if (!el) return;
  const text = el.dataset.copy;
  navigator.clipboard?.writeText(text).then(() => showToast("Copiado al portapapeles"));
});

async function renderAdmin() {
  setPageMeta("Admin | Rey Midas Digitales");
  if (!currentUser) { navigate("/login"); return; }
  if (!currentUser.is_admin) {
    app.innerHTML = `
      <section class="container empty-state">
        <h2>Sin permisos</h2>
        <p>Tu cuenta no tiene acceso al panel de administración.</p>
        <a class="cta" href="/">Volver al inicio</a>
      </section>
    `;
    return;
  }
  app.innerHTML = `
    <section class="container admin-page">
      <h1>Panel Admin</h1>

      <nav class="admin-tabs" role="tablist" aria-label="Secciones del panel">
        <button type="button" class="admin-tab is-active" data-tab="clientes" role="tab" aria-selected="true">👤 Clientes</button>
        <button type="button" class="admin-tab" data-tab="compras" role="tab" aria-selected="false">🛒 Compras</button>
        <button type="button" class="admin-tab" data-tab="ventas" role="tab" aria-selected="false">💰 Ventas</button>
        <button type="button" class="admin-tab" data-tab="canje" role="tab" aria-selected="false"><img class="tab-coin" src="/assets/coin.png" alt="" aria-hidden="true"> Canje</button>

        <button type="button" class="admin-tab" data-tab="bundles" role="tab" aria-selected="false">📦 Bundles</button>
        <button type="button" class="admin-tab" data-tab="ocultos" role="tab" aria-selected="false">🚫 Ocultos</button>
        <button type="button" class="admin-tab" data-tab="ranking" role="tab" aria-selected="false">🏆 Ranking</button>
        <button type="button" class="admin-tab" data-tab="avisos" role="tab" aria-selected="false">🔔 Avisos</button>
        <button type="button" class="admin-tab" data-tab="tarjeta" role="tab" aria-selected="false">👑 Tarjeta</button>
        <button type="button" class="admin-tab" data-tab="asistente" role="tab" aria-selected="false">🤖 Asistente</button>
      </nav>

      <div class="admin-panel is-active" data-panel="clientes" role="tabpanel">
      <form id="createClientForm" class="admin-form create-client">
        <h2>Crear cliente nuevo</h2>
        <div class="row">
          <label>Email del cliente
            <input name="email" type="email" required placeholder="cliente@ejemplo.com">
          </label>
          <label>Nombre completo (opcional)
            <input name="full_name" type="text" placeholder="Juan Pérez">
          </label>
        </div>
        <div class="row">
          <label>Contraseña inicial
            <input name="password" type="text" required placeholder="Contraseña inicial" minlength="6">
          </label>
          <label>Celular
            <input name="phone" type="tel" placeholder="8888-8888" autocomplete="off">
          </label>
          <label>Consola
            <select name="console">
              <option value="">— Seleccionar —</option>
              <option value="PS5">PS5</option>
              <option value="PS4">PS4</option>
              <option value="XBOX">XBOX</option>
              <option value="NINTENDO">NINTENDO</option>
            </select>
          </label>
        </div>
        <button type="submit">Crear cuenta</button>
        <p id="createClientStatus" class="form-status"></p>
      </form>

      <div class="admin-list">
        <h2>Buscar cliente</h2>
        <div class="admin-filters">
          <label class="af-field af-term">
            <span>Nombre / Apellido</span>
            <input id="clientSearchName" type="text" placeholder="Ej: Pérez" autocomplete="off">
          </label>
          <label class="af-field">
            <span>Celular</span>
            <input id="clientSearchPhone" type="text" placeholder="8888-8888" autocomplete="off">
          </label>
          <label class="af-field af-term">
            <span>Email</span>
            <input id="clientSearchEmail" type="text" placeholder="cliente@ejemplo.com" autocomplete="off">
          </label>
          <div class="af-actions">
            <button id="clientSearchClear" type="button" hidden>✕ Limpiar</button>
          </div>
        </div>
        <div id="clientSearchResults"></div>
      </div>
      <div id="clientDetailCard" class="client-profile-card" hidden></div>
      <div id="clientDetailPurchases"></div>
      </div>

      <div class="admin-panel" data-panel="compras" role="tabpanel" hidden>
      <section class="lotengo" aria-label="¿Lo tengo? Buscar cupos libres de un juego">
        <div class="lotengo-bar">
          <label class="af-field af-term">
            <span>🔎 ¿Lo tengo?</span>
            <input id="loTengoQ" type="search" placeholder="Escribí el juego que te piden: gta, spiderman 2, fc 26…" autocomplete="off">
          </label>
          <label class="af-field">
            <span>Consola</span>
            <select id="loTengoFam">
              <option value="">Todas</option>
              <option value="PlayStation">PlayStation</option>
              <option value="Xbox">Xbox</option>
              <option value="Nintendo">Nintendo</option>
            </select>
          </label>
        </div>
        <div id="loTengoRes" class="lotengo-res" hidden></div>
      </section>
      <div id="dosPasosAviso" class="canjes-revisar" hidden></div>
      <div id="codigosAgotados" class="canjes-revisar" hidden></div>
      <div id="canjesRevisar" class="canjes-revisar" hidden></div>
      <div class="admin-grid">
        <form id="purchaseForm" class="admin-form">
          <h2>Cargar nueva compra</h2>
          <div class="pf-client-field">
            <span class="pf-client-label">Cliente</span>
            <div id="pfSearchRow" class="admin-filters">
              <label class="af-field">
                <span>Código</span>
                <input type="text" id="pfSearchCode" placeholder="RM-0001" autocomplete="off">
              </label>
              <label class="af-field af-term">
                <span>Email</span>
                <input type="text" id="pfSearchEmail" placeholder="cliente@ejemplo.com" autocomplete="off">
              </label>
              <label class="af-field af-term">
                <span>Nombre</span>
                <input type="text" id="pfSearchName" placeholder="Nombre o apellido" autocomplete="off">
              </label>
            </div>
            <div id="pfClientResults" class="pf-client-results" hidden></div>
            <div id="pfClientSelected" class="pf-client-selected" hidden></div>
            <input type="hidden" name="client_email" id="clientSelect">
          </div>
          <div class="row">
            <label>Fecha de compra
              <input name="purchase_date" type="date" required value="${new Date().toISOString().slice(0,10)}">
            </label>
            <label>Plataforma
              <select name="platform" required>
                <option value="PS5">PS5</option>
                <option value="PS4">PS4</option>
                <option value="PS3">PS3</option>
                <option value="Xbox">Xbox</option>
                <option value="Switch">Switch</option>
              </select>
            </label>
            <label>Modalidad
              <select name="modality">
                <option value="">—</option>
                <option value="principal">Principal</option>
                <option value="secundaria">Secundaria</option>
                <option value="bundle">Bundle</option>
                <option value="individual">Individual</option>
              </select>
            </label>
            <label>Monto pagado (₡)
              <input name="amount" type="number" min="0" step="1" inputmode="numeric" placeholder="Ej: 12000">
            </label>
          </div>
          <div class="pf-acc-field">
            <label>Cuenta vendida (juego o correo)
              <input name="account_email" id="pfAccountEmail" type="text" required autocomplete="off" placeholder="Escribí el juego (gta, fc 26…) o el correo de la cuenta">
            </label>
            <div id="pfAccountSuggest" class="pf-acc-suggest" hidden></div>
          </div>
          <div id="pfSlots" class="pf-slots" hidden></div>
          <label>Contraseña de la cuenta
            <input name="account_password" type="text" required>
          </label>
          <label>Nombre del juego titular
            <input name="game_name" type="text" placeholder="Ej: God of War Ragnarök">
          </label>
          <div id="pfGameHint" class="pf-game-hint" hidden></div>
          <label>Juegos incluidos en la cuenta
            <textarea name="games" rows="4" placeholder="Uno por línea"></textarea>
          </label>
          <label class="checkbox-label">
            <input name="publicar_bundle" type="checkbox" checked>
            📦 Si es una cuenta nueva con 2 o más juegos, publicarla sola en Bundles (precio = monto de esta venta)
          </label>
          <label>Códigos de verificación de la CUENTA (2FA)
            <textarea name="verifier_codes" rows="3" placeholder="Solo si es una cuenta nueva o generaste un set nuevo en Sony. Uno por línea."></textarea>
            <span class="field-hint">Van a la bóveda de la cuenta (solo vos los ves). Al cliente se le entregan los de abajo.</span>
          </label>
          <label>Códigos para el cliente
            <select name="codigos_entregar">
              <option value="2" selected>2 códigos</option>
              <option value="1">1 código</option>
              <option value="3">3 códigos</option>
              <option value="0">Ninguno</option>
            </select>
          </label>
          <label>Notas (opcional)
            <textarea name="notes" rows="2"></textarea>
          </label>
          <p class="field-hint pf-moneda-hint">${COIN_IMG} Toda venta le suma <b>1 moneda</b> al cliente sola: no hay que marcar nada.</p>
          <label class="checkbox-label">
            <input name="is_redemption" type="checkbox">
            🎁 Es un CANJE: el cliente cambia sus 7 monedas por este juego gratis (le QUITA 7, no suma)
          </label>
          <label class="checkbox-label">
            <input name="vip" type="checkbox">
            ⭐ Cuenta VIP (la cuenta es solo de este cliente: no se vende a nadie más ni suma a Entrega inmediata)
          </label>
          <button type="submit">Guardar compra</button>
          <p id="purchaseFormStatus" class="form-status"></p>
          <div id="pfEntregaMsg" class="pf-entrega" hidden></div>
        </form>

        <div class="admin-list">
          <h2>Compras</h2>
          <div class="admin-filters">
            <label class="af-field af-term">
              <span>Cliente / Código</span>
              <input id="filterTerm" type="text" placeholder="Email o RM-0001…">
            </label>
            <label class="af-field">
              <span>Consola</span>
              <select id="filterConsole">
                <option value="">Todas</option>
                <option value="PS5">PS5</option>
                <option value="PS4">PS4</option>
                <option value="PS3">PS3</option>
                <option value="Xbox">Xbox</option>
                <option value="Switch">Switch</option>
              </select>
            </label>
            <label class="af-field">
              <span>Fecha de compra</span>
              <input id="filterDate" type="date">
            </label>
            <div class="af-actions">
              <button id="filterApply" type="button">Filtrar</button>
              <button id="filterClear" type="button" hidden>✕ Limpiar</button>
            </div>
          </div>
          <div id="clientProfileCard" class="client-profile-card" hidden></div>
          <div id="adminPurchases">Cargando...</div>
        </div>
      </div>
      </div>

      <div class="admin-panel" data-panel="ventas" role="tabpanel" hidden>
        <div class="sales-views" role="group" aria-label="Vista de ventas">
          <button type="button" class="sv-btn is-active" data-sview="resumen">📈 Resumen por fecha</button>
          <button type="button" class="sv-btn" data-sview="cuentas">🎮 Por cuenta y juego</button>
        </div>
        <div class="sales-inv" data-sview-panel="cuentas" hidden>
          <div class="inv-filters">
            <label class="af-field inv-q">
              <span>Buscar</span>
              <input id="invQ" type="search" placeholder="Correo de la cuenta, juego, cliente o RM-0001" autocomplete="off">
            </label>
            <label class="af-field">
              <span>Ver</span>
              <select id="invView">
                <option value="cuenta">Por cuenta</option>
                <option value="juego">Por juego</option>
              </select>
            </label>
            <label class="af-field">
              <span>Consola</span>
              <select id="invFam">
                <option value="">Todas</option>
                <option value="PlayStation">PlayStation</option>
                <option value="Xbox">Xbox</option>
                <option value="Nintendo">Nintendo</option>
              </select>
            </label>
            <label class="af-field">
              <span>Región</span>
              <select id="invRegion"><option value="">Todas</option></select>
            </label>
            <label class="af-field">
              <span>Origen</span>
              <select id="invOrigen">
                <option value="">Todas</option>
                <option value="nueva">Nuevas (sistema)</option>
                <option value="excel">Anteriores (Excel)</option>
              </select>
            </label>
            <label class="af-field">
              <span>Disponibilidad</span>
              <select id="invState">
                <option value="">Todas</option>
                <option value="libres">Con libres</option>
                <option value="llenas">Llenas</option>
                <option value="ps4">PS4 libre</option>
                <option value="ps5">PS5 libre</option>
                <option value="sec">Secundaria libre</option>
                <option value="ps5only">Solo PS5 (3 cupos)</option>
                <option value="cross">PS4 y PS5 (5 cupos)</option>
                <option value="unknown">Juego sin identificar</option>
                <option value="pendiente">Sin recuperar la inversión</option>
                <option value="recuperada">Inversión recuperada</option>
                <option value="sincosto">Sin costo cargado</option>
              </select>
            </label>
            <label class="af-field">
              <span>Vendidas desde</span>
              <input id="invFrom" type="date">
            </label>
            <label class="af-field">
              <span>Hasta</span>
              <input id="invTo" type="date">
            </label>
            <label class="af-field">
              <span>Ordenar</span>
              <select id="invSort">
                <option value="crc">Más vendido (₡)</option>
                <option value="count">Más ventas</option>
                <option value="free">Más libres</option>
                <option value="profit">Más ganancia</option>
                <option value="pending">Más por recuperar</option>
                <option value="recent">Venta más reciente</option>
                <option value="az">A → Z</option>
              </select>
            </label>
            <div class="af-actions">
              <button id="invClear" type="button">✕ Limpiar</button>
              <button id="invReload" type="button">↻ Actualizar</button>
              <button id="invNewAccount" type="button" class="inv-new">＋ Cuenta</button>
            </div>
          </div>
          <p class="inv-rules">Cupos según el catálogo: juego de <b>PS4</b> (o PS5/PS4) = 5 ventas (PS4 Primaria 1 y 2, PS5 Primaria 1 y 2, Secundaria) · <b>solo PS5</b> = 3 (PS5 Primaria 1 y 2, Secundaria) · <b>Xbox</b> = 2 (Principal y Segundo plano) · <b>Nintendo</b> = 1 (la cuenta completa, bundle). "Individual" o "Bundle" llenan la cuenta.</p>
          <div id="invReport" class="sales-body"><p class="sr-loading">Cargando cuentas…</p></div>
        </div>
        <div class="sales-report" data-sview-panel="resumen">
          <div class="sales-controls">
            <div class="sales-presets" role="group" aria-label="Rangos rápidos">
              <button type="button" class="sr-preset" data-range="today">Hoy</button>
              <button type="button" class="sr-preset" data-range="week">Últimos 7 días</button>
              <button type="button" class="sr-preset is-active" data-range="month">Este mes</button>
              <button type="button" class="sr-preset" data-range="year">Este año</button>
            </div>
            <div class="sales-range">
              <label class="af-field">
                <span>Desde</span>
                <input id="salesFrom" type="date">
              </label>
              <label class="af-field">
                <span>Hasta</span>
                <input id="salesTo" type="date">
              </label>
              <button id="salesApply" type="button">Ver ventas</button>
            </div>
          </div>
          <div id="salesReport" class="sales-body">Elegí un rango para ver las ventas.</div>
        </div>
      </div>

      <div class="admin-panel" data-panel="ranking" role="tabpanel" hidden>
        <h2>🏆 Ranking de embajadores</h2>
        <label>Mes <select id="adminRankingMes"></select></label>
        <div id="adminRanking"></div>
      </div>

      <div class="admin-panel" data-panel="tarjeta" role="tabpanel" hidden>
        <h2>👑 Tarjeta del Rey</h2>
        <div id="adminTarjeta"></div>
      </div>

      <div class="admin-panel" data-panel="avisos" role="tabpanel" hidden>
        <h2>🔔 Avisos para los clientes</h2>
        <p class="field-hint">Les aparecen en la campanita 🔔 de la tienda (con sesión iniciada) y en /avisos.</p>
        <div class="avisos-plantillas" id="avisosPlantillas"></div>
        <form id="avisoForm" class="aviso-form">
          <div class="aviso-form-fila">
            <label class="aviso-form-icono">Ícono <input name="icono" maxlength="8" placeholder="📣"></label>
            <label class="aviso-form-titulo">Título <input name="titulo" maxlength="120" required placeholder="Ej.: Arrancó el ranking de diciembre"></label>
          </div>
          <label>Mensaje <textarea name="cuerpo" rows="3" maxlength="1000" placeholder="Lo que querés contarles"></textarea></label>
          <div class="aviso-form-fila">
            <label>Botón lleva a
              <input name="enlace" list="avisoEnlaces" placeholder="/ranking">
              <datalist id="avisoEnlaces">
                <option value="/ranking">Ranking</option><option value="/entrega-inmediata">Entrega inmediata</option>
                <option value="/ofertas">Ofertas</option><option value="/cofre">Cofre de Oro</option>
                <option value="/combo">Combos</option><option value="/bundles/PS">Bundles PS</option><option value="/mi-cuenta">Mi cuenta</option>
              </datalist>
            </label>
            <label>Texto del botón <input name="boton" maxlength="40" placeholder="Ver"></label>
          </div>
          <div class="aviso-form-fila">
            <label>Para
              <select name="para"><option value="">Todos los clientes</option><option value="rm">Un cliente (código RM)</option></select>
            </label>
            <label class="aviso-form-rm" hidden>Código RM <input name="rm" placeholder="RM0083"></label>
            <label>Se quita solo a los
              <select name="dias"><option value="0">No se quita</option><option value="3">3 días</option><option value="7" selected>7 días</option><option value="15">15 días</option><option value="30">30 días</option></select>
            </label>
          </div>
          <button type="submit" class="login-submit-btn">Publicar aviso</button>
          <p class="form-status" id="avisoStatus"></p>
        </form>
        <h3>Publicados</h3>
        <div id="adminAvisos"></div>
      </div>

      <div class="admin-panel" data-panel="asistente" role="tabpanel" hidden>
        <div class="asis">
          <h2>Acceso del asistente</h2>
          <p class="asis-lead">Un acceso con permisos limitados para que Claude cargue ventas por vos cuando se lo pidas.</p>
          <div class="asis-cols">
            <div class="asis-box ok">
              <h3>Puede</h3>
              <ul>
                <li>Ver las cuentas y sus cupos (sin contraseñas)</li>
                <li>Buscar un cliente por su código RM (solo ve el nombre)</li>
                <li>Cargar ventas</li>
                <li>Registrar y editar cuentas</li>
                <li>Crear correos @reymidascr.com para cuentas nuevas</li>
                <li>Leer los correos de PlayStation de esas cuentas (códigos de verificación)</li>
              </ul>
            </div>
            <div class="asis-box no">
              <h3>No puede</h3>
              <ul>
                <li>Borrar ni editar ventas</li>
                <li>Ver la lista de clientes, sus correos o teléfonos</li>
                <li>Leer contraseñas o códigos</li>
                <li>Entrar al panel ni a la cuenta de nadie</li>
              </ul>
            </div>
          </div>
          <form id="asisForm" class="asis-form">
            <label class="af-field"><span>Nota (para reconocerlo)</span><input id="asisNota" type="text" maxlength="120" value="Asistente Claude"></label>
            <button type="submit" class="asis-create">Crear acceso (90 días)</button>
          </form>
          <div id="asisToken" class="asis-token" hidden></div>
          <h3 class="asis-h3">Accesos</h3>
          <div id="asisList" class="asis-list">Cargando…</div>
        </div>
      </div>

      <div class="admin-panel" data-panel="canje" role="tabpanel" hidden>
      <div class="admin-grid admin-bundles">
        <form id="cofreGameForm" class="admin-form">
          <h2 id="cofreGameFormTitle">Agregar juego al canje</h2>
          <p class="field-hint">Estos son los juegos gratis que el cliente puede canjear con ${COFRE_META} monedas del Cofre de Oro.</p>
          <input type="hidden" name="id" id="cofreGameId">
          <input type="hidden" name="match" id="cofreGameMatch">
          <div class="row">
            <label>Título del juego
              <input name="title" id="cofreGameTitle" type="text" required placeholder="Ej: God of War Ragnarök">
            </label>
            <label>Consola
              <select name="platform" id="cofreGamePlatform" required>
                <option value="PS5">PS5</option>
                <option value="PS4">PS4</option>
                <option value="PS3">PS3</option>
                <option value="Xbox">Xbox</option>
                <option value="Switch">Switch</option>
              </select>
            </label>
          </div>
          <label>Portada — subí una imagen
            <input name="coverFile" id="cofreGameCoverFile" type="file" accept="image/*">
          </label>
          <label>…o pegá un enlace de imagen
            <input name="imageUrl" id="cofreGameImageUrl" type="text" placeholder="https://…/portada.png">
          </label>
          <div id="cofreGameCoverPreviewWrap" class="bundle-cover-preview" hidden>
            <img id="cofreGameCoverPreview" alt="Vista previa portada">
          </div>
          <div class="bundle-form-actions">
            <button type="submit" id="cofreGameSubmitBtn">Agregar al canje</button>
            <button type="button" id="cofreGameCancelBtn" class="cta-secondary" hidden>Cancelar edición</button>
          </div>
          <p id="cofreGameFormStatus" class="form-status"></p>
        </form>

        <div class="admin-list">
          <h2>Juegos en el canje</h2>
          <p class="field-hint">Los cambios aparecen en <a href="/cofre" target="_blank" rel="noopener">/cofre</a> en 2–3 minutos (cuando se publica en Banahosting).</p>
          <div id="adminCofreGamesList">Cargando...</div>
        </div>
      </div>
      </div>

      <div class="admin-panel" data-panel="ofertas" role="tabpanel" hidden>
      <div class="admin-grid admin-bundles">
        <form id="ofertaForm" class="admin-form">
          <h2 id="ofertaFormTitle">Agregar oferta VIP</h2>
          <p class="field-hint">Estas ofertas aparecen en la sección <a href="/vip" target="_blank" rel="noopener">Ofertas de Oportunidad VIP</a>.</p>
          <input type="hidden" name="id" id="ofertaId">
          <input type="hidden" name="match" id="ofertaMatch">
          <div class="row">
            <label>Título del juego
              <input name="title" id="ofertaTitle" type="text" required placeholder="Ej: EA Sports FC 26">
            </label>
            <label>Consola
              <select name="platform" id="ofertaPlatform" required>
                <option value="PS5">PS5</option>
                <option value="PS4">PS4</option>
                <option value="PS4/PS5">PS4 y PS5</option>
                <option value="Xbox">Xbox</option>
              </select>
            </label>
          </div>
          <div class="row">
            <label>Precio cuenta primaria (₡)
              <input name="priceCRC_principal" id="ofertaPrincipal" type="number" min="0" step="1" placeholder="Ej: 22000">
            </label>
            <label id="ofertaSecundariaLabel">Precio cuenta secundaria (₡)
              <input name="priceCRC_secundaria" id="ofertaSecundaria" type="number" min="0" step="1" placeholder="Ej: 15000">
            </label>
          </div>
          <label>Precio regular (₡) — opcional
            <input name="priceCRC_regular" id="ofertaRegular" type="number" min="0" step="1" placeholder="Ej: 35000">
            <small class="field-hint">Si lo llenás, se muestra automáticamente cuánto ahorra el cliente (precio regular − precio de oferta más bajo).</small>
          </label>
          <label>Portada — subí una imagen
            <input name="coverFile" id="ofertaCoverFile" type="file" accept="image/*">
          </label>
          <label>…o pegá un enlace de imagen
            <input name="imageUrl" id="ofertaImageUrl" type="text" placeholder="https://…/portada.png">
          </label>
          <div id="ofertaCoverPreviewWrap" class="bundle-cover-preview" hidden>
            <img id="ofertaCoverPreview" alt="Vista previa portada">
          </div>
          <label>Descripción (opcional)
            <textarea name="description" id="ofertaDescription" rows="3" placeholder="Detalle corto de la oferta, condiciones, etc."></textarea>
          </label>
          <div class="bundle-form-actions">
            <button type="submit" id="ofertaSubmitBtn">Agregar oferta</button>
            <button type="button" id="ofertaCancelBtn" class="cta-secondary" hidden>Cancelar edición</button>
          </div>
          <p id="ofertaFormStatus" class="form-status"></p>
        </form>

        <div class="admin-list">
          <h2>Ofertas publicadas</h2>
          <p class="field-hint">Los cambios aparecen en <a href="/vip" target="_blank" rel="noopener">Ofertas VIP</a> en 2–3 minutos (cuando se publica en Banahosting).</p>
          <div id="adminOfertasList">Cargando...</div>
        </div>
      </div>
      </div>

      <div class="admin-panel" data-panel="ocultos" role="tabpanel" hidden>
        <div class="admin-list">
          <h2>Productos ocultos del catálogo</h2>
          <p class="field-hint">
            Estos productos <strong>siguen en el catálogo</strong>, solo no se muestran en la web: son monedas del
            juego, pases de temporada, DLC suelto o cosas sin precio. Si ves acá un <strong>juego de verdad</strong>,
            copiá su título y agregalo a <code>always-show.json</code> (campo <code>alwaysShow</code>) para que vuelva a
            aparecer. Nada se borra: quitarlo de esa lista lo vuelve a ocultar.
          </p>
          <div class="admin-filters">
            <label class="af-field af-term">
              <span>Buscar</span>
              <input id="ocultosSearch" type="text" placeholder="Nombre del producto…" autocomplete="off">
            </label>
            <label class="af-field">
              <span>Motivo</span>
              <select id="ocultosMotivo">
                <option value="">Todos</option>
                <option value="Moneda del juego">Moneda del juego</option>
                <option value="Pase de temporada">Pase de temporada</option>
                <option value="DLC">DLC</option>
                <option value="Precio en ₡0">Precio en ₡0</option>
              </select>
            </label>
          </div>
          <div id="ocultosMeta" class="bundles-meta"></div>
          <div id="ocultosList"></div>
        </div>
      </div>

      <div class="admin-panel" data-panel="bundles" role="tabpanel" hidden>
      <div class="admin-grid admin-bundles">
        <form id="bundleForm" class="admin-form">
          <h2 id="bundleFormTitle">Cargar bundle PS / Xbox</h2>
          <input type="hidden" name="id" id="bundleId">
          <div class="row">
            <label>Plataforma
              <select name="platform" id="bundlePlatform" required>
                <option value="ps">PlayStation</option>
                <option value="xbox">Xbox</option>
              </select>
            </label>
            <label>Precio principal (₡)
              <input name="priceCRC" id="bundlePrice" type="number" min="1000" step="1" required placeholder="25000">
            </label>
            <label>Precio secundaria (₡) — opcional
              <input name="priceCRC_secundaria" id="bundlePriceSec" type="number" min="1000" step="1" placeholder="Vacío = 55 % de la principal">
              <small class="field-hint">No se publica: la web muestra solo la principal. Se usa cuando a la cuenta del bundle le quede solo la secundaria.</small>
            </label>
          </div>
          <div class="row">
            <label>Título (opcional)
              <input name="title" id="bundleTitle" type="text" placeholder="Ej: Mega Bundle PS5 Acción">
            </label>
            <label>Peso total (opcional)
              <input name="totalSize" id="bundleSize" type="text" placeholder="Ej: 180 GB">
            </label>
          </div>
          <label>Descuento (%) — opcional
            <input name="discountPct" id="bundleDiscount" type="number" min="1" max="99" step="1" list="discountPresets" placeholder="Ej: 70">
            <datalist id="discountPresets">
              <option value="50"></option><option value="60"></option>
              <option value="70"></option><option value="80"></option><option value="90"></option>
            </datalist>
            <small class="field-hint">Si lo llenás, aparece automáticamente “Ahorra un X%” + “Oferta por tiempo limitado y única”. Dejalo vacío para no mostrar oferta.</small>
          </label>
          <label>Portada — subí una imagen
            <input name="coverFile" id="bundleCoverFile" type="file" accept="image/*">
          </label>
          <label>…o pegá un enlace de imagen
            <input name="coverUrl" id="bundleCoverUrl" type="text" placeholder="https://…/portada.jpg">
          </label>
          <div id="bundleCoverPreviewWrap" class="bundle-cover-preview" hidden>
            <img id="bundleCoverPreview" alt="Vista previa portada">
          </div>
          <label>Juegos incluidos
            <textarea name="games" id="bundleGames" rows="8" required placeholder="Uno por línea. Opcional el peso después de una barra:&#10;God of War Ragnarök | 90 gb&#10;Spider-Man 2&#10;Hogwarts Legacy | 75 gb"></textarea>
            <small class="field-hint">Un juego por línea. Si querés, agregá el peso después de “ | ” (ej: <code>God of War | 90 gb</code>).</small>
          </label>
          <div class="bundle-form-actions">
            <button type="submit" id="bundleSubmitBtn">Guardar bundle</button>
            <button type="button" id="bundleCancelBtn" class="cta-secondary" hidden>Cancelar edición</button>
          </div>
          <p id="bundleFormStatus" class="form-status"></p>
        </form>

        <div class="admin-list">
          <h2>Bundles publicados</h2>
          <p class="field-hint">Los cambios aparecen en la web pública en 2–3 minutos (cuando se publica en Banahosting).</p>
          <div id="adminBundlesList">Cargando...</div>
        </div>
      </div>
      </div>
    </section>
  `;
  setupAdminTabs();
  document.getElementById("purchaseForm").addEventListener("submit", handleAdminSubmit);
  document.getElementById("createClientForm").addEventListener("submit", handleCreateClient);
  document.getElementById("filterApply").addEventListener("click", doAdminFilter);
  document.getElementById("filterTerm").addEventListener("keydown", e => { if (e.key === "Enter") doAdminFilter(); });
  document.getElementById("filterConsole").addEventListener("change", doAdminFilter);
  document.getElementById("filterDate").addEventListener("change", doAdminFilter);
  document.getElementById("filterClear").addEventListener("click", clearAdminFilter);
  document.getElementById("bundleForm").addEventListener("submit", handleBundleSubmit);
  document.getElementById("bundleCancelBtn").addEventListener("click", resetBundleForm);
  document.getElementById("bundleCoverFile").addEventListener("change", previewBundleCover);
  document.getElementById("bundleCoverUrl").addEventListener("input", previewBundleCover);
  document.getElementById("cofreGameForm").addEventListener("submit", handleCofreGameSubmit);
  document.getElementById("cofreGameCancelBtn").addEventListener("click", resetCofreGameForm);
  document.getElementById("cofreGameCoverFile").addEventListener("change", previewCofreGameCover);
  document.getElementById("cofreGameImageUrl").addEventListener("input", previewCofreGameCover);
  document.getElementById("ofertaForm").addEventListener("submit", handleOfertaSubmit);
  document.getElementById("ofertaCancelBtn").addEventListener("click", resetOfertaForm);
  document.getElementById("ofertaCoverFile").addEventListener("change", previewOfertaCover);
  document.getElementById("ofertaImageUrl").addEventListener("input", previewOfertaCover);
  document.getElementById("ofertaPlatform").addEventListener("change", updateOfertaSecundariaLabel);
  updateOfertaSecundariaLabel();
  setupSalesReport();
  setupInventory();
  setupPurchaseAccountPicker();
  setupLoTengo();
  setupClientSearch();
  setupPurchaseClientPicker();
  setupOcultos();
  loadAdminPurchases();
  loadClientsCache();
  loadAdminBundles();
  loadCofreGamesAdmin();
  loadOfertasAdmin();
}

// ===== Bundles PS / Xbox (admin) =====
let adminBundlesCache = { ps: [], xbox: [] };

async function loadAdminBundles() {
  const box = document.getElementById("adminBundlesList");
  if (!box) return;
  try {
    const data = await apiPost("/api/bundles", { action: "list" });
    adminBundlesCache = { ps: data.ps || [], xbox: data.xbox || [] };
    renderAdminBundles();
  } catch (err) {
    box.innerHTML = `<p class="form-status error">No se pudieron cargar los bundles: ${escapeHtml(err.message)}</p>`;
  }
}

function renderAdminBundles() {
  const box = document.getElementById("adminBundlesList");
  if (!box) return;
  const rows = [];
  for (const platform of ["ps", "xbox"]) {
    for (const b of adminBundlesCache[platform]) {
      rows.push(`
        <div class="admin-bundle-row">
          <div class="abr-thumb">${b.coverUrl ? `<img src="${escapeAttr(b.coverUrl)}" alt="" loading="lazy">` : `<span class="abr-noimg">sin portada</span>`}</div>
          <div class="abr-info">
            <strong>${b.title ? escapeHtml(b.title) : `Bundle ${escapeHtml(b.id)}`}</strong>
            <span class="abr-meta">${platform === "ps" ? "PlayStation" : "Xbox"} · ${b.games?.length || 0} juegos · ${formatCRC(b.priceCRC)}${b.discountPct ? ` · −${b.discountPct}%` : ""}</span>
            ${bundleCuentasHTML(b.id)}
          </div>
          <div class="abr-actions">
            <button type="button" class="admin-edit" data-edit-bundle="${escapeAttr(platform)}:${escapeAttr(b.id)}" title="Editar">✎</button>
            <button type="button" class="admin-del" data-del-bundle="${escapeAttr(platform)}:${escapeAttr(b.id)}" title="Eliminar">×</button>
          </div>
        </div>
      `);
    }
  }
  box.innerHTML = rows.length ? rows.join("") : `<p class="field-hint">Todavía no cargaste ningún bundle.</p>`;
  box.querySelectorAll("[data-edit-bundle]").forEach(btn => {
    btn.addEventListener("click", () => editBundle(...btn.dataset.editBundle.split(":")));
  });
  box.querySelectorAll("[data-del-bundle]").forEach(btn => {
    btn.addEventListener("click", () => deleteBundle(...btn.dataset.delBundle.split(":")));
  });
  box.querySelectorAll("[data-bundle-sell]").forEach(btn => {
    btn.addEventListener("click", () => invSellSlot(btn.dataset.bundleSell));
  });
  // Las cuentas enlazadas salen del inventario: si no estaba cargado, se carga y se repinta.
  if (!invLoaded) loadInventory().then(() => renderAdminBundles()).catch(() => {});
}

// Cuenta(s) del inventario enlazadas a un bundle ("Web: BPS005" en sus notas):
// correo, cupos libres y un botón para vender desde ahí.
function bundleCuentasHTML(id) {
  if (!invLoaded) return `<span class="abr-meta abr-acc">Cuenta: cargando…</span>`;
  const accs = invAccounts().filter(a => a.bundleId && a.bundleId.toUpperCase() === String(id).toUpperCase());
  if (!accs.length) return `<span class="abr-meta abr-acc">Sin cuenta enlazada (poné "Web: ${escapeHtml(id)}" en las notas de la cuenta)</span>`;
  return accs.map(a => `<span class="abr-meta abr-acc">Cuenta: <b>${escapeHtml(a.email)}</b> · ${a.freeTotal ? `${a.freeTotal} ${a.freeTotal === 1 ? "libre" : "libres"}` : "llena"}
    ${a.freeTotal ? `<button type="button" class="pc-btn" data-bundle-sell="${escapeAttr(a.key)}">＋ Vender</button>` : ""}</span>`).join("");
}

function gamesToText(games) {
  return (games || []).map(g => g.size ? `${g.name} | ${g.size}` : g.name).join("\n");
}

function parseGamesText(text) {
  return String(text || "")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const i = line.indexOf("|");
      if (i === -1) return { name: line, size: "" };
      return { name: line.slice(0, i).trim(), size: line.slice(i + 1).trim() };
    })
    .filter(g => g.name);
}

function editBundle(platform, id) {
  const b = (adminBundlesCache[platform] || []).find(x => String(x.id) === String(id));
  if (!b) return;
  document.getElementById("bundleId").value = b.id;
  document.getElementById("bundlePlatform").value = platform;
  document.getElementById("bundlePrice").value = b.priceCRC_principal || b.priceCRC || "";
  document.getElementById("bundlePriceSec").value = b.priceCRC_secundaria || "";
  document.getElementById("bundleTitle").value = b.title || "";
  document.getElementById("bundleSize").value = b.totalSize || "";
  document.getElementById("bundleDiscount").value = b.discountPct || "";
  document.getElementById("bundleCoverUrl").value = b.coverUrl || "";
  document.getElementById("bundleCoverFile").value = "";
  document.getElementById("bundleGames").value = gamesToText(b.games);
  document.getElementById("bundleFormTitle").textContent = `Editar bundle ${b.id}`;
  document.getElementById("bundleSubmitBtn").textContent = "Guardar cambios";
  document.getElementById("bundleCancelBtn").hidden = false;
  previewBundleCover();
  document.getElementById("bundleForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

function resetBundleForm() {
  const form = document.getElementById("bundleForm");
  if (form) form.reset();
  document.getElementById("bundleId").value = "";
  document.getElementById("bundleFormTitle").textContent = "Cargar bundle PS / Xbox";
  document.getElementById("bundleSubmitBtn").textContent = "Guardar bundle";
  document.getElementById("bundleCancelBtn").hidden = true;
  document.getElementById("bundleFormStatus").textContent = "";
  previewBundleCover();
}

function previewBundleCover() {
  const wrap = document.getElementById("bundleCoverPreviewWrap");
  const img = document.getElementById("bundleCoverPreview");
  if (!wrap || !img) return;
  const file = document.getElementById("bundleCoverFile").files[0];
  const url = document.getElementById("bundleCoverUrl").value.trim();
  if (file) {
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; wrap.hidden = false; };
    reader.readAsDataURL(file);
  } else if (url) {
    img.src = url; wrap.hidden = false;
  } else {
    img.removeAttribute("src"); wrap.hidden = true;
  }
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function handleBundleSubmit(e) {
  e.preventDefault();
  const status = document.getElementById("bundleFormStatus");
  const btn = document.getElementById("bundleSubmitBtn");
  status.className = "form-status";
  status.textContent = "Guardando…";
  btn.disabled = true;
  try {
    const platform = document.getElementById("bundlePlatform").value;
    const games = parseGamesText(document.getElementById("bundleGames").value);
    if (!games.length) throw new Error("Agregá al menos un juego.");
    const bundle = {
      id: document.getElementById("bundleId").value.trim(),
      priceCRC: document.getElementById("bundlePrice").value,
      priceCRC_secundaria: document.getElementById("bundlePriceSec").value.trim(),
      title: document.getElementById("bundleTitle").value.trim(),
      totalSize: document.getElementById("bundleSize").value.trim(),
      discountPct: document.getElementById("bundleDiscount").value.trim(),
      coverUrl: document.getElementById("bundleCoverUrl").value.trim(),
      games,
    };
    const payload = { action: "save", platform, bundle };
    const file = document.getElementById("bundleCoverFile").files[0];
    if (file) {
      if (file.size > 3 * 1024 * 1024) throw new Error("La imagen es muy pesada (máx ~3 MB). Reducila e intentá de nuevo.");
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
      payload.coverFile = { dataBase64: await readFileAsBase64(file), ext };
    }
    const data = await apiPost("/api/bundles", payload);
    adminBundlesCache[platform] = data.bundles || [];
    renderAdminBundles();
    resetBundleForm();
    status.className = "form-status success";
    status.textContent = "✓ Bundle guardado. Se publica en la web en ~1 minuto.";
  } catch (err) {
    status.className = "form-status error";
    status.textContent = err.message || "No se pudo guardar.";
  } finally {
    btn.disabled = false;
  }
}

async function deleteBundle(platform, id) {
  const b = (adminBundlesCache[platform] || []).find(x => String(x.id) === String(id));
  const label = b && b.title ? b.title : `Bundle ${id}`;
  if (!confirm(`¿Eliminar “${label}”? Esta acción quita el bundle de la web.`)) return;
  try {
    const data = await apiPost("/api/bundles", { action: "delete", platform, id });
    adminBundlesCache[platform] = data.bundles || [];
    renderAdminBundles();
  } catch (err) {
    alert("No se pudo eliminar: " + err.message);
  }
}

// ===== Listado de canje del Cofre (admin) =====
let adminCofreGames = [];

async function loadCofreGamesAdmin() {
  const box = document.getElementById("adminCofreGamesList");
  if (!box) return;
  try {
    const { games } = await apiPost("/api/bundles", { action: "cofre-list" });
    adminCofreGames = games || [];
    renderCofreGamesAdmin();
  } catch (err) {
    box.innerHTML = `<p class="form-status error">No se pudo cargar el listado de canje: ${escapeHtml(err.message)}</p>`;
  }
}

function renderCofreGamesAdmin() {
  const box = document.getElementById("adminCofreGamesList");
  if (!box) return;
  if (!adminCofreGames.length) {
    box.innerHTML = `<p class="field-hint">Todavía no hay juegos en el canje. Agregá el primero con el formulario.</p>`;
    return;
  }
  box.innerHTML = adminCofreGames.map(g => `
    <div class="admin-bundle-row">
      <div class="abr-thumb">${g.imageUrl ? `<img src="${escapeAttr(g.imageUrl)}" alt="" loading="lazy">` : `<span class="abr-noimg">sin portada</span>`}</div>
      <div class="abr-info">
        <strong>${escapeHtml(g.title)}</strong>
        <span class="abr-meta">${escapeHtml(g.platform || "")}</span>
      </div>
      <div class="abr-actions">
        <button type="button" class="admin-edit" data-edit-cofre="${escapeAttr(g.id)}" title="Editar">✎</button>
        <button type="button" class="admin-del" data-del-cofre="${escapeAttr(g.id)}" title="Eliminar">×</button>
      </div>
    </div>
  `).join("");
  box.querySelectorAll("[data-edit-cofre]").forEach(btn => {
    btn.addEventListener("click", () => editCofreGame(btn.dataset.editCofre));
  });
  box.querySelectorAll("[data-del-cofre]").forEach(btn => {
    btn.addEventListener("click", () => deleteCofreGame(btn.dataset.delCofre));
  });
}

function editCofreGame(id) {
  const g = adminCofreGames.find(x => String(x.id) === String(id));
  if (!g) return;
  document.getElementById("cofreGameId").value = g.id || "";
  document.getElementById("cofreGameMatch").value = g.id || g.title || "";
  document.getElementById("cofreGameTitle").value = g.title || "";
  document.getElementById("cofreGamePlatform").value = g.platform || "PS4";
  document.getElementById("cofreGameImageUrl").value = g.imageUrl || "";
  document.getElementById("cofreGameCoverFile").value = "";
  document.getElementById("cofreGameFormTitle").textContent = `Editar “${g.title}”`;
  document.getElementById("cofreGameSubmitBtn").textContent = "Guardar cambios";
  document.getElementById("cofreGameCancelBtn").hidden = false;
  previewCofreGameCover();
  document.getElementById("cofreGameForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

function resetCofreGameForm() {
  const form = document.getElementById("cofreGameForm");
  if (form) form.reset();
  document.getElementById("cofreGameId").value = "";
  document.getElementById("cofreGameMatch").value = "";
  document.getElementById("cofreGameFormTitle").textContent = "Agregar juego al canje";
  document.getElementById("cofreGameSubmitBtn").textContent = "Agregar al canje";
  document.getElementById("cofreGameCancelBtn").hidden = true;
  document.getElementById("cofreGameFormStatus").textContent = "";
  previewCofreGameCover();
}

function previewCofreGameCover() {
  const wrap = document.getElementById("cofreGameCoverPreviewWrap");
  const img = document.getElementById("cofreGameCoverPreview");
  if (!wrap || !img) return;
  const file = document.getElementById("cofreGameCoverFile").files[0];
  const url = document.getElementById("cofreGameImageUrl").value.trim();
  if (file) {
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; wrap.hidden = false; };
    reader.readAsDataURL(file);
  } else if (url) {
    img.src = url; wrap.hidden = false;
  } else {
    img.removeAttribute("src"); wrap.hidden = true;
  }
}

async function handleCofreGameSubmit(e) {
  e.preventDefault();
  const status = document.getElementById("cofreGameFormStatus");
  const btn = document.getElementById("cofreGameSubmitBtn");
  status.className = "form-status";
  status.textContent = "Guardando…";
  btn.disabled = true;
  try {
    const game = {
      id: document.getElementById("cofreGameId").value.trim(),
      match: document.getElementById("cofreGameMatch").value.trim(),
      title: document.getElementById("cofreGameTitle").value.trim(),
      platform: document.getElementById("cofreGamePlatform").value,
      imageUrl: document.getElementById("cofreGameImageUrl").value.trim(),
    };
    if (!game.title) throw new Error("El título es obligatorio.");
    const payload = { action: "cofre-save", game };
    const file = document.getElementById("cofreGameCoverFile").files[0];
    if (file) {
      if (file.size > 3 * 1024 * 1024) throw new Error("La imagen es muy pesada (máx ~3 MB). Reducila e intentá de nuevo.");
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
      payload.imageFile = { dataBase64: await readFileAsBase64(file), ext };
    }
    const data = await apiPost("/api/bundles", payload);
    adminCofreGames = data.games || [];
    renderCofreGamesAdmin();
    resetCofreGameForm();
    status.className = "form-status success";
    status.textContent = "✓ Guardado. Se publica en /cofre en ~1 minuto.";
  } catch (err) {
    status.className = "form-status error";
    status.textContent = err.message || "No se pudo guardar.";
  } finally {
    btn.disabled = false;
  }
}

async function deleteCofreGame(id) {
  const g = adminCofreGames.find(x => String(x.id) === String(id));
  const label = g ? g.title : "este juego";
  if (!confirm(`¿Quitar “${label}” del listado de canje?`)) return;
  try {
    const data = await apiPost("/api/bundles", { action: "cofre-delete", match: g ? (g.id || g.title) : id });
    adminCofreGames = data.games || [];
    renderCofreGamesAdmin();
  } catch (err) {
    alert("No se pudo eliminar: " + err.message);
  }
}

// ===== Ofertas de Oportunidad VIP (admin) =====
let adminOfertas = [];

// En PS la segunda cuenta se llama "secundaria"; en Xbox, "segundo plano".
function updateOfertaSecundariaLabel() {
  const sel = document.getElementById("ofertaPlatform");
  const label = document.getElementById("ofertaSecundariaLabel");
  if (!sel || !label) return;
  const isXbox = sel.value === "Xbox";
  const txt = isXbox ? "Precio segundo plano / offline (₡)" : "Precio cuenta secundaria (₡)";
  // Reemplazamos solo el nodo de texto inicial, sin tocar el <input>.
  label.childNodes[0].nodeValue = txt + "\n              ";
}

async function loadOfertasAdmin() {
  const box = document.getElementById("adminOfertasList");
  if (!box) return;
  try {
    const { items } = await apiPost("/api/bundles", { action: "oferta-list" });
    adminOfertas = items || [];
    renderOfertasAdmin();
  } catch (err) {
    box.innerHTML = `<p class="form-status error">No se pudieron cargar las ofertas: ${escapeHtml(err.message)}</p>`;
  }
}

function ofertaSavings(o) {
  const offers = [o.priceCRC_principal, o.priceCRC_secundaria].filter(n => n != null && n > 0);
  if (!o.priceCRC_regular || o.priceCRC_regular <= 0 || !offers.length) return 0;
  const best = Math.min(...offers);
  const diff = o.priceCRC_regular - best;
  return diff > 0 ? diff : 0;
}

function renderOfertasAdmin() {
  const box = document.getElementById("adminOfertasList");
  if (!box) return;
  if (!adminOfertas.length) {
    box.innerHTML = `<p class="field-hint">Todavía no hay ofertas. Agregá la primera con el formulario.</p>`;
    return;
  }
  box.innerHTML = adminOfertas.map(o => {
    const ahorro = ofertaSavings(o);
    const isXbox = o.platform === "Xbox";
    const secLabel = isXbox ? "Segundo plano" : "Secundaria";
    const prices = [
      o.priceCRC_principal != null ? `Primaria ${formatCRC(o.priceCRC_principal)}` : "",
      o.priceCRC_secundaria != null ? `${secLabel} ${formatCRC(o.priceCRC_secundaria)}` : "",
    ].filter(Boolean).join(" · ");
    return `
    <div class="admin-bundle-row">
      <div class="abr-thumb">${o.imageUrl ? `<img src="${escapeAttr(o.imageUrl)}" alt="" loading="lazy">` : `<span class="abr-noimg">sin portada</span>`}</div>
      <div class="abr-info">
        <strong>${escapeHtml(o.title)}</strong>
        <span class="abr-meta">${escapeHtml(o.platform || "")}${prices ? " — " + escapeHtml(prices) : ""}</span>
        ${ahorro ? `<span class="abr-meta">Ahorro: ${formatCRC(ahorro)}</span>` : ""}
      </div>
      <div class="abr-actions">
        <button type="button" class="admin-edit" data-edit-oferta="${escapeAttr(o.id)}" title="Editar">✎</button>
        <button type="button" class="admin-del" data-del-oferta="${escapeAttr(o.id)}" title="Eliminar">×</button>
      </div>
    </div>`;
  }).join("");
  box.querySelectorAll("[data-edit-oferta]").forEach(btn => {
    btn.addEventListener("click", () => editOferta(btn.dataset.editOferta));
  });
  box.querySelectorAll("[data-del-oferta]").forEach(btn => {
    btn.addEventListener("click", () => deleteOferta(btn.dataset.delOferta));
  });
}

function editOferta(id) {
  const o = adminOfertas.find(x => String(x.id) === String(id));
  if (!o) return;
  document.getElementById("ofertaId").value = o.id || "";
  document.getElementById("ofertaMatch").value = o.id || o.title || "";
  document.getElementById("ofertaTitle").value = o.title || "";
  document.getElementById("ofertaPlatform").value = o.platform || "PS5";
  document.getElementById("ofertaPrincipal").value = o.priceCRC_principal != null ? o.priceCRC_principal : "";
  document.getElementById("ofertaSecundaria").value = o.priceCRC_secundaria != null ? o.priceCRC_secundaria : "";
  document.getElementById("ofertaRegular").value = o.priceCRC_regular != null ? o.priceCRC_regular : "";
  document.getElementById("ofertaImageUrl").value = o.imageUrl || "";
  document.getElementById("ofertaDescription").value = o.description || "";
  document.getElementById("ofertaCoverFile").value = "";
  document.getElementById("ofertaFormTitle").textContent = `Editar “${o.title}”`;
  document.getElementById("ofertaSubmitBtn").textContent = "Guardar cambios";
  document.getElementById("ofertaCancelBtn").hidden = false;
  updateOfertaSecundariaLabel();
  previewOfertaCover();
  document.getElementById("ofertaForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

function resetOfertaForm() {
  const form = document.getElementById("ofertaForm");
  if (form) form.reset();
  document.getElementById("ofertaId").value = "";
  document.getElementById("ofertaMatch").value = "";
  document.getElementById("ofertaFormTitle").textContent = "Agregar oferta VIP";
  document.getElementById("ofertaSubmitBtn").textContent = "Agregar oferta";
  document.getElementById("ofertaCancelBtn").hidden = true;
  document.getElementById("ofertaFormStatus").textContent = "";
  updateOfertaSecundariaLabel();
  previewOfertaCover();
}

function previewOfertaCover() {
  const wrap = document.getElementById("ofertaCoverPreviewWrap");
  const img = document.getElementById("ofertaCoverPreview");
  if (!wrap || !img) return;
  const file = document.getElementById("ofertaCoverFile").files[0];
  const url = document.getElementById("ofertaImageUrl").value.trim();
  if (file) {
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; wrap.hidden = false; };
    reader.readAsDataURL(file);
  } else if (url) {
    img.src = url; wrap.hidden = false;
  } else {
    img.removeAttribute("src"); wrap.hidden = true;
  }
}

async function handleOfertaSubmit(e) {
  e.preventDefault();
  const status = document.getElementById("ofertaFormStatus");
  const btn = document.getElementById("ofertaSubmitBtn");
  status.className = "form-status";
  status.textContent = "Guardando…";
  btn.disabled = true;
  try {
    const oferta = {
      id: document.getElementById("ofertaId").value.trim(),
      match: document.getElementById("ofertaMatch").value.trim(),
      title: document.getElementById("ofertaTitle").value.trim(),
      platform: document.getElementById("ofertaPlatform").value,
      priceCRC_principal: document.getElementById("ofertaPrincipal").value.trim(),
      priceCRC_secundaria: document.getElementById("ofertaSecundaria").value.trim(),
      priceCRC_regular: document.getElementById("ofertaRegular").value.trim(),
      imageUrl: document.getElementById("ofertaImageUrl").value.trim(),
      description: document.getElementById("ofertaDescription").value.trim(),
    };
    if (!oferta.title) throw new Error("El título es obligatorio.");
    if (!oferta.priceCRC_principal && !oferta.priceCRC_secundaria) {
      throw new Error("Poné al menos un precio (primaria o secundaria).");
    }
    const payload = { action: "oferta-save", oferta };
    const file = document.getElementById("ofertaCoverFile").files[0];
    if (file) {
      if (file.size > 3 * 1024 * 1024) throw new Error("La imagen es muy pesada (máx ~3 MB). Reducila e intentá de nuevo.");
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
      payload.imageFile = { dataBase64: await readFileAsBase64(file), ext };
    }
    const data = await apiPost("/api/bundles", payload);
    adminOfertas = data.items || [];
    renderOfertasAdmin();
    resetOfertaForm();
    status.className = "form-status success";
    status.textContent = "✓ Guardado. Se publica en Ofertas VIP en ~1 minuto.";
  } catch (err) {
    status.className = "form-status error";
    status.textContent = err.message || "No se pudo guardar.";
  } finally {
    btn.disabled = false;
  }
}

async function deleteOferta(id) {
  const o = adminOfertas.find(x => String(x.id) === String(id));
  const label = o ? o.title : "esta oferta";
  if (!confirm(`¿Quitar “${label}” de las Ofertas VIP?`)) return;
  try {
    const data = await apiPost("/api/bundles", { action: "oferta-delete", match: o ? (o.id || o.title) : id });
    adminOfertas = data.items || [];
    renderOfertasAdmin();
  } catch (err) {
    alert("No se pudo eliminar: " + err.message);
  }
}

async function handleCreateClient(e) {
  e.preventDefault();
  const form = e.target;
  const status = document.getElementById("createClientStatus");
  const fd = new FormData(form);
  const email = String(fd.get("email")).trim().toLowerCase();
  const password = String(fd.get("password"));
  const fullName = String(fd.get("full_name") || "").trim();
  const phone = String(fd.get("phone") || "").trim();
  const consoleVal = String(fd.get("console") || "").trim();

  if (password.length < 6) {
    status.textContent = "La contraseña debe tener al menos 6 caracteres.";
    status.className = "form-status error";
    return;
  }

  status.textContent = "Creando cuenta...";
  status.className = "form-status";
  try {
    const newClient = await apiPost("/api/clients", { action: "create", email, password, full_name: fullName, phone, console: consoleVal });
    const clientIdLabel = newClient.customer_number ? ` (${fmtClientId(newClient.customer_number)})` : "";
    status.innerHTML = `
      ✓ Cuenta creada para <strong>${escapeHtml(email)}</strong>${escapeHtml(clientIdLabel)}.<br>
      Mandale por WhatsApp:<br>
      <code class="copy-able" data-copy="Tu acceso a reymidascr.com — Email: ${email} — Contraseña: ${password}">
        Tu acceso a reymidascr.com — Email: ${email} — Contraseña: ${password}
      </code>
    `;
    status.className = "form-status ok";
    form.querySelector('input[name="email"]').value = "";
    form.querySelector('input[name="full_name"]').value = "";
    form.querySelector('input[name="password"]').value = "";
    form.querySelector('input[name="phone"]').value = "";
    form.querySelector('select[name="console"]').value = "";
    loadClientsCache();
  } catch (err) {
    status.textContent = `Error: ${err.message}`;
    status.className = "form-status error";
  }
}

// Cache en memoria de todos los clientes (para el buscador de "Cargar
// compra" y para la búsqueda de la pestaña Clientes). Se refresca cada vez
// que se crea o edita un cliente.
let allClientsCache = [];

async function loadClientsCache() {
  try {
    const { clients } = await apiPost("/api/clients", { action: "list" });
    allClientsCache = clients || [];
    renderClientSearchResults();
    renderPurchaseClientResults();
  } catch (_) {}
}

// Compara números de celular ignorando formato (espacios, guiones, +506, etc).
function normalizePhone(s) {
  return String(s || "").replace(/\D/g, "");
}

// Filtra el cache de clientes por nombre/apellido (busca en full_name, sin
// tildes ni mayúsculas), celular (solo dígitos) y/o email. Los tres campos
// son opcionales y se combinan con AND; sin ninguno, no muestra nada (evita
// listar cientos de clientes de una).
function filterClientSearch() {
  const name = normalizeSearch(document.getElementById("clientSearchName")?.value.trim() || "");
  const phone = normalizePhone(document.getElementById("clientSearchPhone")?.value || "");
  const email = normalizeSearch(document.getElementById("clientSearchEmail")?.value.trim() || "");
  if (!name && !phone && !email) return null; // sin filtros: no buscar todavía
  return allClientsCache.filter(c => {
    if (name && !normalizeSearch(c.full_name || "").includes(name)) return false;
    if (phone && !normalizePhone(c.phone).includes(phone)) return false;
    if (email && !normalizeSearch(c.email || "").includes(email)) return false;
    return true;
  });
}

function renderClientSearchResults() {
  const box = document.getElementById("clientSearchResults");
  if (!box) return;
  const clearBtn = document.getElementById("clientSearchClear");
  const results = filterClientSearch();
  if (clearBtn) {
    const anyFilter = document.getElementById("clientSearchName")?.value.trim()
      || document.getElementById("clientSearchPhone")?.value.trim()
      || document.getElementById("clientSearchEmail")?.value.trim();
    clearBtn.hidden = !anyFilter;
  }
  if (results === null) {
    box.innerHTML = `<p class="empty-state-small">Escribí un nombre, celular o email para buscar (${allClientsCache.length} clientes en total).</p>`;
    return;
  }
  if (!results.length) {
    box.innerHTML = `<p class="empty-state-small">No se encontraron clientes con ese criterio.</p>`;
    return;
  }
  box.innerHTML = `
    <div class="client-search-list">
      ${results.map(c => `
        <div class="client-search-row" data-email="${escapeAttr(c.email)}">
          <span class="csr-id">${c.customer_number ? escapeHtml(fmtClientId(c.customer_number)) : ""}</span>
          <span class="csr-name">${escapeHtml(c.full_name || "(sin nombre)")}</span>
          <span class="csr-email">${escapeHtml(c.email)}</span>
          <span class="csr-phone">${c.phone ? "📱 " + escapeHtml(c.phone) : ""}</span>
          <span class="csr-console">${c.console ? "🎮 " + escapeHtml(c.console) : ""}</span>
          <button type="button" data-view-client="${escapeAttr(c.email)}">Ver</button>
        </div>
      `).join("")}
    </div>
  `;
  box.querySelectorAll("[data-view-client]").forEach(btn => {
    btn.addEventListener("click", () => loadClientDetail(btn.dataset.viewClient));
  });
}

// Trae el perfil completo + historial de compras (con email/contraseña de
// cada cuenta vendida) de un cliente puntual, y los pinta en la pestaña
// Clientes (contenedores separados de los que usa el filtro de Compras).
async function loadClientDetail(email) {
  const purchasesBox = document.getElementById("clientDetailPurchases");
  if (!purchasesBox) return;
  purchasesBox.innerHTML = "Cargando compras...";
  try {
    const { purchases, client, ajustes } = await apiPost("/api/purchases", { action: "by-client", client_email: email });
    showClientProfile(client, "clientDetailCard");
    renderPurchaseCards(purchases, purchasesBox, () => loadClientDetail(email));
    purchasesBox.insertAdjacentHTML("afterbegin", adminCofreSummaryHTML(purchases, ajustes));
    setupAdminCofreAdjust(purchasesBox, client, () => loadClientDetail(email));
  } catch (err) {
    purchasesBox.innerHTML = `<div class="status error">${escapeHtml(err.message)}</div>`;
  }
}

function setupClientSearch() {
  const inputs = ["clientSearchName", "clientSearchPhone", "clientSearchEmail"];
  let debounce;
  inputs.forEach(id => {
    document.getElementById(id)?.addEventListener("input", () => {
      clearTimeout(debounce);
      debounce = setTimeout(renderClientSearchResults, 150);
    });
  });
  document.getElementById("clientSearchClear")?.addEventListener("click", () => {
    inputs.forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
    document.getElementById("clientDetailCard").hidden = true;
    document.getElementById("clientDetailPurchases").innerHTML = "";
    renderClientSearchResults();
  });
}

// ===== Buscador de cliente en "Cargar nueva compra" =====
// Reemplaza el <select> gigante de antes por 3 campos (código/email/nombre)
// que filtran allClientsCache en vivo — mucho más rápido con muchos clientes.
function filterPurchaseClientPicker() {
  const code = normalizeSearch(document.getElementById("pfSearchCode")?.value.trim() || "");
  const email = normalizeSearch(document.getElementById("pfSearchEmail")?.value.trim() || "");
  const name = normalizeSearch(document.getElementById("pfSearchName")?.value.trim() || "");
  if (!code && !email && !name) return null;
  return allClientsCache.filter(c => {
    if (code && !normalizeSearch(fmtClientId(c.customer_number)).includes(code)) return false;
    if (email && !normalizeSearch(c.email || "").includes(email)) return false;
    if (name && !normalizeSearch(c.full_name || "").includes(name)) return false;
    return true;
  }).slice(0, 8);
}

function renderPurchaseClientResults() {
  const box = document.getElementById("pfClientResults");
  if (!box) return;
  const results = filterPurchaseClientPicker();
  if (results === null) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  if (!results.length) {
    box.innerHTML = `<p class="empty-state-small">Sin resultados.</p>`;
    return;
  }
  box.innerHTML = `
    <div class="client-search-list">
      ${results.map(c => `
        <div class="client-search-row" data-email="${escapeAttr(c.email)}">
          <span class="csr-id">${c.customer_number ? escapeHtml(fmtClientId(c.customer_number)) : ""}</span>
          <span class="csr-name">${escapeHtml(c.full_name || "(sin nombre)")}</span>
          <span class="csr-email">${escapeHtml(c.email)}</span>
        </div>
      `).join("")}
    </div>
  `;
  box.querySelectorAll("[data-email]").forEach(row => {
    row.addEventListener("click", () => selectPurchaseClient(row.dataset.email));
  });
}

function selectPurchaseClient(email) {
  const client = allClientsCache.find(c => c.email === email);
  if (!client) return;
  document.getElementById("clientSelect").value = client.email;
  ["pfSearchCode", "pfSearchEmail", "pfSearchName"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  document.getElementById("pfSearchRow").hidden = true;
  const resultsBox = document.getElementById("pfClientResults");
  resultsBox.hidden = true;
  resultsBox.innerHTML = "";
  const id = client.customer_number ? fmtClientId(client.customer_number) : "";
  const selBox = document.getElementById("pfClientSelected");
  selBox.hidden = false;
  selBox.innerHTML = `
    <span>${escapeHtml([id, client.full_name, client.email].filter(Boolean).join(" — "))}</span>
    <button type="button" id="pfClientChange">✕ Cambiar</button>
  `;
  document.getElementById("pfClientChange").addEventListener("click", clearPurchaseClientSelection);
}

function clearPurchaseClientSelection() {
  document.getElementById("clientSelect").value = "";
  const selBox = document.getElementById("pfClientSelected");
  selBox.hidden = true;
  selBox.innerHTML = "";
  document.getElementById("pfSearchRow").hidden = false;
  document.getElementById("pfSearchCode")?.focus();
}

function setupPurchaseClientPicker() {
  const inputs = ["pfSearchCode", "pfSearchEmail", "pfSearchName"];
  let debounce;
  inputs.forEach(id => {
    document.getElementById(id)?.addEventListener("input", () => {
      clearTimeout(debounce);
      debounce = setTimeout(renderPurchaseClientResults, 150);
    });
  });
}

function renderPurchaseCards(purchases, box, onDelete) {
  if (!purchases?.length) {
    box.innerHTML = `<p class="empty-state-small">No hay compras para mostrar.</p>`;
    return;
  }
  box.innerHTML = purchases.map(p => `
    <div class="admin-purchase">
      <header>
        <strong>${p.app_users?.customer_number ? escapeHtml(fmtClientId(p.app_users.customer_number)) + " · " : ""}${escapeHtml(p.app_users?.email || "?")}</strong>
        <span>${escapeHtml(p.platform)}${p.modality ? " · " + escapeHtml(modalityLabel(p.platform, p.modality)) : ""}${p.is_redemption ? ` · 🎁 canje <b class="cofre-menos">−7</b>` : String(p.purchase_date || "") >= COFRE_START_DATE ? ` · ${COIN_IMG} <b class="cofre-mas">+1</b>` : ""}${p.amount != null ? ` · <strong class="admin-amount">${escapeHtml(formatCRC(p.amount))}</strong>` : ""}</span>
        <time>${escapeHtml(p.purchase_date)}</time>
        <button data-edit-id="${escapeAttr(p.id)}" class="admin-edit" aria-label="Editar" title="Editar">✎</button>
        <button data-del="${escapeAttr(p.id)}" class="admin-del" aria-label="Eliminar" title="Eliminar">×</button>
      </header>
      <p class="admin-account">${escapeHtml(p.account_email)} / ${escapeHtml(p.account_password)}</p>
      ${p.game_name ? `<p class="admin-game-name">🎮 ${escapeHtml(p.game_name)}</p>` : ""}
    </div>
  `).join("");
  box.querySelectorAll("[data-del]").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("¿Eliminar esta compra?")) return;
      try {
        await apiPost("/api/purchases", { action: "delete", id: btn.dataset.del });
        onDelete();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
  box.querySelectorAll("[data-edit-id]").forEach(btn => {
    const p = purchases.find(x => x.id === btn.dataset.editId);
    btn.addEventListener("click", () => openEditModal(p));
  });
}

// La Tarjeta del Rey crea y borra ventas (entrega automática / deshacer):
// Compras, el reporte de Ventas y el inventario se cargaron al entrar a Admin
// y quedarían mostrando lo de antes hasta recargar la página.
function refrescarVentasAdmin() {
  loadAdminPurchases();
  salesReportLoaded = false;
  invLoaded = false;
}

// Una venta pagada nunca es canje (07/12/2026): con monto, la casilla
// "Es un CANJE" se desmarca y se apaga (el servidor lo vuelve a aplicar).
function syncCanjeMonto(form) {
  const monto = form.querySelector('[name="amount"]'), canje = form.querySelector('[name="is_redemption"]');
  if (!monto || !canje) return;
  const pagada = Number(monto.value) > 0;
  if (pagada) canje.checked = false;
  canje.disabled = pagada;
  const lab = canje.closest("label");
  if (lab) lab.title = pagada ? "Una venta pagada siempre suma su moneda: un canje va sin monto." : "";
}
document.addEventListener("input", e => { if (e.target.name === "amount") { const f = e.target.closest("form, dialog"); if (f) syncCanjeMonto(f); } });

// 🔑 Cuentas que se quedaron sin códigos de verificación (07/12/2026): sin
// libres, o con clientes que usaron los suyos y esperan reposición. Al pegar
// un set nuevo en 🔑, los que esperan reciben los suyos solos.
async function revisarCodigosAgotados() {
  const box = document.getElementById("codigosAgotados");
  if (!box) return;
  let d;
  try { d = await apiPost("/api/purchases", { action: "codigos-agotados" }); }
  catch { box.hidden = true; return; }
  const agotadas = d?.agotadas || [], pocas = d?.pocas || [];
  if (!agotadas.length) { box.hidden = true; box.innerHTML = ""; return; }
  const esperan = agotadas.reduce((n, a) => n + a.esperando.length, 0);
  const fila = a => `<div class="cod-agotada">
      <span><b>${escapeHtml(a.correo)}</b> · ${escapeHtml(a.plataforma)} · ${escapeHtml(a.juego || "")}
        · ${a.libres === 0 ? `<b class="cod-cero">0 libres</b>` : `${a.libres} libre`}
        ${a.esperando.length ? `<br><small>⏳ Esperan: ${a.esperando.map(w => `${escapeHtml(fmtClientId(w.rm))}${w.nombre ? " " + escapeHtml(w.nombre) : ""} (le${w.faltan === 1 ? " falta 1" : `s faltan ${w.faltan}`})`).join(" · ")}</small>` : ""}</span>
      <button type="button" class="pc-btn" data-cod-reponer="${escapeAttr(a.correo + "|" + a.plataforma)}">🔑 Cargar códigos nuevos</button>
    </div>`;
  box.hidden = false;
  // Plegado (08/12/2026): la lista era larga y obligaba a bajar para llegar a
  // las ventas. Se abre tocando el título; queda como lo dejó el admin.
  const abierto = box.querySelector("details.aviso-plegable")?.open || false;
  box.innerHTML = `<details class="aviso-plegable"${abierto ? " open" : ""}>
    <summary><strong>🔑 ${agotadas.length} ${agotadas.length === 1 ? "cuenta se quedó" : "cuentas se quedaron"} sin códigos${esperan ? ` · ${esperan} ${esperan === 1 ? "cliente espera" : "clientes esperan"} reposición` : ""}</strong></summary>
    <div class="aviso-lista">
    <p>Generá un set nuevo en Sony y pegalo en la cuenta: los clientes que esperan reciben sus códigos solos.</p>
    ${agotadas.map(fila).join("")}
    ${pocas.length ? `<details class="cod-pocas"><summary>Además, ${pocas.length} ${pocas.length === 1 ? "cuenta tiene" : "cuentas tienen"} 1 solo código libre (la próxima venta recibe uno)</summary>${pocas.map(fila).join("")}</details>` : ""}
    </div></details>`;
  box.querySelectorAll("[data-cod-reponer]").forEach(b => b.addEventListener("click", async () => {
    await openCodigosModal(b.dataset.codReponer);
    const m = document.getElementById("codigosModal");
    m?.addEventListener("close", () => revisarCodigosAgotados(), { once: true });
  }));
}

// Ventas pagadas marcadas como canje: el servidor las corrige solo al abrir
// Compras (una venta pagada siempre suma su moneda) y acá se avisa cuáles.
async function revisarCanjesConMonto() {
  const box = document.getElementById("canjesRevisar");
  if (!box) return;
  let d;
  try { d = await apiPost("/api/purchases", { action: "canjes-con-monto" }); }
  catch { box.hidden = true; return; }
  const ventas = d?.ventas || [];
  if (!ventas.length) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  box.innerHTML = `<details class="aviso-plegable">
    <summary><strong>✅ ${ventas.length} ${ventas.length === 1 ? "venta pagada estaba marcada" : "ventas pagadas estaban marcadas"} como canje: ya ${ventas.length === 1 ? "quedó corregida" : "quedaron corregidas"}</strong></summary>
    <div class="aviso-lista">
    <p>Una venta pagada siempre le suma su moneda al cliente (${COIN_IMG} +1). Se les devolvieron las monedas:</p>
    ${ventas.map(v => `<div>${escapeHtml(v.purchase_date)} · ${escapeHtml(fmtClientId(v.app_users?.customer_number))} ${escapeHtml(v.app_users?.full_name || "")} · ${escapeHtml(v.game_name || "")} · <b>${escapeHtml(formatCRC(v.amount))}</b></div>`).join("")}
    </div></details>
    <button type="button" class="pc-btn" id="canjesOk">Entendido</button>`;
  box.querySelector("#canjesOk").addEventListener("click", () => { box.hidden = true; });
  // La lista de abajo se pidió antes de corregir: se vuelve a pedir.
  loadAdminPurchases.sinCanjes = true;
  loadAdminPurchases();
}

// Aviso arriba de Compras mientras el admin no active la verificación en dos pasos.
let dosPasosRevisado = false;
async function revisarDosPasos() {
  const box = document.getElementById("dosPasosAviso");
  if (!box || dosPasosRevisado) return;
  dosPasosRevisado = true;
  try {
    const st = await apiPost("/api/auth", { action: "2fa-estado" });
    if (st.activo) return;
    box.hidden = false;
    box.innerHTML = `<strong>🔐 Protegé el panel con verificación en dos pasos</strong>
      <p>Hoy con tu contraseña sola se ven todas las cuentas, contraseñas y códigos. Con la verificación en dos pasos también hace falta un código de tu celular.</p>
      <a class="pc-btn" href="/mi-cuenta?seguridad=1" data-route="mi-cuenta">Activarla ahora</a>`;
  } catch { /* nada */ }
}

async function loadAdminPurchases() {
  revisarDosPasos();
  if (loadAdminPurchases.sinCanjes) loadAdminPurchases.sinCanjes = false;
  else revisarCanjesConMonto();
  revisarCodigosAgotados();
  const box = document.getElementById("adminPurchases");
  if (!box) return;
  try {
    const { purchases } = await apiPost("/api/purchases", { action: "list-all" });
    renderPurchaseCards(purchases, box, loadAdminPurchases);
  } catch (err) {
    box.innerHTML = `<div class="status error">${escapeHtml(err.message)}</div>`;
  }
}

// ===== Pestaña "Ocultos": auditoría del filtro automático =====
// El filtro de complementos (isAddOnProduct) y el de precio ₡0 aciertan hoy,
// pero el catálogo se sincroniza a diario con títulos nuevos. Sin poder ver qué
// se ocultó, un error del filtro sería invisible y permanente. Acá se lista todo
// lo descartado para poder revisarlo y rescatarlo vía always-show.json.
const OCULTOS_LIMITE = 300;

function renderOcultos() {
  const box = document.getElementById("ocultosList");
  const meta = document.getElementById("ocultosMeta");
  if (!box) return;
  const q = normalizeSearch(document.getElementById("ocultosSearch")?.value.trim() || "");
  const motivo = document.getElementById("ocultosMotivo")?.value || "";
  const todos = filteredOut || [];
  const list = todos.filter(x =>
    (!motivo || x.motivo === motivo) &&
    (!q || normalizeSearch(x.g?.title || "").includes(q))
  );
  const visibles = list.slice(0, OCULTOS_LIMITE);

  if (meta) {
    const porMotivo = {};
    for (const x of todos) porMotivo[x.motivo] = (porMotivo[x.motivo] || 0) + 1;
    const resumen = Object.entries(porMotivo).sort((a, b) => b[1] - a[1])
      .map(([m, n]) => `${escapeHtml(m)}: ${n}`).join(" · ");
    meta.innerHTML = `Mostrando ${visibles.length} de ${list.length}${list.length !== todos.length ? ` (${todos.length} en total)` : ""}. ${resumen ? `<br>${resumen}` : ""}`;
  }
  if (!visibles.length) {
    box.innerHTML = `<p class="empty-state-small">${todos.length ? "Ningún producto coincide con ese criterio." : "No hay productos ocultos todavía. Entrá al catálogo primero para que cargue."}</p>`;
    return;
  }
  box.innerHTML = `<div class="client-search-list">${visibles.map(x => `
    <div class="client-search-row">
      <span class="csr-id">${escapeHtml(x.motivo)}</span>
      <span class="csr-name">${escapeHtml(x.g?.title || "?")}</span>
      <span class="csr-phone">${escapeHtml(String(x.g?.platform || ""))}</span>
      <span class="csr-console">${x.g?.priceUSD ? "$" + escapeHtml(String(x.g.priceUSD)) : ""}</span>
      <button type="button" class="copy-able" data-copy="${escapeAttr(x.g?.title || "")}">Copiar título</button>
    </div>`).join("")}</div>`;
  box.querySelectorAll("[data-copy]").forEach(btn => {
    btn.addEventListener("click", () => {
      navigator.clipboard?.writeText(btn.dataset.copy || "").then(
        () => showToast("✓ Título copiado — pegalo en always-show.json"),
        () => showToast("No se pudo copiar")
      );
    });
  });
}

function setupOcultos() {
  let t;
  document.getElementById("ocultosSearch")?.addEventListener("input", () => {
    clearTimeout(t); t = setTimeout(renderOcultos, 150);
  });
  document.getElementById("ocultosMotivo")?.addEventListener("change", renderOcultos);
}

// Cambia entre las pestañas Clientes / Compras / Bundles.
function setupAdminTabs() {
  const tabs = Array.from(document.querySelectorAll(".admin-tab"));
  const panels = Array.from(document.querySelectorAll(".admin-panel"));
  tabs.forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      tabs.forEach(t => {
        const on = t === tab;
        t.classList.toggle("is-active", on);
        t.setAttribute("aria-selected", on ? "true" : "false");
      });
      panels.forEach(p => {
        const on = p.dataset.panel === target;
        p.classList.toggle("is-active", on);
        p.hidden = !on;
      });
      // El reporte de ventas se carga la primera vez que se abre la pestaña.
      if (target === "ventas" && !salesReportLoaded) loadSalesReport();
      if (target === "ventas" && salesView === "cuentas" && !invLoaded) loadInventory();
      // La lista de ocultos se arma al abrir la pestaña: depende de que el
      // catálogo ya haya terminado de cargar.
      if (target === "ocultos") renderOcultos();
      if (target === "asistente") loadAsistente();
      if (target === "ranking") loadAdminRanking();
      if (target === "avisos") loadAdminAvisos();
      if (target === "tarjeta") loadAdminTarjeta();
    });
  });
}

// Filtro combinado de Compras: cliente/código + consola + fecha.
async function doAdminFilter() {
  const term = document.getElementById("filterTerm")?.value.trim() || "";
  const platform = document.getElementById("filterConsole")?.value || "";
  const date = document.getElementById("filterDate")?.value || "";
  const box = document.getElementById("adminPurchases");
  if (!box) return;
  // Sin ningún filtro activo → volvemos a la lista reciente.
  if (!term && !platform && !date) { clearAdminFilter(); return; }
  box.innerHTML = "Buscando...";
  document.getElementById("clientProfileCard").hidden = true;
  try {
    const { purchases, client } = await apiPost("/api/purchases", { action: "filter", term, platform, date });
    document.getElementById("filterClear").hidden = false;
    if (client) showClientProfile(client);
    renderPurchaseCards(purchases, box, () => doAdminFilter());
  } catch (err) {
    box.innerHTML = `<div class="status error">${escapeHtml(err.message)}</div>`;
  }
}

function clearAdminFilter() {
  const term = document.getElementById("filterTerm");
  const platform = document.getElementById("filterConsole");
  const date = document.getElementById("filterDate");
  if (term) term.value = "";
  if (platform) platform.value = "";
  if (date) date.value = "";
  document.getElementById("filterClear").hidden = true;
  document.getElementById("clientProfileCard").hidden = true;
  loadAdminPurchases();
}

// ============================================================
// Reporte de Ventas (admin) — historial por fecha, totales por día y por
// mes, desglosado por consola (PS5/PS4/PS3/Xbox/Nintendo).
// ============================================================
const SALES_PLATFORMS = ["PS5", "PS4", "PS3", "Xbox", "Nintendo"];
let salesReportLoaded = false;

// Normaliza cualquier valor de plataforma a uno de los buckets del reporte.
function salesPlatformBucket(platform) {
  const s = String(platform || "").toLowerCase();
  if (s.includes("ps5")) return "PS5";
  if (s.includes("ps4")) return "PS4";
  if (s.includes("ps3")) return "PS3";
  if (s.includes("xbox")) return "Xbox";
  if (s.includes("switch") || s.includes("nintendo")) return "Nintendo";
  return "Otro";
}

function pad2(n) { return String(n).padStart(2, "0"); }
function ymd(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }

// {from, to} en formato YYYY-MM-DD para cada rango rápido.
function salesRangeForPreset(preset) {
  const now = new Date();
  const today = ymd(now);
  if (preset === "today") return { from: today, to: today };
  if (preset === "week") {
    const start = new Date(now);
    start.setDate(now.getDate() - 6);
    return { from: ymd(start), to: today };
  }
  if (preset === "year") {
    return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` };
  }
  // "month" por defecto: del 1° al último día del mes actual.
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return { from: ymd(first), to: ymd(last) };
}

function setupSalesReport() {
  const applyBtn = document.getElementById("salesApply");
  if (!applyBtn) return;
  applyBtn.addEventListener("click", () => { markSalesPresetActive(null); loadSalesReport(); });
  document.querySelectorAll(".sr-preset").forEach(btn => {
    btn.addEventListener("click", () => {
      const { from, to } = salesRangeForPreset(btn.dataset.range);
      document.getElementById("salesFrom").value = from;
      document.getElementById("salesTo").value = to;
      markSalesPresetActive(btn);
      loadSalesReport();
    });
  });
  // Arranca mostrando el mes actual en los inputs.
  const { from, to } = salesRangeForPreset("month");
  document.getElementById("salesFrom").value = from;
  document.getElementById("salesTo").value = to;
}

function markSalesPresetActive(activeBtn) {
  document.querySelectorAll(".sr-preset").forEach(b => b.classList.toggle("is-active", b === activeBtn));
}

async function loadSalesReport() {
  const box = document.getElementById("salesReport");
  if (!box) return;
  const from = document.getElementById("salesFrom").value || "";
  const to = document.getElementById("salesTo").value || "";
  box.innerHTML = `<p class="sr-loading">Cargando ventas…</p>`;
  try {
    const { sales } = await apiPost("/api/purchases", { action: "sales", from, to });
    salesReportLoaded = true;
    renderSalesReport(sales || []);
  } catch (err) {
    box.innerHTML = `<div class="status error">${escapeHtml(err.message)}</div>`;
  }
}

function renderSalesReport(sales) {
  const box = document.getElementById("salesReport");
  if (!box) return;
  if (!sales.length) {
    box.innerHTML = `<div class="sr-empty">No hay ventas registradas en este rango.</div>`;
    return;
  }

  let totalCRC = 0;
  let paidCount = 0;      // ventas con monto > 0 (para el ticket promedio)
  let withoutAmount = 0;  // ventas sin monto y que no son canjes del Cofre
  const platTotals = {};        // bucket -> { count, crc }
  const byDay = new Map();      // 'YYYY-MM-DD' -> { crc, count, plats:{} }
  const byMonth = new Map();    // 'YYYY-MM'    -> { crc, count }

  for (const s of sales) {
    const bucket = salesPlatformBucket(s.platform);
    const amt = (s.amount != null && Number.isFinite(Number(s.amount))) ? Number(s.amount) : 0;
    if (s.amount == null && !s.is_redemption) withoutAmount++;
    if (amt > 0) paidCount++;
    totalCRC += amt;

    if (!platTotals[bucket]) platTotals[bucket] = { count: 0, crc: 0 };
    platTotals[bucket].count++;
    platTotals[bucket].crc += amt;

    const day = String(s.purchase_date);
    const month = day.slice(0, 7);
    if (!byDay.has(day)) byDay.set(day, { crc: 0, count: 0, plats: {} });
    const d = byDay.get(day);
    d.crc += amt; d.count++;
    d.plats[bucket] = (d.plats[bucket] || 0) + 1;

    if (!byMonth.has(month)) byMonth.set(month, { crc: 0, count: 0 });
    const m = byMonth.get(month);
    m.crc += amt; m.count++;
  }

  const platOrder = [...SALES_PLATFORMS, ...Object.keys(platTotals).filter(p => !SALES_PLATFORMS.includes(p))];
  const platChips = platOrder.filter(p => platTotals[p]).map(p => `
    <div class="sr-plat sr-plat-${escapeAttr(p.toLowerCase())}">
      <span class="srp-name">${escapeHtml(p)}</span>
      <span class="srp-crc">${escapeHtml(formatCRC(platTotals[p].crc))}</span>
      <span class="srp-count">${platTotals[p].count} ${platTotals[p].count === 1 ? "venta" : "ventas"}</span>
    </div>`).join("");

  const ticket = paidCount ? Math.round(totalCRC / paidCount) : 0;

  const monthRows = [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, m]) => {
    const label = new Date(month + "-01T00:00:00").toLocaleDateString("es-CR", { month: "long", year: "numeric" });
    return `<tr><td>${escapeHtml(label)}</td><td class="sr-num">${m.count}</td><td class="sr-num sr-crc">${escapeHtml(formatCRC(m.crc))}</td></tr>`;
  }).join("");

  const dayRows = [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, d]) => {
    const label = new Date(day + "T00:00:00").toLocaleDateString("es-CR", { weekday: "short", day: "2-digit", month: "short" });
    const tags = platOrder.filter(p => d.plats[p]).map(p =>
      `<span class="sr-tag sr-tag-${escapeAttr(p.toLowerCase())}">${escapeHtml(p)} · ${d.plats[p]}</span>`).join("");
    return `<tr>
      <td>${escapeHtml(label)}</td>
      <td class="sr-daytags">${tags}</td>
      <td class="sr-num">${d.count}</td>
      <td class="sr-num sr-crc">${escapeHtml(formatCRC(d.crc))}</td>
    </tr>`;
  }).join("");

  box.innerHTML = `
    <div class="sr-kpis">
      <div class="sr-kpi sr-kpi-total">
        <span class="srk-label">Total vendido</span>
        <strong class="srk-value">${escapeHtml(formatCRC(totalCRC))}</strong>
      </div>
      <div class="sr-kpi">
        <span class="srk-label">Ventas</span>
        <strong class="srk-value">${sales.length}</strong>
      </div>
      <div class="sr-kpi">
        <span class="srk-label">Ticket promedio</span>
        <strong class="srk-value">${escapeHtml(formatCRC(ticket))}</strong>
      </div>
    </div>
    ${withoutAmount ? `<p class="sr-warn">⚠️ ${withoutAmount} ${withoutAmount === 1 ? "venta no tiene" : "ventas no tienen"} monto registrado (no suman al total). Editalas en la pestaña Compras para incluir el monto.</p>` : ""}

    <h3 class="sr-h3">Por consola</h3>
    <div class="sr-plats">${platChips}</div>

    <h3 class="sr-h3">Por mes</h3>
    <div class="sr-tablewrap">
      <table class="sr-table">
        <thead><tr><th>Mes</th><th class="sr-num">Ventas</th><th class="sr-num">Total</th></tr></thead>
        <tbody>${monthRows}</tbody>
      </table>
    </div>

    <h3 class="sr-h3">Por día</h3>
    <div class="sr-tablewrap">
      <table class="sr-table">
        <thead><tr><th>Día</th><th>Consolas</th><th class="sr-num">Ventas</th><th class="sr-num">Total</th></tr></thead>
        <tbody>${dayRows}</tbody>
      </table>
    </div>
  `;
}

// ============================================================
// Ventas por cuenta y juego (admin) — agrupa TODAS las compras por el correo
// de la cuenta vendida (o por juego), suma lo vendido y calcula los cupos
// libres con un cupo fijo por cuenta (editable, se guarda en el navegador).
// ============================================================
let salesView = "resumen";
let invLoaded = false;
let invRows = [];
let invCuentas = [];   // cuentas registradas (tabla cuentas); null = falta la migración
let invAccCache = null;
function invAccounts() {
  if (!invAccCache) invAccCache = invBuildAccounts();
  return invAccCache;
}
// Después de crear/editar/borrar una venta: la próxima vez se recarga.
function invMarkStale() {
  invLoaded = false;
  invAccCache = null;
}
// Una cuenta es correo + plataforma: el mismo correo puede ser una cuenta de
// PlayStation y otra de Xbox. `ref` es la clave "correo|Plataforma" (a.key) o
// un correo suelto; con correo suelto y `fam`, gana la de esa plataforma.
function invRef(ref) {
  const [email, fam = ""] = String(ref || "").split("|");
  return { email: email.trim(), fam };
}
function invFamKey(platform) {
  const f = invFamily(platform);
  return f === "Otro" ? "PlayStation" : f;
}
function invFindAccount(ref, fam = "") {
  const r = invRef(ref);
  const e = r.email.toLowerCase();
  if (!e) return null;
  const mias = invAccounts().filter(a => a.email.toLowerCase() === e);
  const f = r.fam || fam;
  return (f && mias.find(a => a.family === f)) || mias[0] || null;
}
const INV_LIMIT = 200;
// Cupos por cuenta según el tipo de juego (reglas del negocio):
//   PS4 / PS5-PS4 → 5: PS4 Primaria 1-2, PS5 Primaria 1-2, Secundaria (una sola, PS4 o PS5)
//   solo PS5      → 3: PS5 Primaria 1-2, Secundaria
//   Xbox          → 3: Primaria 1-2, Segundo plano
//   Nintendo      → 1: la cuenta completa (bundle), una sola venta
const INV_CUPOS = {
  cross: { ps4: 2, ps5: 2, sec: 1 },
  ps5only: { ps5: 2, sec: 1 },
  xbox: { pri: 1, sec: 1 }, // Xbox: se vende 2 veces, Principal y Segundo plano (22/11/2026)
  // PlayStation Plus (Essential/Extra/Deluxe/Premium): 2 principales, en la
  // consola que sea (dos PS5, dos PS4 o una de cada). Sin secundaria.
  psplus: { pri: 2 },
  nintendo: { full: 1 },
};
// Cuentas de membresía PlayStation Plus: se reconocen por el nombre.
const INV_PSPLUS_RE = /playstation\s*plus|\bps\s*plus\b|\bpsplus\b/i;
function invSlotLabel(k, family) {
  if (k === "ps4") return "PS4 · Primaria";
  if (k === "ps5") return "PS5 · Primaria";
  if (k === "pri") return "Principal";
  if (k === "full") return "Cuenta completa";
  if (k === "sec") return family === "Xbox" ? "Segundo plano" : "Secundaria";
  return k;
}
const INV_SLOT_SHORT = { ps4: "PS4", ps5: "PS5", pri: "Primaria", sec: "Secundaria / 2º plano" };

function invFamily(platform) {
  const s = String(platform || "").toLowerCase();
  if (/ps\d|playstation/.test(s)) return "PlayStation";
  if (s.includes("xbox")) return "Xbox";
  if (s.includes("switch") || s.includes("nintendo")) return "Nintendo";
  return "Otro";
}

// Qué cupo ocupa una venta: "full" (la cuenta entera), "sec", "ps4", "ps5" o "pri".
// ⭐ Cuenta VIP: la marca va en las notas de la venta (igual que VIP_RE en
// api/purchases.js). La cuenta es de un solo cliente: no suma cupos a nada.
const VIP_MARCA = "⭐ Cuenta VIP";
const VIP_RE = /⭐?\s*Cuenta\s+VIP\b/i;
const esVentaVip = p => VIP_RE.test(String(p?.notes || ""));
const notasSinVip = n => String(n || "").replace(new RegExp(VIP_RE.source + "\\s*[·\\-–]?\\s*", "gi"), "").trim();
function invSlotOf(p) {
  if (esVentaVip(p)) return "full";
  const mod = String(p.modality || "").toLowerCase();
  if (mod === "individual" || mod === "bundle") return "full";
  if (invFamily(p.platform) === "Nintendo") return "full"; // Nintendo: siempre la cuenta entera
  if (mod.startsWith("secund")) return "sec";
  if (invFamily(p.platform) === "PlayStation") {
    const s = String(p.platform || "").toLowerCase();
    if (s.includes("ps5")) return "ps5";
    if (s.includes("ps4")) return "ps4";
    return "pri"; // PS3: no ocupa los cupos PS4/PS5
  }
  return "pri";
}

function invAmount(p) {
  const n = Number(p.amount);
  return p.amount != null && Number.isFinite(n) ? n : 0;
}

// Limpia un título para comparar: sin acentos, ™®, paréntesis ni palabras de
// edición ("Standar", "Deluxe", "Edición"...). "Grand Theft Auto VI Standar"
// y "Grand Theft Auto VI" quedan iguales.
const INV_EDITION_WORDS = new Set(("standard standar estandar edition edicion edition deluxe ultimate digital gold " +
  "premium complete completa definitive definitiva juego del ano game of the year goty launch lanzamiento " +
  "version ps4 ps5 playstation playstation4 playstation5 y and de la el the for para cross gen bundle " +
  "exclusivo exclusive xbox series xs").split(" "));
function invCleanTitle(t) {
  return normalizeSearch(t)
    .replace(/[™®©]/g, "")
    .replace(/\bgta\b/g, "grand theft auto")
    .replace(/\bcod\b/g, "call of duty")
    .replace(/\brdr\s*2\b/g, "red dead redemption 2")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\([^)]*$/, " ") // paréntesis sin cerrar: "… PS4 y PS5 (Juego"
    .replace(/[^a-z0-9]+/g, " ")
    .trim().split(/\s+/);
}
// Memorizado: se llama miles de veces con los mismos títulos del catálogo.
const invTitleKeyMemo = new Map();
function invTitleKey(t) {
  const s = String(t ?? "");
  let k = invTitleKeyMemo.get(s);
  if (k === undefined) {
    k = invCleanTitle(s).filter(w => w && !INV_EDITION_WORDS.has(w)).join(" ");
    if (invTitleKeyMemo.size > 60000) invTitleKeyMemo.clear();
    invTitleKeyMemo.set(s, k);
  }
  return k;
}

let invPsIndex = null; // Map: clave del título → Set de plataformas ("PS4", "PS5", "PS5/PS4")
let invPriceIndex = null; // Map: clave del título → precio NORMAL más bajo en USD (para estimar el costo)
let invSaleIndex = null; // Map: clave del título → oferta de hoy { title, platform, usd, orig } (la más barata)
let invCatalogPs = null; // juegos de ps-catalog.json (para sugerir nombres al registrar una cuenta)
async function invLoadPsIndex() {
  if (invPsIndex) return invPsIndex;
  let games = fullCatalogRaw?.ps?.length ? fullCatalogRaw.ps : null;
  if (!games) {
    try {
      const r = await fetch("/ps-catalog.json");
      games = (await r.json())?.games || [];
    } catch { games = []; }
  }
  const idx = new Map();
  const prices = new Map();
  const add = (title, pl, usd) => {
    const k = invTitleKey(title);
    if (!k || !pl) return;
    if (!idx.has(k)) idx.set(k, new Set());
    idx.get(k).add(pl);
    // Precio normal (sin oferta): el costo estimado peca de cauteloso.
    if (usd > 0 && (!prices.has(k) || usd < prices.get(k))) prices.set(k, usd);
  };
  const regular = g => Number(g.originalPriceUSD) > 0 ? Number(g.originalPriceUSD) : Number(g.priceUSD) || 0;
  const sales = new Map();
  const addSale = g => {
    const usd = Number(g.priceUSD), orig = Number(g.originalPriceUSD);
    if (!(usd > 0 && orig > usd) || g.isBundle) return;
    const k = invTitleKey(g.title);
    if (!k) return;
    const prev = sales.get(k);
    if (!prev || usd < prev.usd) sales.set(k, { title: g.title, platform: String(g.platform || "").trim(), usd, orig, id: g.id });
  };
  for (const g of games) addSale(g);
  for (const g of allGames || []) if (/PS/.test(g.platform || "")) addSale(g);
  invSaleIndex = sales;
  invCatalogPs = games;
  for (const g of games) if (!g.isBundle) add(g.title, String(g.platform || "").trim(), regular(g));
  for (const g of allGames || []) if (/PS/.test(g.platform || "")) add(g.title, String(g.platform).trim(), regular(g));
  invPsIndex = idx;
  invPriceIndex = prices;
  return idx;
}

// Tipo de un juego de PlayStation: "cross" (tiene versión PS4), "ps5only" o
// null si no aparece en el catálogo. Primero busca el título exacto (limpio);
// si no, el título de catálogo más largo que coincida palabra por palabra con
// el principio del nombre (p. ej. "God of War Ragnarok Standar" → "god of war ragnarok").
const invKindMemo = new Map();
function invPsKind(gameName) {
  if (!invPsIndex) return null;
  const key = invTitleKey(gameName);
  if (!key) return null;
  if (invKindMemo.has(key)) return invKindMemo.get(key);
  const kind = invPsKindUncached(key);
  invKindMemo.set(key, kind);
  return kind;
}
// Busca un título en un índice del catálogo: igual, por las primeras
// palabras (≥ 8 letras) o como comienzo de un título más largo.
function invIndexLookup(index, key) {
  if (!index || !key) return undefined;
  const words = key.split(" ");
  let v = index.get(key);
  for (let n = words.length - 1; n >= 2 && v === undefined; n--) {
    const k = words.slice(0, n).join(" ");
    if (k.length >= 8) v = index.get(k);
  }
  if (v === undefined && words.length >= 2 && key.length >= 8) {
    for (const [k, val] of index) if (k.startsWith(key + " ")) { v = val; break; }
  }
  return v;
}
// Precio normal en USD del juego de una cuenta, según el catálogo (o 0).
function invCatalogUSD(gameName) {
  return invIndexLookup(invPriceIndex, invTitleKey(gameName)) || 0;
}

function invPsKindUncached(key) {
  const words = key.split(" ");
  let plats = invPsIndex.get(key);
  if (!plats) {
    for (let n = words.length - 1; n >= 2 && !plats; n--) {
      const k = words.slice(0, n).join(" ");
      if (k.length >= 8) plats = invPsIndex.get(k);
    }
  }
  if (!plats) {
    // Al revés: el nombre cargado es más corto que el del catálogo
    // ("Hogwarts Legacy" ↔ "hogwarts legacy deluxe..." ya se limpia; esto cubre subtítulos).
    if (words.length >= 2 && key.length >= 8) {
      for (const [k, v] of invPsIndex) if (k.startsWith(key + " ")) { plats = v; break; }
    }
  }
  if (!plats) return null;
  for (const pl of plats) if (/PS4/.test(pl)) return "cross";
  return "ps5only";
}

function setupInventory() {
  const btns = document.querySelectorAll(".sv-btn");
  if (!btns.length) return;
  btns.forEach(btn => btn.addEventListener("click", () => {
    salesView = btn.dataset.sview;
    btns.forEach(b => b.classList.toggle("is-active", b === btn));
    document.querySelectorAll("[data-sview-panel]").forEach(p => { p.hidden = p.dataset.sviewPanel !== salesView; });
    if (salesView === "cuentas" && !invLoaded) loadInventory();
  }));

  const rerender = () => renderInventory();
  let t = null;
  document.getElementById("invQ").addEventListener("input", () => { clearTimeout(t); t = setTimeout(rerender, 200); });
  ["invView", "invFam", "invRegion", "invOrigen", "invState", "invFrom", "invTo", "invSort"].forEach(id =>
    document.getElementById(id).addEventListener("change", rerender));
  document.getElementById("invClear").addEventListener("click", () => {
    document.getElementById("invQ").value = "";
    ["invFam", "invRegion", "invOrigen", "invState", "invFrom", "invTo"].forEach(id => { document.getElementById(id).value = ""; });
    document.getElementById("invView").value = "cuenta";
    document.getElementById("invSort").value = "crc";
    renderInventory();
  });
  document.getElementById("invReload").addEventListener("click", () => loadInventory());
  document.getElementById("invNewAccount").addEventListener("click", () => openCuentaModal(null));

  // Clic en un cupo: ocupado → editar la venta; libre → venderlo.
  const report = document.getElementById("invReport");
  const onSlot = e => {
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    const ed = e.target.closest("[data-inv-edit]");
    const se = e.target.closest("[data-inv-sell]");
    const ex = e.target.closest("[data-inv-sec-excepcion]");
    if (ex) {
      e.preventDefault();
      const ref = ex.dataset.invSecExcepcion, email = invRef(ref).email;
      if (!confirm(`Excepción: vender la SECUNDARIA de ${email} antes de que se vendan las principales.\n\nOjo: las principales siguen libres para vender después. ¿Seguir?`)) return;
      invSecExcepcion.add(ref.toLowerCase());
      invSellSlot(ref, "sec");
      return;
    }
    if (!ed && !se) return;
    e.preventDefault();
    if (ed) invEditSale(ed.dataset.invEdit, ed.dataset.invAcc);
    else invSellSlot(se.dataset.invSell, se.dataset.invSlot);
  };
  report.addEventListener("click", onSlot);
  report.addEventListener("click", e => {
    const b = e.target.closest("[data-inv-cuenta]");
    if (b) openCuentaModal(invFindAccount(b.dataset.invCuenta));
    const k = e.target.closest("[data-inv-codigos]");
    if (k) openCodigosModal(k.dataset.invCodigos);
    const j = e.target.closest("[data-inv-juego]");
    if (j) openJuegoModal(j.dataset.invJuego);
  });
  report.addEventListener("keydown", onSlot);

  // Clic en un juego (vista por juego) → ver sus cuentas.
  report.addEventListener("click", e => {
    const g = e.target.closest("[data-inv-game]");
    if (!g) return;
    document.getElementById("invView").value = "cuenta";
    document.getElementById("invQ").value = g.dataset.invGame;
    renderInventory();
  });
}

async function loadInventory() {
  const box = document.getElementById("invReport");
  if (!box) return;
  box.innerHTML = `<p class="sr-loading">Cargando cuentas y catálogo…</p>`;
  try {
    const [{ purchases, cuentas: cuentasResp }] = await Promise.all([
      apiPost("/api/purchases", { action: "accounts" }),
      invLoadPsIndex(),
    ]);
    invRows = purchases || [];
    invCuentas = cuentasResp === undefined ? [] : cuentasResp;
    invAccCache = null;
    invLoaded = true;
    renderInventory();
  } catch (err) {
    box.innerHTML = `<div class="status error">${escapeHtml(err.message)}</div>`;
  }
}

// Arma una ficha por cuenta (correo) con sus ventas, cupos y libres.
function invBuildAccounts() {
  const map = new Map();
  // Primero las cuentas registradas (aunque no tengan ventas)…
  for (const c of invCuentas || []) {
    const email = String(c.correo || "").trim();
    if (!email) continue;
    const key = `${email.toLowerCase()}|${c.plataforma || "PlayStation"}`;
    map.set(key, { key, email, sales: [], cuenta: c });
  }
  // …después las ventas, unidas por el correo de la cuenta.
  for (const p of invRows) {
    const email = String(p.account_email || "").trim();
    const key = email ? `${email.toLowerCase()}|${invFamKey(p.platform)}` : `(sin correo) ${p.id}`;
    if (!map.has(key)) map.set(key, { key, email: email || "(sin correo)", sales: [] });
    map.get(key).sales.push(p);
  }
  const accounts = [];
  for (const acc of map.values()) {
    const famCount = {}, gameCount = {};
    for (const s of acc.sales) {
      const f = invFamily(s.platform);
      famCount[f] = (famCount[f] || 0) + 1;
      const g = String(s.game_name || "").trim();
      if (g) gameCount[g] = (gameCount[g] || 0) + 1;
    }
    const c = acc.cuenta;
    acc.family = c?.plataforma || Object.entries(famCount).sort((a, b) => b[1] - a[1])[0]?.[0] || "PlayStation";
    acc.game = (c?.juego || "").trim() || Object.entries(gameCount).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    acc.region = c?.region || "";
    // Origen: las cuentas del Excel (de antes del sistema) no se mezclan con
    // las nuevas en inversión/ganancia. Bundle web: "Web: BPS005" en notas.
    acc.origen = /Origen:\s*Excel/i.test(c?.notas || "") ? "excel" : "nueva";
    acc.bundleId = (String(c?.notas || "").match(/\bWeb:\s*(B(?:PS|XB)\d{3,})/i) || [])[1] || "";
    acc.used = { ps4: [], ps5: [], pri: [], sec: [], full: [] };
    for (const s of acc.sales) acc.used[invSlotOf(s)].push(s);
    // Tipo de cuenta → cupos. En PlayStation lo dice el catálogo; si el juego
    // no aparece, una venta PS4 ya prueba que tiene versión PS4.
    acc.kind = null;
    acc.manualKind = false;
    if (acc.family === "PlayStation" && INV_PSPLUS_RE.test(acc.game)) {
      // PlayStation Plus: 2 principales en cualquier consola → las ventas
      // PS4/PS5 cuentan en el mismo cupo "pri".
      acc.kind = "psplus";
      acc.unknown = false;
      acc.used.pri.push(...acc.used.ps4, ...acc.used.ps5);
      acc.used.ps4 = []; acc.used.ps5 = [];
    } else if (acc.family === "PlayStation" && (c?.tipo === "cross" || c?.tipo === "ps5only")) {
      acc.kind = c.tipo;        // elegido a mano al registrar la cuenta
      acc.manualKind = true;
      acc.unknown = false;
    } else if (acc.family === "PlayStation") {
      acc.kind = invPsKind(acc.game) || (acc.used.ps4.length ? "cross" : null);
      acc.unknown = !acc.kind;
      if (!acc.kind) acc.kind = "cross"; // sin identificar: se muestran los 5 (marcado)
    } else if (acc.family === "Xbox") acc.kind = "xbox";
    else if (acc.family === "Nintendo") acc.kind = "nintendo";
    const cap = acc.kind ? { ...INV_CUPOS[acc.kind] } : {};
    acc.ps5Only = acc.kind === "ps5only";
    acc.full = acc.used.full.length > 0;
    const vipVenta = acc.sales.find(esVentaVip);
    acc.vip = vipVenta ? (vipVenta.app_users?.customer_number ? fmtClientId(vipVenta.app_users.customer_number) : "un cliente") : "";
    acc.cap = cap;
    acc.free = {};
    let free = 0;
    for (const [k, n] of Object.entries(cap)) {
      acc.free[k] = acc.full ? 0 : Math.max(0, n - acc.used[k].length);
      free += acc.free[k];
    }
    acc.freeTotal = free;
    acc.crcAll = acc.sales.reduce((t, s) => t + invAmount(s), 0);
    invAccountEconomics(acc);
    acc.last = acc.sales.reduce((m, s) => (String(s.purchase_date) > m ? String(s.purchase_date) : m), "")
      || String(c?.created_at || "").slice(0, 10);
    acc.haystack = normalizeSearch([
      acc.email, acc.game, acc.region, c?.notas || "",
      ...acc.sales.map(s => [s.game_name, s.games || "", s.app_users?.full_name, s.app_users?.email,
        s.app_users?.customer_number ? fmtClientId(s.app_users.customer_number) : ""].join(" ")),
    ].join(" "));
    accounts.push(acc);
  }
  return accounts;
}

// Rentabilidad de una cuenta: costo (cargado o estimado con el catálogo),
// lo cobrado, la ganancia y cuándo se recuperó la inversión.
function invAccountEconomics(acc) {
  const c = acc.cuenta;
  const loaded = Number(c?.costo_usd);
  let usd = loaded > 0 ? loaded : 0;
  acc.costEstimated = false;
  if (!usd && acc.family === "PlayStation" && acc.game) {
    usd = invCatalogUSD(acc.game);
    acc.costEstimated = usd > 0;
  }
  acc.costUSD = usd;
  acc.costCRC = Math.round(usd * CONFIG.pricing.costoPorDolar);
  acc.profit = acc.costCRC ? acc.crcAll - acc.costCRC : null;
  const sorted = acc.sales.slice().sort((a, b) => String(a.purchase_date).localeCompare(String(b.purchase_date)));
  acc.boughtOn = String(c?.fecha_compra || "").slice(0, 10) || String(c?.created_at || "").slice(0, 10)
    || String(sorted[0]?.purchase_date || "").slice(0, 10);
  acc.recoveredOn = "";
  acc.recoverDays = null;
  if (acc.costCRC) {
    let sum = 0;
    for (const s of sorted) {
      sum += invAmount(s);
      if (sum >= acc.costCRC) { acc.recoveredOn = String(s.purchase_date).slice(0, 10); break; }
    }
    if (acc.recoveredOn && acc.boughtOn) {
      acc.recoverDays = Math.max(0, Math.round((new Date(acc.recoveredOn) - new Date(acc.boughtOn)) / 86400000));
    }
  }
  acc.pending = acc.costCRC && !acc.recoveredOn ? acc.costCRC - acc.crcAll : 0;
}

function invEconomicsChip(a) {
  if (a.origen === "excel" && !(Number(a.cuenta?.costo_usd) > 0)) return ""; // cuenta anterior: sin cálculo de inversión
  if (!a.costCRC) return a.family === "PlayStation" || a.family === "Xbox"
    ? `<span class="inv-chip is-warn" title="Cargá el costo en ✎ Editar cuenta">Sin costo</span>` : "";
  const est = a.costEstimated ? "≈ " : "";
  const tip = a.costEstimated
    ? ` title="Costo estimado con el precio normal de hoy ($${a.costUSD}). Cargá el real en ✎ Editar cuenta."`
    : ` title="Costo: $${a.costUSD} × ₡${CONFIG.pricing.costoPorDolar}"`;
  if (a.recoveredOn) {
    return `<span class="inv-chip is-free"${tip}>${est}Costo ${escapeHtml(formatCRC(a.costCRC))} · ganancia ${escapeHtml(formatCRC(a.profit))}${a.recoverDays != null ? ` · recuperada en ${a.recoverDays} ${a.recoverDays === 1 ? "día" : "días"}` : ""}</span>`;
  }
  return `<span class="inv-chip is-warn"${tip}>${est}Costo ${escapeHtml(formatCRC(a.costCRC))} · faltan ${escapeHtml(formatCRC(a.pending))} para recuperarla</span>`;
}

// Los juegos que más se venden (últimos 90 días) y hoy están en oferta en
// PlayStation: conviene comprar licencias ahora y venderlas a precio normal.
// Por juego (clave del título + consola): ventas recientes y cupos que se
// pueden vender ya. No cuenta cuentas de bundle (se venden enteras) ni VIP.
const INV_REPONER_DIAS = 60;
function invStockPorJuego() {
  const desde = new Date(Date.now() - INV_REPONER_DIAS * 86400000).toISOString().slice(0, 10);
  const map = new Map();
  for (const a of invAccounts()) {
    if (a.bundleId || a.vip || a.email === "(sin correo)" || a.family === "Nintendo") continue;
    const k = invTitleKey(a.game);
    if (!k) continue;
    const id = `${k}|${a.family}`;
    if (!map.has(id)) map.set(id, { key: k, name: a.game, fam: a.family, vendidas: 0, last: "", pri: 0, sec: 0, secEspera: 0, cuentas: 0 });
    const g = map.get(id);
    g.cuentas++;
    for (const s of a.sales) {
      const d = String(s.purchase_date || "");
      if (d >= desde) g.vendidas++;
      if (d > g.last) g.last = d;
    }
    for (const l of invCuposLibres(a)) {
      if (l.k === "sec") { if (l.espera) g.secEspera += l.n; else g.sec += l.n; }
      else g.pri += l.n;
    }
  }
  return map;
}
function invOfertasHTML() {
  if (!invSaleIndex?.size) return "";
  const desde = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const vendidos = new Map(); // clave → { name, n }
  for (const p of invRows || []) {
    if (invFamily(p.platform) !== "PlayStation" || String(p.purchase_date || "") < desde) continue;
    const k = invTitleKey(p.game_name);
    if (!k) continue;
    const v = vendidos.get(k) || { name: String(p.game_name).trim(), n: 0 };
    v.n++;
    vendidos.set(k, v);
  }
  const rows = [];
  for (const [k, v] of vendidos) {
    // Estricto, como en el combo: "Black Ops" no es "Black Ops II".
    let o = invSaleIndex.get(k);
    if (!o) for (const [sk, sv] of invSaleIndex) if (sk.startsWith(k + " ")) { o = sv; break; }
    if (!o) continue;
    const ps5Only = !/PS4/.test(o.platform);
    const costo = Math.round(o.usd * CONFIG.pricing.costoPorDolar);
    const costoNormal = Math.round(o.orig * CONFIG.pricing.costoPorDolar);
    // Lo que rinde la licencia completa vendida a precio NORMAL (después de la oferta).
    const p = principalCRC(o.orig, o.platform), sec = secundariaCRC(o.orig, o.platform);
    const rinde = (ps5Only ? 2 : 4) * p + sec;
    rows.push({ ...v, key: k, o, costo, ahorro: costoNormal - costo, rinde, ps5Only });
  }
  if (!rows.length) return "";
  const stock = invStockPorJuego();
  // Primero lo que no tiene cupos: comprar en oferta lo que ya sobra no apura.
  const sinCupo = r => (stock.get(`${r.key}|PlayStation`)?.pri ? 1 : 0);
  rows.sort((a, b) => sinCupo(a) - sinCupo(b) || b.n - a.n || b.ahorro - a.ahorro);
  return `
    <details class="inv-ofertas" open>
      <summary>🛒 Conviene comprar ahora: ${rows.length} ${rows.length === 1 ? "juego que vendés está" : "juegos que vendés están"} en oferta en PlayStation</summary>
      <p class="inv-freebreak">Comprá las licencias durante la oferta y vendelas cuando termine, a precio normal. "Rinde" = la licencia vendida completa (${"4 primarias + secundaria"}, o 2 + secundaria si es solo PS5) con los precios normales de la tienda.</p>
      <div class="sr-tablewrap">
        <table class="sr-table inv-table">
          <thead><tr><th>Juego</th><th class="sr-num">Vendidas (90 días)</th><th class="sr-num">Licencia hoy</th><th class="sr-num">Ahorrás</th><th class="sr-num">Rinde</th><th class="sr-num">Libres hoy</th></tr></thead>
          <tbody>${rows.slice(0, 15).map(r => `
            <tr>
              <td>${escapeHtml(r.o.title)} <span class="inv-chip">${escapeHtml(r.o.platform)}</span> <span class="inv-chip is-free">−${Math.round((1 - r.o.usd / r.o.orig) * 100)}%</span></td>
              <td class="sr-num">${r.n}</td>
              <td class="sr-num">$${r.o.usd} · ${escapeHtml(formatCRC(r.costo))}</td>
              <td class="sr-num">${escapeHtml(formatCRC(r.ahorro))}</td>
              <td class="sr-num sr-crc">${escapeHtml(formatCRC(r.rinde))}</td>
              <td class="sr-num">${(() => {
                const st = stock.get(`${r.key}|PlayStation`);
                return st?.pri ? `<span class="inv-chip">${st.pri} ${st.pri === 1 ? "principal" : "principales"}</span>` : `<span class="inv-chip is-warn">0 · reponer</span>`;
              })()}</td>
            </tr>`).join("")}
          </tbody>
        </table>
      </div>
    </details>`;
}

function invFilterState() {
  return {
    q: normalizeSearch(document.getElementById("invQ").value.trim()),
    qc: compileSearch(document.getElementById("invQ").value.trim()),
    view: document.getElementById("invView").value,
    fam: document.getElementById("invFam").value,
    state: document.getElementById("invState").value,
    region: document.getElementById("invRegion").value,
    origen: document.getElementById("invOrigen")?.value || "",
    from: document.getElementById("invFrom").value,
    to: document.getElementById("invTo").value,
    sort: document.getElementById("invSort").value,
  };
}

function invFillRegions() {
  const sel = document.getElementById("invRegion");
  if (!sel) return;
  const cur = sel.value;
  const regions = [...new Set(invAccounts().map(a => a.region).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  sel.innerHTML = `<option value="">Todas</option>` + regions.map(r => `<option value="${escapeAttr(r)}">${escapeHtml(r)}</option>`).join("");
  sel.value = regions.includes(cur) ? cur : "";
}

function renderInventory() {
  const box = document.getElementById("invReport");
  if (!box || !invLoaded) return;
  invFillRegions();
  const f = invFilterState();
  const inRange = s => {
    const d = String(s.purchase_date || "");
    return (!f.from || d >= f.from) && (!f.to || d <= f.to);
  };
  const ranged = !!(f.from || f.to);

  let list = invAccounts().filter(a => {
    if (f.fam && a.family !== f.fam) return false;
    if (f.region && (a.region || "").toLowerCase() !== f.region.toLowerCase()) return false;
    if (f.q && !a.haystack.includes(f.q) && !textMatchesQuery(a.haystack, f.qc)) return false;
    if (f.state === "libres" && !a.freeTotal) return false;
    if (f.state === "llenas" && a.freeTotal) return false;
    if (f.state === "ps4" && !a.free.ps4) return false;
    if (f.state === "ps5" && !a.free.ps5) return false;
    if (f.state === "sec" && !a.free.sec) return false;
    if (f.state === "ps5only" && a.kind !== "ps5only") return false;
    if (f.state === "cross" && (a.kind !== "cross" || a.unknown)) return false;
    if (f.state === "unknown" && !a.unknown) return false;
    if (f.origen === "nueva" && a.origen !== "nueva") return false;
    if (f.origen === "excel" && a.origen !== "excel") return false;
    if (f.state === "pendiente" && !a.pending) return false;
    if (f.state === "recuperada" && !a.recoveredOn) return false;
    if (f.state === "sincosto" && a.costCRC && !a.costEstimated) return false;
    return true;
  });
  // Lo vendido en el rango elegido (o en total si no hay rango).
  for (const a of list) {
    // Bundle: qué juego de los que trae coincidió con la búsqueda (si no es el titular).
    a.matchExtras = f.q && !textMatchesQuery(a.game, f.qc) ? invExtrasQueCoinciden(a, f.qc) : [];
    const rs = ranged ? a.sales.filter(inRange) : a.sales;
    a.count = rs.length;
    a.crc = rs.reduce((t, s) => t + invAmount(s), 0);
  }
  if (ranged) list = list.filter(a => a.count > 0);

  const totals = list.reduce((t, a) => {
    t.crc += a.crc; t.count += a.count; t.free += a.freeTotal;
    if (a.costCRC && a.origen !== "excel") { t.cost += a.costCRC; t.cobrado += a.crcAll; if (a.pending) { t.pendAcc++; t.pend += a.pending; } }
    if (a.freeTotal) t.withFree++; else t.fullAcc++;
    for (const k of ["ps4", "ps5", "pri", "sec"]) t.byType[k] += a.free[k] || 0;
    return t;
  }, { crc: 0, count: 0, free: 0, withFree: 0, fullAcc: 0, cost: 0, cobrado: 0, pendAcc: 0, pend: 0, byType: { ps4: 0, ps5: 0, pri: 0, sec: 0 } });

  const kpis = `
    <div class="sr-kpis inv-kpis">
      <div class="sr-kpi sr-kpi-total"><span class="srk-label">Vendido${ranged ? " en el rango" : ""}</span><strong class="srk-value">${escapeHtml(formatCRC(totals.crc))}</strong></div>
      <div class="sr-kpi"><span class="srk-label">Ventas</span><strong class="srk-value">${totals.count}</strong></div>
      <div class="sr-kpi"><span class="srk-label">Cuentas</span><strong class="srk-value">${list.length}</strong></div>
      <div class="sr-kpi"><span class="srk-label">Cupos libres</span><strong class="srk-value">${totals.free}</strong></div>
      <div class="sr-kpi"><span class="srk-label">Con libres / llenas</span><strong class="srk-value">${totals.withFree} / ${totals.fullAcc}</strong></div>
    </div>
    ${totals.cost ? `<div class="sr-kpis inv-kpis">
      <div class="sr-kpi"><span class="srk-label">Invertido en licencias</span><strong class="srk-value">${escapeHtml(formatCRC(totals.cost))}</strong></div>
      <div class="sr-kpi"><span class="srk-label">Cobrado de esas cuentas</span><strong class="srk-value">${escapeHtml(formatCRC(totals.cobrado))}</strong></div>
      <div class="sr-kpi sr-kpi-total"><span class="srk-label">Ganancia a la fecha</span><strong class="srk-value">${escapeHtml(formatCRC(totals.cobrado - totals.cost))}</strong></div>
      <div class="sr-kpi"><span class="srk-label">Sin recuperar</span><strong class="srk-value">${totals.pendAcc} · ${escapeHtml(formatCRC(totals.pend))}</strong></div>
    </div>
    <p class="inv-freebreak">Solo cuentas nuevas (las anteriores del Excel no entran: esa inversión es de antes del sistema). Costo = precio en dólares × ₡${CONFIG.pricing.costoPorDolar}. Las marcadas con ≈ usan el precio normal de hoy porque no tienen el costo cargado.</p>` : ""}
    <p class="inv-freebreak">Libres: ${["ps4", "ps5", "pri", "sec"].filter(k => totals.byType[k]).map(k =>
      `<span class="inv-chip">${INV_SLOT_SHORT[k]} · ${totals.byType[k]}</span>`).join(" ") || "ninguno"}</p>`;

  const warn = invCuentas === null
    ? `<p class="admin-cofre-warn inv-warn">Para registrar cuentas sin ventas (＋ Cuenta) falta crear la tabla: en Supabase → SQL Editor → New query, pegá <code>migrations/add_cuentas.sql</code> y dale Run.</p>`
    : "";
  const ofertas = invOfertasHTML();
  if (!list.length) {
    box.innerHTML = warn + ofertas + kpis + `<div class="sr-empty">Ninguna cuenta coincide con esos filtros.</div>`;
    return;
  }

  if (f.view === "juego") {
    const games = new Map();
    for (const a of list) {
      const key = normalizeSearch(a.game).trim() || "(sin juego)";
      if (!games.has(key)) games.set(key, { name: a.game || "(sin juego)", accounts: 0, count: 0, crc: 0, free: 0, full: 0, byType: { ps4: 0, ps5: 0, pri: 0, sec: 0 }, last: "" });
      const g = games.get(key);
      g.accounts++; g.count += a.count; g.crc += a.crc; g.free += a.freeTotal;
      if (!a.freeTotal) g.full++;
      for (const k of Object.keys(g.byType)) g.byType[k] += a.free[k] || 0;
      if (a.last > g.last) g.last = a.last;
    }
    const rows = invSort([...games.values()], f.sort, g => g.name);
    box.innerHTML = warn + ofertas + kpis + `
      <div class="sr-tablewrap">
        <table class="sr-table inv-table">
          <thead><tr><th>Juego</th><th class="sr-num">Cuentas</th><th class="sr-num">Llenas</th><th class="sr-num">Ventas</th><th class="sr-num">Vendido</th><th>Libres</th></tr></thead>
          <tbody>${rows.map(g => `
            <tr>
              <td><button type="button" class="inv-gamelink" data-inv-game="${escapeAttr(g.name === "(sin juego)" ? "" : g.name)}">${escapeHtml(g.name)}</button></td>
              <td class="sr-num">${g.accounts}</td>
              <td class="sr-num">${g.full}</td>
              <td class="sr-num">${g.count}</td>
              <td class="sr-num sr-crc">${escapeHtml(formatCRC(g.crc))}</td>
              <td>${g.free ? ["ps4", "ps5", "pri", "sec"].filter(k => g.byType[k]).map(k =>
                `<span class="inv-chip is-free">${INV_SLOT_SHORT[k]} · ${g.byType[k]}</span>`).join(" ") : `<span class="inv-chip is-full">Llenas</span>`}</td>
            </tr>`).join("")}
          </tbody>
        </table>
      </div>`;
    return;
  }

  const sorted = invSort(list, f.sort, a => a.game || a.email);
  const shown = sorted.slice(0, INV_LIMIT);
  box.innerHTML = warn + ofertas + kpis +
    (sorted.length > shown.length ? `<p class="inv-more">Mostrando ${shown.length} de ${sorted.length} cuentas. Usá los filtros para acotar.</p>` : "") +
    `<div class="inv-list">${shown.map(a => invAccountCard(a, ranged ? inRange : null)).join("")}</div>`;
}

// Juegos de las notas ("Juegos: a | b | c") que coinciden con la búsqueda
// (sin contar el titular, que ya se ve en la ficha).
function invExtrasQueCoinciden(a, compiled) {
  if (!compiled?.length) return [];
  return invJuegosDeCuenta(a)
    .filter(j => invTitleKey(j) !== invTitleKey(a.game) && textMatchesQuery(j, compiled));
}
// Todos los juegos de una cuenta: los de sus notas ("Juegos: …") y los de la
// lista "Juegos incluidos" de cada venta (muchas cuentas viejas los tienen
// solo ahí). Sin "(Game)", tamaños ni repetidos.
function invJuegosDeCuenta(a) {
  if (a._juegos) return a._juegos;
  const vistos = new Set([invTitleKey(a.game)].filter(Boolean));
  const out = [];
  const lineas = [...juegosDeNotas(a.cuenta?.notas),
    ...(a.sales || []).flatMap(s => [s.game_name, ...String(s.games || "").split(/\r?\n/)])];
  for (const l of lineas) {
    const j = String(l || "").split("|")[0].replace(/\s*\((?:game|juego)\)\s*$/i, "").trim();
    const k = invTitleKey(j);
    if (!j || !k || vistos.has(k)) continue;
    vistos.add(k);
    out.push(j);
  }
  return (a._juegos = out);
}
// Texto de juego de una cuenta: titular, todos sus juegos y su código de bundle.
function invGameText(a) {
  return [a.game, ...invJuegosDeCuenta(a), a.bundleId].filter(Boolean).join(" ");
}
// Cupos libres de una cuenta, listos para mostrar: [{ k, n, espera }].
// `espera`: la secundaria que se vende después de las principales.
function invCuposLibres(a) {
  if (a.full || a.vip) return [];
  const order = a.family === "PlayStation" ? ["ps4", "ps5", "pri", "sec"] : a.family === "Nintendo" ? ["full"] : ["pri", "sec"];
  const out = [];
  for (const k of order) {
    const n = a.free?.[k] || 0;
    if (!n) continue;
    const espera = k === "sec" && invSlotOptions(a).filter(o => o.slot === "sec").every(o => invSecWaiting(a, o.platform));
    out.push({ k, n, espera });
  }
  return out;
}

function invSort(arr, sort, nameOf) {
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), "es");
  const cmp = {
    crc: (a, b) => b.crc - a.crc || b.count - a.count || byName(a, b),
    count: (a, b) => b.count - a.count || b.crc - a.crc || byName(a, b),
    free: (a, b) => (b.freeTotal ?? b.free) - (a.freeTotal ?? a.free) || byName(a, b),
    profit: (a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity) || byName(a, b),
    pending: (a, b) => (b.pending || 0) - (a.pending || 0) || byName(a, b),
    recent: (a, b) => String(b.last).localeCompare(String(a.last)) || byName(a, b),
    az: byName,
  }[sort] || byName;
  return arr.sort(cmp);
}

function invSaleLine(s, dim) {
  const u = s.app_users || {};
  const who = u.full_name || u.email || "Cliente";
  return `<div class="inv-sale${dim ? " is-dim" : ""}">
    <strong>${escapeHtml(who)}</strong>
    ${u.customer_number ? `<span class="inv-rm">${escapeHtml(fmtClientId(u.customer_number))}</span>` : ""}
    <span class="inv-date">${escapeHtml(String(s.purchase_date || ""))}</span>
    <span class="inv-amt">${s.is_redemption ? "Canje" : s.amount == null ? "sin monto" : escapeHtml(formatCRC(invAmount(s)))}</span>
  </div>`;
}

function invAccountCard(a, inRange) {
  const slots = [];
  const order = a.family === "PlayStation" ? ["ps4", "ps5", "pri", "sec"] : a.family === "Nintendo" ? ["full"] : ["pri", "sec"];
  for (const k of order) {
    const used = a.used[k] || [];
    const cap = a.cap[k] || 0;
    used.forEach((s, i) => slots.push(`
      <div class="inv-slot is-used${i >= cap ? " is-over" : ""}" role="button" tabindex="0" data-inv-edit="${escapeAttr(s.id)}" data-inv-acc="${escapeAttr(a.key)}" title="Editar esta venta">
        <span class="inv-slot-name">${invSlotLabel(k, a.family)}${cap > 1 || used.length > 1 ? ` ${i + 1}` : ""}${i >= cap ? " (no corresponde)" : ""}</span>
        ${invSaleLine(s, inRange && !inRange(s))}
      </div>`));
    // Secundaria: espera a las principales (en todas las consolas donde se puede vender).
    const secEspera = k === "sec" && !a.full && invSlotOptions(a).filter(o => o.slot === "sec").every(o => invSecWaiting(a, o.platform));
    for (let i = used.length; i < cap; i++) {
      if (secEspera) {
        slots.push(`<div class="inv-slot is-blocked" role="button" tabindex="0" data-inv-sec-excepcion="${escapeAttr(a.key)}" title="La secundaria se vende después de las principales. Tocá para venderla igual (excepción).">
          <span class="inv-slot-name">${invSlotLabel(k, a.family)}</span>
          <strong>DESPUÉS</strong><span class="inv-slot-cta">de las principales · <u>vender igual</u></span>
        </div>`);
        continue;
      }
      slots.push(a.full ? `<div class="inv-slot is-blocked">
        <span class="inv-slot-name">${invSlotLabel(k, a.family)}${cap > 1 ? ` ${i + 1}` : ""}</span>
        <strong>—</strong>
      </div>` : `<div class="inv-slot is-free" role="button" tabindex="0" data-inv-sell="${escapeAttr(a.key)}" data-inv-slot="${escapeAttr(k)}" title="Vender este cupo">
        <span class="inv-slot-name">${invSlotLabel(k, a.family)}${cap > 1 ? ` ${i + 1}` : ""}</span>
        <strong>LIBRE</strong><span class="inv-slot-cta">＋ Vender</span>
      </div>`);
    }
  }
  for (const s of (a.family === "Nintendo" ? [] : a.used.full)) {
    slots.push(`<div class="inv-slot is-used" role="button" tabindex="0" data-inv-edit="${escapeAttr(s.id)}" data-inv-acc="${escapeAttr(a.key)}" title="Editar esta venta"><span class="inv-slot-name">${esVentaVip(s) ? `${VIP_MARCA}${s.game_name ? ` · ${escapeHtml(s.game_name)}` : ""}` : `Cuenta completa${s.modality ? ` · ${escapeHtml(String(s.modality))}` : ""}`}</span>${invSaleLine(s, inRange && !inRange(s))}</div>`);
  }
  return `
    <article class="inv-card${a.freeTotal ? "" : " is-full"}">
      <header class="inv-card-head">
        <div>
          <h4>${a.bundleId ? `<span class="inv-bundle-code">${escapeHtml(a.bundleId)}</span> ` : ""}${escapeHtml(a.game || "(sin juego)")}</h4>
          <span class="inv-email copy-able" data-copy="${escapeAttr(a.email)}">${escapeHtml(a.email)}</span>
          <button type="button" class="inv-acc-edit" data-inv-cuenta="${escapeAttr(a.key)}">${a.cuenta ? "✎ Editar cuenta" : "✎ Registrar cuenta"}</button>
          ${a.cuenta?.id && a.family !== "Nintendo" ? `<button type="button" class="inv-acc-edit" data-inv-juego="${escapeAttr(a.key)}" title="Sumar un juego a esta cuenta${a.bundleId ? ` y a su bundle ${escapeAttr(a.bundleId)}` : ""}">＋ Juego</button>` : ""}
          ${a.cuenta ? invCodigosChip(a) : ""}
        </div>
        <div class="inv-badges">
          <span class="inv-chip">${escapeHtml(a.family)}</span>
          ${a.kind === "psplus" ? `<span class="inv-chip">PlayStation Plus · 2 principales</span>` : a.family === "PlayStation" ? (a.unknown
            ? `<span class="inv-chip is-warn" title="El juego no aparece en el catálogo de PlayStation: se muestran los 5 cupos. Revisá el nombre del juego en la compra.">¿PS4 o PS5? · sin identificar</span>`
            : `<span class="inv-chip"${a.manualKind ? ` title="Elegido a mano en la cuenta"` : ""}>${a.ps5Only ? "Solo PS5 · 3 cupos" : "PS4 y PS5 · 5 cupos"}${a.manualKind ? " ✋" : ""}</span>`) : ""}
          ${a.region ? `<span class="inv-chip">${escapeHtml(a.region)}</span>` : ""}
          ${a.origen === "excel" ? `<span class="inv-chip" title="Cuenta de antes del sistema (importada del Excel)">Anterior (Excel)</span>` : ""}
          ${a.bundleId ? `<span class="inv-chip is-free" title="Se vende en la web como bundle">Bundle web ${escapeHtml(a.bundleId)}</span>` : ""}
          ${a.matchExtras?.length ? `<span class="inv-chip is-match" title="Coincide con lo que buscaste">🔎 Incluye: ${escapeHtml(a.matchExtras.join(", "))}</span>` : ""}
          ${a.vip ? `<span class="inv-chip is-vip" title="Cuenta de un solo cliente: no se vende a nadie más">⭐ VIP · ${escapeHtml(a.vip)}</span>` : ""}
          ${a.kind === "xbox" ? `<span class="inv-chip">2 cupos</span>` : ""}
          ${a.kind === "nintendo" ? `<span class="inv-chip">Venta única (bundle)</span>` : ""}
          <span class="inv-chip ${a.freeTotal ? "is-free" : "is-full"}">${a.freeTotal ? `${a.freeTotal} ${a.freeTotal === 1 ? "libre" : "libres"}` : "Llena"}</span>
          <span class="inv-chip">${a.count} ${a.count === 1 ? "venta" : "ventas"} · ${escapeHtml(formatCRC(a.crc))}</span>
          ${invEconomicsChip(a)}
        </div>
      </header>
      <div class="inv-slots">${slots.join("")}</div>
    </article>`;
}


// Ventas de una cuenta, completas (con contraseña), desde el servidor.
async function invFetchAccount(ref, fam = "") {
  const r0 = invRef(ref);
  const r = await apiPost("/api/purchases", { action: "by-account", account_email: r0.email, plataforma: r0.fam || fam || undefined });
  return { purchases: r.purchases || [], cuenta: r.cuenta || null };
}
async function invFetchAccountSales(email) {
  return (await invFetchAccount(email)).purchases;
}

async function invEditSale(id, email) {
  try {
    const sales = await invFetchAccountSales(email);
    const p = sales.find(x => x.id === id);
    if (!p) { showToast("No encontramos esa venta (¿la borraron?)"); loadInventory(); return; }
    openEditModal(p, () => loadInventory());
  } catch (err) {
    showToast(err.message);
  }
}

// Cupo → plataforma y modalidad del formulario de compra.
//   sec en PlayStation cross-gen: se puede vender en PS4 o en PS5.
function invSlotOptions(acc) {
  const opts = [];
  const add = (slot, i, platform, modality, label) => opts.push({ slot, i, platform, modality, label });
  const cap = acc.cap || {};
  if (acc.family === "PlayStation" && acc.kind === "psplus") {
    // Cada principal se vende en PS4 o en PS5 (el formulario muestra dos botones).
    for (let i = 0; i < (cap.pri || 0); i++) {
      add("pri", i, "PS5", "principal", `Principal ${i + 1}`);
      add("pri", i, "PS4", "principal", `Principal ${i + 1}`);
    }
  } else if (acc.family === "PlayStation") {
    for (let i = 0; i < (cap.ps4 || 0); i++) add("ps4", i, "PS4", "principal", `PS4 · Primaria ${i + 1}`);
    for (let i = 0; i < (cap.ps5 || 0); i++) add("ps5", i, "PS5", "principal", `PS5 · Primaria ${i + 1}`);
    if (cap.sec) {
      if (acc.kind === "ps5only") add("sec", 0, "PS5", "secundaria", "Secundaria (PS5)");
      else { add("sec", 0, "PS4", "secundaria", "Secundaria en PS4"); add("sec", 0, "PS5", "secundaria", "Secundaria en PS5"); }
    }
  } else if (acc.family === "Nintendo") {
    add("full", 0, "Switch", "bundle", "Cuenta completa (bundle)");
  } else {
    const pl = "Xbox";
    for (let i = 0; i < (cap.pri || 0); i++) add("pri", i, pl, "principal", cap.pri === 1 ? "Principal" : `Primaria ${i + 1}`);
    if (cap.sec) add("sec", 0, pl, "secundaria", acc.family === "Xbox" ? "Segundo plano" : "Secundaria");
  }
  return opts;
}

// Ir a Compras con la cuenta y el cupo ya elegidos.
// Cuenta enlazada a un bundle de la web: se vende con el código
// ("Bundle Play Station ⚔️ BPS005") y la lista de juegos de sus notas.
function invBundleName(acc) {
  if (!acc?.bundleId) return "";
  const xb = esBundleXbox(acc.bundleId);
  const b = (adminBundlesCache[xb ? "xbox" : "ps"] || []).find(x => String(x.id).toUpperCase() === acc.bundleId.toUpperCase());
  return b?.title || `Bundle ${xb ? "Xbox" : "Play Station"} ⚔️ ${acc.bundleId}`;
}
function invBundleGames(acc) {
  return juegosDeNotas(acc?.cuenta?.notas).join("\n");
}
// Juegos anotados en una cuenta: "… · Juegos: a | b | c" (siempre al final de las notas).
function juegosDeNotas(notas) {
  const m = String(notas || "").match(/Juegos:\s*(.+)$/i);
  return m ? m[1].split("|").map(x => x.trim()).filter(Boolean) : [];
}
const notasSinJuegos = notas => String(notas || "").replace(/\s*(?:·\s*)?Juegos:\s*.+$/i, "").trim();

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-pf-sec-excepcion]");
  if (!b) return;
  const ref = b.dataset.pfSecExcepcion, email = invRef(ref).email;
  if (!confirm(`Excepción: vender la SECUNDARIA de ${email} antes de que se vendan las principales.\n\nOjo: las principales siguen libres para vender después. ¿Seguir?`)) return;
  invSecExcepcion.add(ref.toLowerCase());
  pfApplyAccount(ref, "sec");
});

async function invSellSlot(ref, slot) {
  document.querySelector('.admin-tab[data-tab="compras"]')?.click();
  const input = document.getElementById("pfAccountEmail");
  if (!input) return;
  input.value = invRef(ref).email;
  await pfApplyAccount(ref, slot);
  document.getElementById("purchaseForm")?.scrollIntoView({ behavior: "smooth", block: "start" });
  showToast("Elegí el cliente y el monto para terminar la venta");
}

// ===== 🔎 "¿Lo tengo?": cupos libres de un juego, de un vistazo =====
// Arriba de Compras. Busca en el juego de cada cuenta y en los juegos de sus
// bundles (notas "Juegos: …"), con la misma búsqueda de la tienda. Cada cupo
// libre es un botón que abre el formulario con esa cuenta y ese cupo.
const LT_SLOT = { ps4: "PS4", ps5: "PS5", pri: "Principal", sec: "Secundaria", full: "Completa" };
function ltSlotName(k, fam) {
  if (k === "sec" && fam === "Xbox") return "2º plano";
  if (k === "pri" && fam === "PlayStation") return "Principal (PS4 o PS5)";
  return LT_SLOT[k] || k;
}
// Cuentas cuyo juego (o un juego de su bundle) coincide con lo buscado.
function invCuentasDeJuego(q, fam = "") {
  const compiled = compileSearch(q);
  if (!compiled.length) return [];
  return invAccounts().filter(a => (!fam || a.family === fam) && a.email !== "(sin correo)" && textMatchesQuery(invGameText(a), compiled))
    .map(a => ({ a, extras: textMatchesQuery(a.game, compiled) ? [] : invExtrasQueCoinciden(a, compiled), libres: invCuposLibres(a) }));
}
function ltRender() {
  const box = document.getElementById("loTengoRes");
  const q = document.getElementById("loTengoQ")?.value.trim() || "";
  const fam = document.getElementById("loTengoFam")?.value || "";
  if (!box) return;
  if (searchText(q).length < 2) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  if (!invLoaded) {
    box.innerHTML = `<p class="lt-empty">Cargando cuentas…</p>`;
    loadInventory().then(ltRender);
    return;
  }
  const hits = invCuentasDeJuego(q, fam);
  const conCupo = hits.filter(h => h.libres.some(l => !l.espera))
    .sort((x, y) => y.libres.filter(l => !l.espera).reduce((t, l) => t + l.n, 0) - x.libres.filter(l => !l.espera).reduce((t, l) => t + l.n, 0)
      || x.extras.length - y.extras.length || String(x.a.game).localeCompare(String(y.a.game), "es"));
  const soloEspera = hits.filter(h => h.libres.length && h.libres.every(l => l.espera));
  const llenas = hits.filter(h => !h.libres.length);
  // Resumen: cuántos cupos hay de cada tipo (sumando PlayStation y Xbox por separado).
  const tot = new Map();
  for (const h of hits) for (const l of h.libres) {
    const k = `${h.a.family}|${l.k}|${l.espera ? 1 : 0}`;
    tot.set(k, (tot.get(k) || 0) + l.n);
  }
  const resumen = [...tot.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([k, n]) => {
    const [f, slot, esp] = k.split("|");
    return `<span class="inv-chip ${esp === "1" ? "is-warn" : "is-free"}">${fam ? "" : `${f === "PlayStation" ? "PS" : f} · `}${escapeHtml(ltSlotName(slot, f))} ×${n}${esp === "1" ? " (después)" : ""}</span>`;
  }).join(" ");
  const fila = (h) => {
    const a = h.a;
    const botones = h.libres.map(l => l.espera
      ? `<span class="lt-slot is-wait" title="La secundaria se vende después de las principales (en la ficha de la cuenta podés venderla igual)">${escapeHtml(ltSlotName(l.k, a.family))}${l.n > 1 ? ` ×${l.n}` : ""} · después</span>`
      : `<button type="button" class="lt-slot" data-lt-sell="${escapeAttr(a.key)}" data-lt-slot="${escapeAttr(l.k)}" title="Vender este cupo">＋ ${escapeHtml(ltSlotName(l.k, a.family))}${l.n > 1 ? ` ×${l.n}` : ""}</button>`).join("");
    return `<div class="lt-row">
      <div class="lt-info">
        <strong>${a.bundleId ? `<span class="inv-bundle-code">${escapeHtml(a.bundleId)}</span> ` : ""}${escapeHtml(a.game || "(sin juego)")}</strong>
        ${h.extras.length ? `<span class="lt-incluye">🔎 incluye ${escapeHtml(h.extras.join(", "))}</span>` : ""}
        <span class="inv-email copy-able" data-copy="${escapeAttr(a.email)}">${escapeHtml(a.email)}</span>
        <span class="lt-meta">${escapeHtml(a.family)}${a.family === "PlayStation" && a.kind !== "psplus" ? (a.unknown ? " · ¿PS4 o PS5?" : a.ps5Only ? " · solo PS5" : " · PS4 y PS5") : ""}${a.region ? ` · ${escapeHtml(a.region)}` : ""}</span>
      </div>
      <div class="lt-slots">${botones}</div>
    </div>`;
  };
  const MAX = 12;
  const lista = [...conCupo, ...soloEspera];
  box.innerHTML = !hits.length
    ? `<p class="lt-empty">No hay ninguna cuenta de “${escapeHtml(q)}”${fam ? ` en ${escapeHtml(fam)}` : ""}. <button type="button" class="pc-btn" data-lt-nueva="${escapeAttr(q)}">＋ Registrar una cuenta nueva</button></p>`
    : `<div class="lt-head">
        <strong>${conCupo.length ? `✅ Sí: ${conCupo.length} ${conCupo.length === 1 ? "cuenta con cupo" : "cuentas con cupo"}` : "❌ Sin cupos libres para vender ya"}</strong>
        ${resumen}
        ${llenas.length ? `<span class="lt-meta">· ${llenas.length} ${llenas.length === 1 ? "llena" : "llenas"}</span>` : ""}
      </div>
      ${lista.slice(0, MAX).map(fila).join("")}
      ${lista.length > MAX ? `<p class="lt-meta">Y ${lista.length - MAX} más: escribí el nombre más completo.</p>` : ""}
      ${!conCupo.length ? `<p class="lt-empty"><button type="button" class="pc-btn" data-lt-nueva="${escapeAttr(q)}">＋ Registrar una cuenta nueva</button></p>` : ""}`;
}
function setupLoTengo() {
  const input = document.getElementById("loTengoQ");
  const box = document.getElementById("loTengoRes");
  if (!input || !box) return;
  let t = null;
  input.addEventListener("focus", () => { if (!invLoaded) loadInventory(); }, { once: true });
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(ltRender, 180); });
  input.addEventListener("keydown", e => { if (e.key === "Escape") { input.value = ""; ltRender(); } });
  document.getElementById("loTengoFam").addEventListener("change", ltRender);
  box.addEventListener("click", async e => {
    const b = e.target.closest("[data-lt-sell]");
    if (b) { invSellSlot(b.dataset.ltSell, b.dataset.ltSlot); return; }
    const n = e.target.closest("[data-lt-nueva]");
    if (n) {
      await openCuentaModal(null, { juego: n.dataset.ltNueva, plataforma: document.getElementById("loTengoFam").value });
    }
  });
}

// ===== Formulario "Cargar nueva compra": cuenta y cupo =====
let pfAccount = null;       // cuenta existente elegida (de invAccounts) o null
let pfAccountReq = 0;       // para descartar respuestas viejas

function setupPurchaseAccountPicker() {
  const input = document.getElementById("pfAccountEmail");
  const box = document.getElementById("pfAccountSuggest");
  if (!input || !box) return;
  const form = document.getElementById("purchaseForm");
  let t = null;
  input.addEventListener("focus", () => { if (!invLoaded) loadInventory(); });
  input.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(() => pfSuggest(input.value), 150);
    // Si dejó de coincidir con la cuenta elegida, se suelta.
    if (pfAccount && pfAccount.email.toLowerCase() !== input.value.trim().toLowerCase()) {
      pfAccount = null;
      pfRenderSlots();
    }
  });
  input.addEventListener("keydown", e => { if (e.key === "Escape") box.hidden = true; });
  input.addEventListener("blur", () => setTimeout(() => {
    box.hidden = true;
    // Correo escrito a mano: si hay una cuenta de cada plataforma, gana la de la consola elegida.
    const acc = (pfAccount && pfAccount.email.toLowerCase() === input.value.trim().toLowerCase()) ? pfAccount
      : invFindAccount(input.value, invFamKey(form?.querySelector('[name="platform"]')?.value));
    if (acc && acc !== pfAccount) pfApplyAccount(acc.key);
    else if (!acc) pfRenderSlots();
  }, 180));
  box.addEventListener("mousedown", e => e.preventDefault()); // que el blur no gane al clic
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-pf-acc]");
    if (!b) return;
    input.value = invRef(b.dataset.pfAcc).email;
    box.hidden = true;
    pfApplyAccount(b.dataset.pfAcc);
  });
  // Cuenta nueva: los cupos dependen del juego y la consola elegidos.
  form.querySelector('[name="game_name"]').addEventListener("change", () => { if (!pfAccount) pfRenderSlots(); });
  // Empezar por el juego: si todavía no hay cuenta elegida, se ofrecen las que
  // tienen cupo de ese juego.
  let tg = null;
  form.querySelector('[name="game_name"]').addEventListener("input", () => { clearTimeout(tg); tg = setTimeout(pfGameHint, 250); });
  document.getElementById("pfGameHint").addEventListener("click", e => {
    const b = e.target.closest("[data-pf-acc]");
    if (!b) return;
    input.value = invRef(b.dataset.pfAcc).email;
    pfApplyAccount(b.dataset.pfAcc);
    pfGameHint();
  });
  form.querySelector('[name="platform"]').addEventListener("change", () => {
    fillModalitySelect(form.querySelector('[name="modality"]'), form.querySelector('[name="platform"]').value);
    pfRenderSlots();
  });
  form.querySelector('[name="modality"]').addEventListener("change", () => pfRenderSlots());
  document.getElementById("pfSlots").addEventListener("click", e => {
    const b = e.target.closest("[data-pf-platform]");
    if (!b || b.disabled) return;
    form.querySelector('[name="platform"]').value = b.dataset.pfPlatform;
    fillModalitySelect(form.querySelector('[name="modality"]'), b.dataset.pfPlatform, b.dataset.pfModality);
    pfRenderSlots();
  });
}

async function pfGameHint() {
  const box = document.getElementById("pfGameHint");
  const form = document.getElementById("purchaseForm");
  if (!box || !form) return;
  const q = form.querySelector('[name="game_name"]').value.trim();
  const cuenta = form.querySelector('[name="account_email"]').value.trim();
  if (pfAccount || cuenta.includes("@") || searchText(q).length < 3) { box.hidden = true; box.innerHTML = ""; return; }
  if (!invLoaded) await loadInventory();
  const fam = invFamKey(form.querySelector('[name="platform"]').value);
  const hits = invCuentasDeJuego(q, fam).filter(h => !h.a.bundleId && h.libres.some(l => !l.espera)).slice(0, 4);
  if (!hits.length) { box.hidden = true; box.innerHTML = ""; return; }
  box.innerHTML = `<span class="field-hint">Hay ${hits.length === 1 ? "una cuenta" : "cuentas"} de ese juego con cupo:</span> ` + hits.map(h => `
    <button type="button" class="pc-btn" data-pf-acc="${escapeAttr(h.a.key)}">${escapeHtml(h.a.email)} · ${h.libres.filter(l => !l.espera).map(l => `${escapeHtml(ltSlotName(l.k, h.a.family))}${l.n > 1 ? ` ×${l.n}` : ""}`).join(", ")}</button>`).join("");
  box.hidden = false;
}

async function pfSuggest(text) {
  const box = document.getElementById("pfAccountSuggest");
  const q = normalizeSearch(String(text || "").trim());
  if (q.length < 2) { box.hidden = true; return; }
  if (!invLoaded) await loadInventory();
  // Por correo (texto tal cual) o por juego, también los de un bundle, con la
  // búsqueda de la tienda. Primero las que tienen cupo para vender ya y, entre
  // esas, las de la consola elegida.
  const compiled = compileSearch(text);
  const fam = invFamKey(document.querySelector('#purchaseForm [name="platform"]')?.value);
  const venderYa = a => invCuposLibres(a).some(l => !l.espera);
  const list = invAccounts()
    .filter(a => normalizeSearch(a.email + " " + a.game + " " + a.bundleId).includes(q) || textMatchesQuery(invGameText(a), compiled))
    .sort((a, b) => venderYa(b) - venderYa(a) || (b.family === fam) - (a.family === fam) || a.email.localeCompare(b.email))
    .slice(0, 10);
  if (!list.length) {
    box.innerHTML = String(text).includes("@")
      ? `<div class="pf-acc-none">Cuenta nueva: no hay ventas con ese correo.</div>`
      : `<div class="pf-acc-none">No hay cuentas de “${escapeHtml(String(text).trim())}”. Si es una cuenta nueva, escribí su correo completo.</div>`;
    box.hidden = false;
    return;
  }
  box.innerHTML = list.map(a => `
    <button type="button" class="pf-acc-opt" data-pf-acc="${escapeAttr(a.key)}">
      <span class="pf-acc-mail">${escapeHtml(a.email)}</span>
      <span class="pf-acc-game">${a.bundleId ? `${escapeHtml(a.bundleId)} · ` : ""}${escapeHtml(a.game || "(sin juego)")}${(() => {
        const ex = textMatchesQuery(a.game, compiled) ? [] : invExtrasQueCoinciden(a, compiled);
        return ex.length ? ` · <span class="lt-incluye">incluye ${escapeHtml(ex.join(", "))}</span>` : "";
      })()}</span>
      <span class="inv-chip">${escapeHtml(a.family === "PlayStation" ? "PS" : a.family)}</span>
      ${a.vip ? `<span class="inv-chip is-vip">⭐ VIP · ${escapeHtml(a.vip)}</span>` : (() => {
        const libres = invCuposLibres(a);
        return libres.length ? libres.map(l => `<span class="inv-chip ${l.espera ? "is-warn" : "is-free"}">${escapeHtml(ltSlotName(l.k, a.family))}${l.n > 1 ? ` ×${l.n}` : ""}${l.espera ? " · después" : ""}</span>`).join("")
          : `<span class="inv-chip is-full">Llena</span>`;
      })()}
    </button>`).join("");
  box.hidden = false;
}

// Cuenta existente elegida: jala contraseña, juego y lista de juegos de la
// última venta (solo si esos campos están vacíos) y muestra sus cupos.
async function pfApplyAccount(email, preferSlot) {
  if (!invLoaded) await loadInventory();
  const form = document.getElementById("purchaseForm");
  const acc = invFindAccount(email);
  pfAccount = acc;
  if (!acc) { pfRenderSlots(); return; }
  // Preelegir un cupo libre (el pedido, o el primero que haya).
  const opts = invSlotOptions(acc).filter(o => pfOptionFree(acc, o));
  const pick = opts.find(o => o.slot === preferSlot) || (preferSlot ? null : opts[0]);
  if (pick) {
    form.querySelector('[name="platform"]').value = pick.platform;
    fillModalitySelect(form.querySelector('[name="modality"]'), pick.platform, pick.modality);
  }
  pfRenderSlots();
  const req = ++pfAccountReq;
  try {
    const { purchases: sales, cuenta } = await invFetchAccount(acc.key);
    if (req !== pfAccountReq || pfAccount !== acc) return;
    const last = sales[sales.length - 1];
    // Llena el campo si está vacío o si lo llenó otra cuenta antes (no pisa
    // lo que el dueño escribió a mano).
    const fill = (name, value) => {
      const el = form.querySelector(`[name="${name}"]`);
      if (!el || value == null || value === "") return;
      const actual = el.value.trim();
      if (actual && actual !== (el.dataset.auto || "")) return;
      el.value = String(value);
      el.dataset.auto = el.value.trim();
    };
    // La cuenta registrada manda (contraseña, juego y juegos al día); si no, la última venta.
    fill("account_password", cuenta?.password || last?.account_password);
    fill("game_name", invBundleName(acc) || cuenta?.juego || last?.game_name || acc.game);
    fill("games", juegosDeNotas(cuenta?.notas || acc.cuenta?.notas).join("\n") || last?.games);
    // Bundle de la web: el monto sale del precio publicado (principal o secundaria).
    if (acc.bundleId) {
      const xb = esBundleXbox(acc.bundleId);
      const b = (adminBundlesCache[xb ? "xbox" : "ps"] || []).find(x => String(x.id).toUpperCase() === acc.bundleId.toUpperCase());
      const sec = pick?.slot === "sec";
      const precio = b && (sec ? bundleSecCRC(b) : (b.priceCRC_principal || b.priceCRC));
      if (precio) fill("amount", precio);
    } else {
      // Monto que había puesto otra cuenta (bundle): se borra si nadie lo tocó.
      const am = form.querySelector('[name="amount"]');
      if (am && am.dataset.auto && am.value.trim() === am.dataset.auto) { am.value = ""; am.dataset.auto = ""; }
    }
    // Códigos: NO se copian (antes el cliente veía todos). La venta recibe 2
    // de la bóveda de la cuenta al guardar.
    const note = document.getElementById("pfAccNote");
    if (note && (cuenta || last)) note.textContent = cuenta
      ? "Contraseña y juego tomados de la cuenta registrada. Revisalos antes de guardar."
      : `Contraseña y juegos tomados de la última venta de esta cuenta (${last.purchase_date}). Revisalos antes de guardar.`;
  } catch (err) {
    showToast(err.message);
  }
}

function pfResetAccount() {
  pfAccount = null;
  pfAccountReq++;
  const box = document.getElementById("pfAccountSuggest");
  if (box) box.hidden = true;
  pfRenderSlots();
}

// Regla del dueño (22/11/2026): la secundaria se vende DESPUÉS de las
// principales. PlayStation: la secundaria en una consola espera a que se
// vendan las 2 principales de esa consola. Xbox: Segundo plano después de la
// Principal.
// Excepción a la regla (la elige el dueño, p. ej. un cliente viejo de
// secundaria que necesita otra cuenta): esas cuentas dejan vender la
// secundaria antes de las principales. Dura hasta recargar el panel.
const invSecExcepcion = new Set();
function invSecWaiting(acc, platform) {
  if (invSecExcepcion.has(String(acc?.key || "").toLowerCase())) return false;
  const libre = k => Math.max(0, (acc.cap?.[k] || 0) - (acc.used?.[k]?.length || 0));
  if (acc.family === "PlayStation") return acc.kind === "psplus" ? false : libre(/ps5/i.test(platform) ? "ps5" : "ps4") > 0;
  if (acc.family === "Xbox") return libre("pri") > 0;
  return false;
}
function pfOptionFree(acc, o) {
  if (acc.full) return false;
  if (o.slot === "sec" && invSecWaiting(acc, o.platform)) return false;
  return (acc.used?.[o.slot]?.length || 0) <= o.i && o.i < (acc.cap?.[o.slot] || 0);
}

// Cuenta "virtual" para una cuenta nueva: todos los cupos libres según el
// juego (catálogo PS) o la consola elegida.
function pfVirtualAccount(form) {
  const game = form.querySelector('[name="game_name"]').value.trim();
  const platform = form.querySelector('[name="platform"]').value;
  const fam = invFamily(platform);
  let family = fam === "Otro" ? "PlayStation" : fam;
  let kind = family === "Xbox" ? "xbox" : family === "Nintendo" ? "nintendo" : null;
  let unknown = false;
  if (family === "PlayStation" && INV_PSPLUS_RE.test(game)) kind = "psplus";
  else if (family === "PlayStation") {
    kind = (game && invPsKind(game)) || null;
    unknown = !kind;
    if (!kind) kind = "cross";
  }
  return { email: "", family, kind, unknown, full: false, cap: { ...INV_CUPOS[kind] },
    used: { ps4: [], ps5: [], pri: [], sec: [], full: [] }, isNew: true, game };
}

function pfRenderSlots() {
  const box = document.getElementById("pfSlots");
  const form = document.getElementById("purchaseForm");
  if (!box || !form) return;
  const email = form.querySelector('[name="account_email"]').value.trim();
  const gh = document.getElementById("pfGameHint");
  if (gh && pfAccount) { gh.hidden = true; gh.innerHTML = ""; }
  if (!email && !pfAccount) { box.hidden = true; box.innerHTML = ""; return; }
  const acc = pfAccount || pfVirtualAccount(form);
  const platform = form.querySelector('[name="platform"]').value;
  const modality = form.querySelector('[name="modality"]').value;
  const opts = invSlotOptions(acc);
  // Un mismo cupo que se puede vender en PS4 o en PS5 (la secundaria de una
  // cuenta PS4/PS5, o cada principal de PlayStation Plus) se dibuja como UN
  // cupo con dos botones ("en PS4" / "en PS5"), no como dos cupos libres.
  const groups = new Map();
  for (const o of opts) {
    const k = `${o.slot}|${o.i}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(o);
  }
  const groupCard = (g) => {
    const o0 = g[0];
    const free = g.some(o => pfOptionFree(acc, o));
    const sale = acc.used?.[o0.slot]?.[o0.i];
    const who = sale ? (sale.app_users?.full_name || sale.app_users?.email || "vendido") : "";
    const donde = sale ? (/ps5/i.test(sale.platform || "") ? "PS5" : "PS4") : "";
    const name = o0.slot === "sec" ? "Secundaria · 1 por cuenta (PS4 o PS5)" : `${o0.label} (PS4 o PS5)`;
    const picked = free ? g.find(o => o.platform === platform && o.modality === modality &&
      [...groups.values()].filter(x => x.some(y => pfOptionFree(acc, y) && y.platform === platform && y.modality === modality))[0] === g) : null;
    if (!free) {
      return `<div class="pf-slot pf-slot-sec is-used"><span class="pf-slot-name">${escapeHtml(name)}</span>
        <span class="pf-slot-who">${sale ? `${escapeHtml(who)}${donde ? ` · en ${donde}` : ""}` : "Se habilita al vender las principales"}</span></div>`;
    }
    return `<div class="pf-slot pf-slot-sec is-free${picked ? " is-selected" : ""}">
      <span class="pf-slot-name">${escapeHtml(name)}</span>
      <span class="pf-slot-who">${picked ? `✓ Elegida en ${escapeHtml(picked.platform)}` : "Libre · ¿en qué consola?"}</span>
      <span class="pf-sec-btns">${g.filter(o => pfOptionFree(acc, o)).sort((a, b) => a.platform.localeCompare(b.platform)).map(o => `<button type="button" class="pf-sec-btn${picked === o ? " is-on" : ""}"
        data-pf-platform="${escapeAttr(o.platform)}" data-pf-modality="${escapeAttr(o.modality)}">en ${escapeHtml(o.platform)}</button>`).join("")}</span>
    </div>`;
  };
  const chips = [...groups.values()].map(g => {
    if (g.length > 1) return groupCard(g);
    const o = g[0];
    const free = pfOptionFree(acc, o);
    const sale = acc.used?.[o.slot]?.[o.i];
    const who = sale ? (sale.app_users?.full_name || sale.app_users?.email || "vendido") : "";
    const selected = free && o.platform === platform && o.modality === modality &&
      opts.filter(x => pfOptionFree(acc, x) && x.platform === platform && x.modality === modality)[0] === o;
    return `<button type="button" class="pf-slot${free ? " is-free" : " is-used"}${selected ? " is-selected" : ""}"
      data-pf-platform="${escapeAttr(o.platform)}" data-pf-modality="${escapeAttr(o.modality)}"${free ? "" : " disabled"}>
      <span class="pf-slot-name">${escapeHtml(o.label)}</span>
      <span class="pf-slot-who">${free ? (selected ? "✓ Elegido" : "Libre") : sale ? escapeHtml(who) : o.slot === "sec" ? "Se habilita al vender las principales" : ""}</span>
    </button>`;
  }).join("");
  const kindTxt = acc.family === "PlayStation"
    ? (acc.kind === "psplus" ? "PlayStation Plus · 2 principales (PS4 o PS5)" : acc.unknown ? "¿PS4 o PS5? juego sin identificar en el catálogo" : acc.kind === "ps5only" ? "Solo PS5 · 3 cupos" : "PS4 y PS5 · 5 cupos")
    : acc.family === "Xbox" ? "Xbox · 2 cupos" : acc.family === "Nintendo" ? "Nintendo · venta única (cuenta completa)" : `${acc.family}`;
  // Un cupo que se vende en PS4 o en PS5 cuenta una sola vez.
  const freeCount = [...groups.values()].filter(g => g.some(o => pfOptionFree(acc, o))).length;
  box.innerHTML = `
    <div class="pf-slots-head">
      <strong>${acc.isNew ? "Cuenta nueva" : `Cupos de la cuenta`}</strong>
      <span class="inv-chip">${escapeHtml(kindTxt)}</span>
      ${acc.isNew ? "" : `<span class="inv-chip ${acc.full || !freeCount ? "is-full" : "is-free"}">${acc.full || !freeCount ? "Llena" : `${acc.freeTotal} ${acc.freeTotal === 1 ? "libre" : "libres"}`}</span>`}
    </div>
    <div class="pf-slot-grid">${chips}</div>
    ${!acc.isNew && !acc.full && opts.some(o => o.slot === "sec" && !(acc.used?.sec?.length) && invSecWaiting(acc, o.platform))
      ? `<p class="field-hint">¿Excepción a la regla? <button type="button" class="pc-btn" data-pf-sec-excepcion="${escapeAttr(acc.key)}">Vender la secundaria igual</button></p>` : ""}
    <p class="field-hint" id="pfAccNote">${acc.isNew ? "Tocá el cupo que vendés: se ponen solas la plataforma y la modalidad." : "Tocá un cupo libre: se ponen solas la plataforma y la modalidad."}</p>`;
  box.hidden = false;
}

// Texto de aviso si el cupo (plataforma + modalidad) ya está lleno en esa cuenta.
function pfSlotTaken(email, platform, modality) {
  const acc = pfAccount && pfAccount.email.toLowerCase() === String(email || "").trim().toLowerCase() ? pfAccount : invFindAccount(email, invFamKey(platform));
  if (!acc) return "";
  if (acc.vip) return `⭐ Esa cuenta es VIP de ${acc.vip}: solo se le pueden sumar juegos a ese cliente.`;
  if (acc.full) return "Esa cuenta ya se vendió completa (Individual/Bundle).";
  let slot = invSlotOf({ platform, modality });
  if (acc.kind === "psplus" && (slot === "ps4" || slot === "ps5")) slot = "pri";
  if (slot === "full") return acc.sales.length ? "Esa cuenta ya tiene ventas: venderla completa pisaría sus cupos." : "";
  const cap = acc.cap?.[slot] || 0;
  if ((acc.used?.[slot]?.length || 0) >= cap) {
    const lbl = acc.family === "PlayStation" && slot === "ps4" ? "PS4 Primaria"
      : acc.family === "PlayStation" && slot === "ps5" ? "PS5 Primaria"
      : invSlotLabel(slot, acc.family);
    return cap ? `Los cupos de ${lbl} de esta cuenta ya están ocupados.` : `Esta cuenta no tiene cupo de ${lbl} (${acc.kind === "ps5only" ? "el juego es solo PS5" : "no corresponde"}).`;
  }
  return "";
}


// ===== Juego de una cuenta: nombres del catálogo y aviso de cuentas con cupo =====
// Elegir el nombre exacto del catálogo hace que los cupos salgan bien (PS4 y
// PS5 o solo PS5) y no quede "¿PS4 o PS5? sin identificar".
const invTitulos = { PlayStation: null, Xbox: null };
async function invTitulosCatalogo(fam) {
  if (!(fam in invTitulos)) return [];
  if (invTitulos[fam]) return invTitulos[fam];
  let games = [];
  if (fam === "Xbox") {
    // El archivo completo: lo que la tienda tiene en memoria puede venir filtrado.
    try { games = (await (await fetch("/xbox-catalog.json")).json())?.games || []; } catch { games = []; }
    if (!games.length) games = fullCatalogRaw?.xbox || [];
    games = [...games, ...(allGames || []).filter(g => /xbox/i.test(g.platform || ""))];
  } else {
    await invLoadPsIndex();
    games = [...(invCatalogPs || []), ...(allGames || []).filter(g => /PS/.test(g.platform || ""))];
  }
  const vistos = new Map();
  for (const g of games) {
    // "isBundle" también marca ediciones de un solo juego ("EA SPORTS FC 27
    // Ultimate Edition", "Forza Horizon 5 Standard Edition"): se sugieren
    // todas; al buscar por clave gana el juego suelto (ver porClave).
    const title = String(g.title || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    const k = title.toLowerCase();
    if (!vistos.has(k)) vistos.set(k, { title, st: searchText(title), key: invTitleKey(title), plats: new Set(), usd: 0, lote: !!g.isBundle });
    if (!g.isBundle) vistos.get(k).lote = false;
    const x = vistos.get(k);
    const pl = String(g.platform || "").trim();
    if (pl) x.plats.add(pl);
    // Precio normal (sin oferta), el más bajo: referencia para el precio de un bundle.
    const usd = Number(g.originalPriceUSD) > 0 ? Number(g.originalPriceUSD) : Number(g.priceUSD) || 0;
    if (usd > 0 && (!x.usd || usd < x.usd)) x.usd = usd;
  }
  const lista = [...vistos.values()];
  lista.porClave = new Map();
  for (const x of lista) if (x.key && !x.lote && !lista.porClave.has(x.key)) lista.porClave.set(x.key, x);
  for (const x of lista) if (x.key && !lista.porClave.has(x.key)) lista.porClave.set(x.key, x);
  return (invTitulos[fam] = lista);
}
function invTitulosQueCoinciden(lista, q, max = 8) {
  const compiled = compileSearch(q);
  if (!compiled.length) return [];
  const out = [];
  for (const x of lista) if (searchTextMatches(x.st, compiled)) out.push(x);
  return out.map(x => ({ x, r: searchRank({ title: x.title }, q) }))
    .sort((a, b) => a.r - b.r || a.x.title.length - b.x.title.length || a.x.title.localeCompare(b.x.title, "es"))
    .slice(0, max).map(o => o.x);
}
// Cuentas de la misma consola con ese juego (titular o dentro de un bundle)
// que todavía tienen cupos para vender ya.
function invCuentasConCupoDe(juego, fam) {
  const key = invTitleKey(juego);
  if (!invLoaded || key.length < 3) return [];
  return invAccounts()
    .filter(a => a.family === fam && (invTitleKey(a.game) === key || juegosDeNotas(a.cuenta?.notas).some(j => invTitleKey(j) === key)))
    .map(a => ({ a, libres: invCuposLibres(a).filter(l => !l.espera) }))
    .filter(h => h.libres.length);
}
function cuentaJuegoAutocompletar(modal, { nueva, alElegir }) {
  const input = modal.querySelector('[name="juego"]');
  const box = modal.querySelector(".cuenta-juego-suggest");
  const plat = modal.querySelector('[name="plataforma"]');
  const dup = modal.querySelector(".cuenta-dup-hint");
  if (!input || !box) return;
  let t = null, req = 0, tocado = false;
  const syncDup = () => {
    if (!dup) return;
    const hits = invCuentasConCupoDe(input.value, plat.value);
    dup.hidden = !hits.length;
    if (!hits.length) { dup.innerHTML = ""; return; }
    dup.innerHTML = `⚠ Ya tenés ${hits.length === 1 ? "una cuenta" : `${hits.length} cuentas`} de este juego con cupos libres: ` +
      hits.slice(0, 3).map(h => `<b>${escapeHtml(h.a.email)}</b>${h.a.bundleId ? ` (bundle ${escapeHtml(h.a.bundleId)})` : ""} · ${h.libres.map(l => `${escapeHtml(ltSlotName(l.k, h.a.family))}${l.n > 1 ? ` ×${l.n}` : ""}`).join(", ")}`).join(" — ") +
      `${hits.length > 3 ? ` y ${hits.length - 3} más` : ""}. Revisá si hace falta comprar otra licencia.`;
  };
  const sugerir = async () => {
    const q = input.value.trim();
    const mio = ++req;
    const ocultar = () => { box.hidden = true; box.innerHTML = ""; };
    if (searchText(q).length < 2 || plat.value === "Nintendo") { ocultar(); return; }
    const lista = await invTitulosCatalogo(plat.value);
    if (mio !== req) return;
    const res = invTitulosQueCoinciden(lista, q);
    // Si ya está escrito exacto, no hace falta la lista.
    if (!res.length || (res.length === 1 && res[0].title.toLowerCase() === q.toLowerCase())) { ocultar(); return; }
    box.innerHTML = res.map(x => {
      const ps = plat.value === "PlayStation";
      const tipo = ps ? ([...x.plats].some(p => /PS4/.test(p)) ? "PS4 y PS5" : "Solo PS5") : [...x.plats].join(" · ");
      return `<button type="button" class="pf-acc-opt" data-juego="${escapeAttr(x.title)}">
        <span class="pf-acc-game cuenta-juego-opt">${escapeHtml(x.title)}</span>
        ${tipo ? `<span class="inv-chip">${escapeHtml(tipo)}</span>` : ""}
      </button>`;
    }).join("");
    box.hidden = false;
  };
  input.addEventListener("input", () => {
    tocado = true;
    clearTimeout(t);
    t = setTimeout(() => { sugerir(); syncDup(); }, 160);
  });
  input.addEventListener("focus", () => { if (plat.value !== "Nintendo") invTitulosCatalogo(plat.value); });
  input.addEventListener("keydown", e => { if (e.key === "Escape" && !box.hidden) { e.stopPropagation(); e.preventDefault(); box.hidden = true; } });
  input.addEventListener("blur", () => setTimeout(() => { box.hidden = true; }, 180));
  box.addEventListener("mousedown", e => e.preventDefault()); // que el blur no gane al clic
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-juego]");
    if (!b) return;
    input.value = b.dataset.juego;
    box.hidden = true;
    syncDup();
    alElegir?.();
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  plat.addEventListener("change", () => { syncDup(); if (tocado) sugerir(); });
  if (nueva) syncDup();
}

// ===== Juegos extra de una cuenta (bundles): catálogo, lista pegada y precio =====
// El cuadro de texto "extras" sigue siendo lo que se guarda (una línea por
// juego, "Nombre | peso"); esto lo ayuda a llenar con nombres del catálogo.
const BUNDLE_PLAT_RE = /\(\s*ps[45](?:\s*(?:&|y|\/|,)\s*ps[45])?\s*\)|\bps4\s*(?:&|y|\/|,)\s*ps5\b|\bps5\s*(?:&|y|\/|,)\s*ps4\b|\(\s*xbox[^)]*\)/gi;
function limpiarLineaJuego(line) {
  let [name, ...rest] = String(line || "").split("|");
  name = name.replace(/^[\s\-–•*·>]+/, "").replace(/^\d{1,2}\s*[.)]\s+/, "")
    .replace(/(?:US)?\$\s?\d+(?:[.,]\d+)?/gi, "").replace(/₡\s?[\d .,]+/g, "")
    .replace(/\s{2,}/g, " ").replace(/[\s\-–:,]+$/, "").trim();
  const size = rest.join("|").trim();
  return name ? (size ? `${name} | ${size}` : name) : "";
}
// Texto pegado → una línea por juego, sin viñetas, precios ni repetidos.
function limpiarListaJuegos(texto, titular = "") {
  let lineas = String(texto || "").split(/\r?\n/);
  // Una sola línea con 3+ juegos separados por comas: se separan.
  if (lineas.filter(l => l.trim()).length === 1 && lineas.join("").split(",").length >= 3) lineas = lineas.join("").split(",");
  const vistos = new Set([invTitleKey(titular)].filter(Boolean));
  const out = [];
  for (const l of lineas) {
    const limpia = limpiarLineaJuego(l);
    const k = invTitleKey(limpia.split("|")[0]);
    if (!limpia || !k || vistos.has(k)) continue;
    vistos.add(k);
    out.push(limpia);
  }
  return out.join("\n");
}
// Un nombre contra el catálogo: { x } si se reconoce, { sug } si hay uno parecido.
function juegoEnCatalogo(lista, nombre) {
  const n = String(nombre || "").trim();
  if (!n || !lista) return {};
  const lower = n.toLowerCase();
  const exacto = lista.find(x => x.title.toLowerCase() === lower);
  if (exacto) return { x: exacto };
  const st = searchText(n);
  const igual = lista.find(x => x.st === st); // solo cambian mayúsculas, tildes o signos
  if (igual) return { x: igual };
  const porClave = lista.porClave?.get(invTitleKey(n));
  if (porClave) return { x: porClave };
  const q = n.replace(BUNDLE_PLAT_RE, " ").replace(/&/g, " ");
  return { sug: invTitulosQueCoinciden(lista, q, 1)[0] || null };
}
function tipoDeTitulo(x, fam) {
  if (!x) return "";
  if (fam === "PlayStation") return [...x.plats].some(p => /PS4/.test(p)) ? "PS4 y PS5" : "Solo PS5";
  return [...x.plats].join(" · ");
}
function cuentaExtrasEditor(modal) {
  const $ = n => modal.querySelector(`[name="${n}"]`);
  const ta = $("extras"), plat = $("plataforma"), juego = $("juego");
  const q = modal.querySelector(".cuenta-extra-q");
  const sugBox = modal.querySelector(".cuenta-extra-suggest");
  const check = modal.querySelector(".cuenta-extras-check");
  const ref = modal.querySelector(".cuenta-bundle-ref");
  if (!ta || !q || !check) return;
  const lineas = () => ta.value.split(/\r?\n/).filter(l => l.trim());
  const escribir = (arr) => {
    ta.value = arr.join("\n");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
  };
  let req = 0;
  const pintar = async () => {
    const mio = ++req;
    const fam = plat.value;
    const ls = lineas();
    if (!ls.length || fam === "Nintendo") { check.hidden = true; check.innerHTML = ""; if (ref) ref.textContent = ""; return; }
    const lista = await invTitulosCatalogo(fam);
    if (mio !== req) return;
    const filas = ls.map((l, i) => ({ i, l, name: l.split("|")[0].trim(), size: l.split("|").slice(1).join("|").trim(), ...juegoEnCatalogo(lista, l.split("|")[0]) }));
    // Mismo nombre que el catálogo salvo mayúsculas o tildes: se escribe como en el catálogo.
    const arreglar = filas.filter(f => f.x && f.name !== f.x.title && searchText(f.name) === f.x.st);
    if (arreglar.length) {
      for (const f of arreglar) ls[f.i] = f.size ? `${f.x.title} | ${f.size}` : f.x.title;
      escribir(ls);
      return; // el "input" vuelve a pintar
    }
    const conSug = filas.filter(f => !f.x && f.sug);
    const tit = juegoEnCatalogo(lista, juego.value);
    const solo5 = fam === "PlayStation" ? [tit.x ? { name: juego.value.trim(), x: tit.x } : null, ...filas].filter(f => f?.x && tipoDeTitulo(f.x, fam) === "Solo PS5").map(f => f.name) : [];
    const algunoPs4 = fam === "PlayStation" && [tit, ...filas].some(f => f?.x && tipoDeTitulo(f.x, fam) === "PS4 y PS5");
    check.innerHTML = `
      <div class="cx-head"><strong>${filas.length} ${filas.length === 1 ? "juego extra" : "juegos extra"}</strong>
        ${filas.filter(f => f.x).length ? `<span class="inv-chip is-free">✓ ${filas.filter(f => f.x).length} en el catálogo</span>` : ""}
        ${filas.filter(f => !f.x).length ? `<span class="inv-chip is-warn">⚠ ${filas.filter(f => !f.x).length} sin reconocer</span>` : ""}
        ${conSug.length >= 2 ? `<button type="button" class="pc-btn" data-cx-todos>✨ Corregir los ${conSug.length} con el catálogo</button>` : ""}
      </div>
      ${filas.map(f => `<div class="cx-row${f.x ? "" : " is-warn"}">
        <span class="cx-name">${f.x ? "✓" : "⚠"} ${escapeHtml(f.name)}${f.size ? ` <span class="lt-meta">· ${escapeHtml(f.size)}</span>` : ""}</span>
        ${f.x ? `<span class="inv-chip">${escapeHtml(tipoDeTitulo(f.x, fam))}</span>`
          : f.sug ? `<button type="button" class="pc-btn cx-usar" data-cx-usar="${f.i}" data-cx-titulo="${escapeAttr(f.sug.title)}">¿Es “${escapeHtml(f.sug.title)}”?</button>`
          : `<span class="lt-meta">No está en el catálogo (se guarda igual)</span>`}
        <button type="button" class="cx-x" data-cx-quitar="${f.i}" aria-label="Quitar ${escapeAttr(f.name)}">✕</button>
      </div>`).join("")}
      ${solo5.length && algunoPs4 ? `<p class="cx-ps5">⚠ Solo de PS5: <b>${escapeHtml(solo5.join(", "))}</b>. A un cliente de PS4 avisale que ${solo5.length === 1 ? "ese juego no le va a funcionar" : "esos juegos no le van a funcionar"}.</p>` : ""}`;
    check.hidden = false;
    // Precio de referencia: los mismos juegos sueltos en la tienda.
    if (ref) {
      const todos = [tit.x ? { x: tit.x } : null, ...filas].filter(Boolean);
      let pri = 0, sec = 0, n = 0;
      for (const f of todos) {
        if (!f.x?.usd) continue;
        const pl = fam === "Xbox" ? "Xbox" : tipoDeTitulo(f.x, fam) === "Solo PS5" ? "PS5" : "PS5/PS4";
        pri += principalCRC(f.x.usd, pl); sec += secundariaCRC(f.x.usd, pl); n++;
      }
      // Si a algún juego le falta el precio, la suma no sirve para el descuento.
      const total = filas.length + 1, completa = n === total;
      const sinPrecio = [tit.x?.usd ? null : juego.value.trim(), ...filas.filter(f => !f.x?.usd).map(f => f.name)].filter(Boolean);
      ref.dataset.pri = completa ? pri : 0; ref.dataset.sec = completa ? sec : 0;
      ref.classList.toggle("is-warn", !!n && !completa);
      ref.textContent = !n ? ""
        : completa ? `💡 Sueltos en la tienda: principal ${formatCRC(pri)} · secundaria ${formatCRC(sec)}. El descuento se calcula solo contra eso; lo podés cambiar.`
        : `⚠ Falta el precio de ${sinPrecio.join(", ")} (no está en el catálogo con ese nombre): con ${n} de ${total} juegos la suma (${formatCRC(pri)}) no sirve de referencia y el descuento no se llena solo.`;
      syncDesc();
    }
  };
  // Descuento sugerido = precio del bundle contra los sueltos (solo si no lo escribiste a mano).
  const syncDesc = () => {
    const precio = Number($("b_precio")?.value), desc = $("b_desc"), sec = $("b_precio_sec");
    const pri = Number(ref?.dataset.pri), secRef = Number(ref?.dataset.sec);
    if (!desc) return;
    if (!(pri > 0)) { // sin referencia completa: se borra solo lo que había llenado el panel
      if (desc.dataset.auto && desc.value.trim() === desc.dataset.auto) { desc.value = ""; desc.dataset.auto = ""; }
      if (sec) sec.placeholder = "Vacío = 55 % de la principal";
      return;
    }
    if (precio > 0 && (!desc.value.trim() || desc.value.trim() === desc.dataset.auto)) {
      const pct = Math.round((1 - precio / pri) * 100);
      desc.value = pct >= 1 && pct <= 99 ? String(pct) : "";
      desc.dataset.auto = desc.value;
    }
    if (sec && precio > 0 && secRef > 0) sec.placeholder = `Sugerida: ${Math.max(1000, Math.round(precio * secRef / pri / 100) * 100)}`;
  };
  $("b_precio")?.addEventListener("input", syncDesc);
  let t = null;
  ta.addEventListener("input", () => { clearTimeout(t); t = setTimeout(pintar, 250); });
  ta.addEventListener("paste", () => setTimeout(() => {
    const limpio = limpiarListaJuegos(ta.value, juego.value);
    if (limpio !== ta.value) escribir(limpio.split("\n"));
  }, 0));
  plat.addEventListener("change", pintar);
  juego.addEventListener("change", pintar);
  check.addEventListener("click", e => {
    const quitar = e.target.closest("[data-cx-quitar]");
    const usar = e.target.closest("[data-cx-usar]");
    const ls = lineas();
    if (quitar) { ls.splice(Number(quitar.dataset.cxQuitar), 1); escribir(ls); pintar(); return; }
    const pon = (i, titulo) => { const size = ls[i].split("|").slice(1).join("|").trim(); ls[i] = size ? `${titulo} | ${size}` : titulo; };
    if (usar) { pon(Number(usar.dataset.cxUsar), usar.dataset.cxTitulo); escribir(ls); pintar(); return; }
    if (e.target.closest("[data-cx-todos]")) {
      check.querySelectorAll("[data-cx-usar]").forEach(b => pon(Number(b.dataset.cxUsar), b.dataset.cxTitulo));
      escribir(ls); pintar();
    }
  });
  // Agregar un juego desde el catálogo.
  let tq = null, rq = 0;
  const sugerir = async () => {
    const mio = ++rq;
    const texto = q.value.trim();
    if (searchText(texto).length < 2 || plat.value === "Nintendo") { sugBox.hidden = true; sugBox.innerHTML = ""; return; }
    const lista = await invTitulosCatalogo(plat.value);
    if (mio !== rq) return;
    const res = invTitulosQueCoinciden(lista, texto);
    sugBox.innerHTML = res.map(x => `<button type="button" class="pf-acc-opt" data-juego="${escapeAttr(x.title)}">
        <span class="pf-acc-game cuenta-juego-opt">${escapeHtml(x.title)}</span>
        <span class="inv-chip">${escapeHtml(tipoDeTitulo(x, plat.value))}</span></button>`).join("")
      + `<button type="button" class="pf-acc-opt" data-juego="${escapeAttr(texto)}"><span class="pf-acc-game">＋ Agregar “${escapeHtml(texto)}” así como está</span></button>`;
    sugBox.hidden = false;
  };
  const agregar = (titulo) => {
    const ls = lineas();
    if (!ls.some(l => invTitleKey(l.split("|")[0]) === invTitleKey(titulo))) ls.push(titulo);
    escribir(ls);
    q.value = ""; sugBox.hidden = true; sugBox.innerHTML = "";
    pintar();
    q.focus();
  };
  q.addEventListener("input", () => { clearTimeout(tq); tq = setTimeout(sugerir, 160); });
  q.addEventListener("keydown", e => {
    if (e.key === "Escape" && !sugBox.hidden) { e.preventDefault(); e.stopPropagation(); sugBox.hidden = true; }
    if (e.key === "Enter") { e.preventDefault(); const b = sugBox.querySelector("[data-juego]"); if (b && !sugBox.hidden) agregar(b.dataset.juego); }
  });
  q.addEventListener("blur", () => setTimeout(() => { sugBox.hidden = true; }, 180));
  sugBox.addEventListener("mousedown", e => e.preventDefault());
  sugBox.addEventListener("click", e => { const b = e.target.closest("[data-juego]"); if (b) agregar(b.dataset.juego); });
  pintar();
}

// Nombre base del correo con el estilo de la tienda: juego + edición, corto
// y sin espacios ("Grand Theft Auto VI Ultimate" → "gta6ultimate",
// "EA SPORTS FC 26" → "fc26"). El número lo pone el servidor (correo-sugerir).
function correoBase(juego) {
  let t = normalizeSearch(juego).replace(/[™®©]/g, "").replace(/\([^)]*\)/g, " ");
  const abrev = [
    [/grand theft auto/g, "gta"], [/ea sports fc/g, "fc"], [/ea sports/g, ""], [/call of duty/g, "cod"],
    [/god of war/g, "gow"], [/red dead redemption/g, "rdr"], [/marvel'?s spider-?man/g, "spiderman"],
    [/assassin'?s creed/g, "ac"], [/the last of us/g, "tlou"], [/resident evil/g, "re"], [/mortal kombat/g, "mk"],
  ];
  for (const [re, v] of abrev) t = t.replace(re, v);
  t = t.replace(/\bviii\b/g, "8").replace(/\bvii\b/g, "7").replace(/\bvi\b/g, "6").replace(/\biv\b/g, "4")
    .replace(/\bv\b/g, "5").replace(/\biii\b/g, "3").replace(/\bii\b/g, "2");
  const fuera = new Set("edition edicion standard standar estandar digital ps4 ps5 playstation y and the of de del la el version game juego for para".split(" "));
  return t.split(/[^a-z0-9]+/).filter(w => w && !fuera.has(w)).join("").slice(0, 24);
}

// ===== Registrar / editar una cuenta (tabla cuentas) =====
// acc: cuenta del cuadro (con o sin registro) o null para una nueva.
// ===== Bóveda de códigos de verificación (api/_codigos.js) =====
// Chip en la ficha: cuántos códigos libres le quedan a la cuenta.
function invCodigosChip(a) {
  const r = a.cuenta?.codigos_resumen;
  const txt = !r ? "🔑 Códigos" : r.libres ? `🔑 ${r.libres} ${r.libres === 1 ? "código libre" : "códigos libres"}` : "🔑 Sin códigos libres";
  const warn = r && r.libres <= 2;
  return `<button type="button" class="inv-acc-edit inv-codes${warn ? " is-warn" : ""}" data-inv-codigos="${escapeAttr(a.key)}"
    title="${warn ? "Quedan pocos: generá un set nuevo en Sony y cargalo acá" : "Ver y cargar los códigos de la cuenta"}">${escapeHtml(txt)}</button>`;
}

const COD_ESTADOS = { libre: "Libre", entregado: "Entregado", usado: "Usado", expuesto: "Expuesto", anulado: "Anulado" };
// Formularios del panel: NO se cierran tocando afuera (se perdía lo escrito).
// Solo con Cancelar/Guardar; con Esc pregunta si ya se escribió algo.
function modalFijo(modal) {
  modal.dataset.sucio = "";
  if (modal.dataset.fijo) return;
  modal.dataset.fijo = "1";
  modal.addEventListener("input", () => { modal.dataset.sucio = "1"; });
  modal.addEventListener("cancel", e => {
    if (modal.dataset.sucio && !confirm("¿Cerrar sin guardar? Se pierde lo que escribiste.")) e.preventDefault();
  });
}

// ===== ＋ Juego (11/12/2026) =====
// Suma un juego a una cuenta con un toque. Si la cuenta está enlazada a un
// bundle publicado ("Web: BPS0xx"), en el mismo paso agrega el juego al
// bundle de la tienda y propone el precio nuevo (mismo descuento contra los
// juegos sueltos), así el bundle nunca queda con el precio viejo.
function sueltosDe(lista, nombres, fam) {
  let pri = 0, sec = 0, n = 0;
  for (const nombre of nombres) {
    const x = juegoEnCatalogo(lista, nombre).x;
    if (!x?.usd) continue;
    const pl = fam === "Xbox" ? "Xbox" : tipoDeTitulo(x, fam) === "Solo PS5" ? "PS5" : "PS5/PS4";
    pri += principalCRC(x.usd, pl); sec += secundariaCRC(x.usd, pl); n++;
  }
  return { pri, sec, completa: n === nombres.length && n > 0 };
}
// Precio nuevo del bundle: el mismo descuento que tenía contra los sueltos.
// Sin referencia completa (algún juego sin precio), queda el precio actual.
function precioBundleNuevo(precio, antes, despues) {
  if (!(precio > 0) || !antes.completa || !despues.completa || !(antes.pri > 0)) return precio;
  return Math.max(1000, Math.round(precio * despues.pri / antes.pri / 500) * 500);
}

async function openJuegoModal(ref) {
  const acc = invFindAccount(ref);
  if (!acc?.cuenta?.id) { showToast("Registrá la cuenta primero (✎ Registrar cuenta)."); return; }
  const fam = acc.family;
  let modal = document.getElementById("juegoModal");
  if (!modal) {
    modal = document.createElement("dialog");
    modal.id = "juegoModal";
    modal.className = "edit-modal admin-form";
    document.body.appendChild(modal);
  }
  modalFijo(modal);
  const actuales = juegosDeNotas(acc.cuenta.notas);
  const lista0 = actuales.length ? actuales : [acc.game].filter(Boolean);
  modal.innerHTML = `
    <h3>＋ Juego en ${escapeHtml(acc.email)}</h3>
    <p class="field-hint">${escapeHtml(fam)} · ya tiene: ${escapeHtml(lista0.join(", ") || "(sin juegos anotados)")}</p>
    <div class="jm-q">
      <label>Juego
        <input type="text" name="jq" autocomplete="off" placeholder="Escribí el nombre y elegilo del catálogo">
      </label>
      <div class="pf-acc-suggest" data-jm-sug hidden></div>
    </div>
    <div data-jm-bundle></div>
    <p class="form-status" data-jm-status></p>
    <div class="edit-modal-actions">
      <button type="button" data-jm-save disabled>Agregar</button>
      <button type="button" class="admin-modal-cancel" data-jm-cancel>Cancelar</button>
    </div>`;
  const q = modal.querySelector('[name="jq"]');
  const sugBox = modal.querySelector("[data-jm-sug]");
  const bBox = modal.querySelector("[data-jm-bundle]");
  const status = modal.querySelector("[data-jm-status]");
  const saveBtn = modal.querySelector("[data-jm-save]");
  modal.querySelector("[data-jm-cancel]").addEventListener("click", () => modal.close());
  modal.showModal();
  q.focus();

  const plat = fam === "Xbox" ? "xbox" : "ps";
  let elegido = "", bundle = null, lista = [];
  invTitulosCatalogo(fam).then(l => { lista = l; });
  if (acc.bundleId) {
    if (!(adminBundlesCache[plat] || []).length) {
      try { const d = await apiPost("/api/bundles", { action: "list" }); adminBundlesCache = { ps: d.ps || [], xbox: d.xbox || [] }; } catch {}
    }
    bundle = (adminBundlesCache[plat] || []).find(b => String(b.id).toUpperCase() === acc.bundleId.toUpperCase()) || null;
  }

  const pintarBundle = async () => {
    if (!elegido || !acc.bundleId) { bBox.innerHTML = ""; return; }
    if (!bundle) {
      bBox.innerHTML = `<p class="field-hint">La cuenta dice “Web: ${escapeHtml(acc.bundleId)}” pero ese bundle no está publicado: solo se suma a la cuenta.</p>`;
      return;
    }
    lista = await invTitulosCatalogo(fam);
    const antesN = (bundle.games || []).map(g => g.name);
    const despuesN = [...antesN, elegido];
    const antes = sueltosDe(lista, antesN, fam), despues = sueltosDe(lista, despuesN, fam);
    const precio = Number(bundle.priceCRC_principal || bundle.priceCRC) || 0;
    const nuevo = precioBundleNuevo(precio, antes, despues);
    const secAct = Number(bundle.priceCRC_secundaria) || 0;
    const secNuevo = secAct && precio ? Math.max(1000, Math.round(secAct * nuevo / precio / 100) * 100) : 0;
    bBox.innerHTML = `
      <div class="jm-bundle">
        <label class="jm-check"><input type="checkbox" name="jb" checked> Sumarlo también al bundle <b>${escapeHtml(bundle.id)}</b> en la tienda</label>
        <p class="field-hint">Ahora: ${antesN.length} ${antesN.length === 1 ? "juego" : "juegos"} a ${formatCRC(precio)}${bundle.discountPct ? ` (−${bundle.discountPct} %)` : ""}.
          ${despues.completa ? `Sueltos en la tienda con el juego nuevo: ${formatCRC(despues.pri)}.` : "A algún juego le falta el precio en el catálogo: no hay suma de referencia."}
          ${nuevo !== precio ? `Manteniendo la misma proporción contra los sueltos, el precio nuevo sería ${formatCRC(nuevo)}.` : ""}</p>
        <label>Precio principal del bundle (₡)
          <input type="number" name="jp" min="1000" step="500" value="${nuevo || ""}">
        </label>
        ${secAct ? `<label>Precio secundaria (₡)
          <input type="number" name="js" min="1000" step="100" value="${secNuevo || secAct}">
        </label>` : ""}
      </div>`;
  };

  const elegir = (titulo) => {
    elegido = String(titulo || "").replace(/\|/g, " ").trim();
    q.value = elegido; sugBox.hidden = true; sugBox.innerHTML = "";
    const ya = [...lista0, acc.game].some(j => invTitleKey(j) === invTitleKey(elegido));
    status.textContent = ya ? `Ojo: “${elegido}” parece estar ya en la cuenta.` : "";
    status.className = ya ? "form-status error" : "form-status";
    saveBtn.disabled = !elegido;
    pintarBundle();
  };
  let tq = null, rq = 0;
  q.addEventListener("input", () => {
    elegido = ""; saveBtn.disabled = true; bBox.innerHTML = "";
    clearTimeout(tq);
    tq = setTimeout(async () => {
      const mio = ++rq, texto = q.value.trim();
      if (searchText(texto).length < 2) { sugBox.hidden = true; return; }
      const l = await invTitulosCatalogo(fam);
      if (mio !== rq) return;
      sugBox.innerHTML = invTitulosQueCoinciden(l, texto).map(x => `<button type="button" class="pf-acc-opt" data-juego="${escapeAttr(x.title)}">
          <span class="pf-acc-game">${escapeHtml(x.title)}</span><span class="inv-chip">${escapeHtml(tipoDeTitulo(x, fam))}</span></button>`).join("")
        + `<button type="button" class="pf-acc-opt" data-juego="${escapeAttr(texto)}"><span class="pf-acc-game">＋ “${escapeHtml(texto)}” así como está</span></button>`;
      sugBox.hidden = false;
    }, 160);
  });
  q.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); const b = sugBox.querySelector("[data-juego]"); if (b && !sugBox.hidden) elegir(b.dataset.juego); }
  });
  sugBox.addEventListener("mousedown", e => e.preventDefault());
  sugBox.addEventListener("click", e => { const b = e.target.closest("[data-juego]"); if (b) elegir(b.dataset.juego); });

  saveBtn.addEventListener("click", async () => {
    if (!elegido) return;
    const conBundle = bundle && modal.querySelector('[name="jb"]')?.checked;
    const precio = Number(modal.querySelector('[name="jp"]')?.value);
    const secIn = modal.querySelector('[name="js"]');
    if (conBundle && !(precio >= 1000)) {
      status.textContent = "El precio del bundle va completo en colones (mínimo ₡1 000).";
      status.className = "form-status error";
      return;
    }
    saveBtn.disabled = true;
    status.textContent = "Guardando…"; status.className = "form-status";
    try {
      await apiPost("/api/purchases", { action: "cuenta-juego", id: acc.cuenta.id, juego: elegido });
    } catch (err) {
      status.textContent = `No se guardó: ${err.message}`; status.className = "form-status error";
      saveBtn.disabled = false;
      return;
    }
    let extra = "";
    if (conBundle) {
      status.textContent = `Actualizando el bundle ${bundle.id}…`;
      const payload = { action: "save", platform: plat, bundle: {
        id: bundle.id,
        title: bundle.title || tituloBundle(bundle.id),
        priceCRC: precio,
        priceCRC_secundaria: secIn ? secIn.value.trim() : "",
        discountPct: bundle.discountPct ?? "", // el descuento lo pone el dueño a ojo: no se toca
        totalSize: bundle.totalSize || "",
        coverUrl: bundle.coverUrl || "",
        date: bundle.date,
        games: [...(bundle.games || []), { name: elegido, size: "" }],
      } };
      try {
        const d = await apiPost("/api/bundles", payload);
        if (d.bundles) adminBundlesCache[plat] = d.bundles;
        try { renderAdminBundles(); } catch {}
        extra = ` · 📦 ${bundle.id} a ${formatCRC(precio)} (sale en la web en 2–3 min)`;
      } catch (err) {
        alert(`El juego quedó en la cuenta, pero el bundle ${bundle.id} no se actualizó: ${err.message}\n\nEditalo en Admin → Bundles.`);
      }
    }
    modal.dataset.sucio = "";
    modal.close();
    showToast(`“${elegido}” sumado a ${acc.email} ✓${extra}`);
    invMarkStale();
    loadInventory();
  });
}

async function openCodigosModal(ref) {
  const accC = invFindAccount(ref);
  const email = accC?.email || invRef(ref).email;
  const plataforma = accC?.family || invRef(ref).fam || undefined;
  let modal = document.getElementById("codigosModal");
  if (!modal) {
    modal = document.createElement("dialog");
    modal.id = "codigosModal";
    modal.className = "edit-modal admin-form";
    document.body.appendChild(modal);
  }
  modalFijo(modal);
  const pintar = (d, msg = "") => {
    const r = d.resumen || {};
    const filas = (d.codigos || []).map(x => `
      <tr class="cod-${escapeAttr(x.e)}">
        <td><code>${escapeHtml(x.c)}</code></td>
        <td>${escapeHtml(COD_ESTADOS[x.e] || x.e)}</td>
        <td>${x.rm ? escapeHtml(fmtClientId(x.rm)) : ""}${x.f ? ` · ${escapeHtml(x.f)}` : ""}${x.fu ? ` · usado ${escapeHtml(x.fu)}` : ""}</td>
        <td>${x.e === "libre" ? `<button type="button" class="pc-btn pc-copy" data-copy-value="${escapeAttr(x.c)}">${COPY_ICON}<span>Copiar</span></button>`
          : x.e === "entregado" ? `<button type="button" class="pc-btn" data-cod-marcar="usado" data-cod="${escapeAttr(x.c)}" title="El cliente lo usó: sale de su compra y recibe otro">Marcar usado</button>`
          : x.e === "usado" ? `<button type="button" class="pc-btn" data-cod-marcar="entregado" data-cod="${escapeAttr(x.c)}" title="Se marcó por error: vuelve a la compra del cliente">Deshacer</button>` : ""}</td>
      </tr>`).join("");
    modal.innerHTML = `
      <h3>🔑 Códigos de ${escapeHtml(email)}</h3>
      <p class="field-hint">Solo vos ves esta lista. Cada venta recibe 2 libres y el cliente ve únicamente los suyos.
        <b>Usado</b>: el cliente tocó "Ya lo usé" (Sony los acepta una vez) y recibió otro, hasta 5 por venta. <b>Expuesto</b>: un cliente lo vio cuando se copiaban todos (no se vuelve a dar). <b>Anulado</b>: Sony lo invalidó al generar un set nuevo; al cargar el set nuevo, cada cliente recibe sus códigos nuevos solo.</p>
      <p><span class="inv-chip is-free">${r.libres || 0} libres</span> <span class="inv-chip">${r.entregados || 0} entregados</span>
        ${r.usados ? `<span class="inv-chip">${r.usados} ${r.usados === 1 ? "usado" : "usados"}</span>` : ""}
        ${r.expuestos ? `<span class="inv-chip">${r.expuestos} expuestos</span>` : ""} ${r.anulados ? `<span class="inv-chip">${r.anulados} anulados</span>` : ""}</p>
      ${(r.libres || 0) <= 2 ? `<p class="form-status error">Quedan pocos códigos libres: generá un set nuevo en Sony (Seguridad → Verificación en dos pasos → Códigos de respaldo) y pegalo abajo.</p>` : ""}
      ${filas ? `<div class="cod-table-wrap"><table class="cod-table"><thead><tr><th>Código</th><th>Estado</th><th>Cliente</th><th></th></tr></thead><tbody>${filas}</tbody></table></div>` : `<p>Esta cuenta todavía no tiene códigos cargados.</p>`}
      <label>Set nuevo de códigos (uno por línea)
        <textarea id="codNuevos" rows="4" placeholder="Pegá los 10 códigos nuevos de Sony"></textarea>
      </label>
      <label class="checkbox-label"><input id="codAgregar" type="checkbox"> Agregar sin anular los anteriores (si no generaste un set nuevo)</label>
      <div class="edit-modal-actions">
        <button id="codGuardar" type="button">Guardar códigos</button>
        <button id="codCerrar" type="button" class="admin-modal-cancel">Cerrar</button>
      </div>
      <p id="codStatus" class="form-status">${escapeHtml(msg)}</p>`;
    modal.querySelector("#codCerrar").addEventListener("click", () => modal.close());
    modal.querySelectorAll("[data-copy-value]").forEach(b => b.addEventListener("click", () => {
      navigator.clipboard?.writeText(b.dataset.copyValue).then(() => showToast("Código copiado")).catch(() => {});
    }));
    modal.querySelectorAll("[data-cod-marcar]").forEach(b => b.addEventListener("click", async () => {
      const usado = b.dataset.codMarcar === "usado";
      if (usado && !confirm(`¿Marcar ${b.dataset.cod} como usado? Sale de la compra del cliente y, si hay libres, recibe otro.`)) return;
      b.disabled = true;
      try {
        const r2 = await apiPost("/api/purchases", { action: "codigos-marcar", account_email: email, plataforma, codigo: b.dataset.cod, estado: b.dataset.codMarcar });
        invMarkStale();
        pintar(r2, usado ? (r2.repuestos ? "✓ Marcado usado: el cliente recibió otro código." : r2.motivo === "tope" ? "✓ Marcado usado. Esa venta ya recibió el máximo (5): no se le dio otro." : r2.motivo === "sin-libres" ? "✓ Marcado usado. No quedan libres: cargá un set nuevo." : "✓ Marcado usado.") : "✓ Volvió a la compra del cliente.");
      } catch (err) { b.disabled = false; showToast(err.message, "error"); }
    }));
    modal.querySelector("#codGuardar").addEventListener("click", async () => {
      const st = modal.querySelector("#codStatus");
      const texto = modal.querySelector("#codNuevos").value;
      const agregar = modal.querySelector("#codAgregar").checked;
      if (!texto.trim()) { st.textContent = "Pegá los códigos primero."; st.className = "form-status error"; return; }
      if (!agregar && !confirm("Todos los códigos anteriores sin usar quedan ANULADOS (Sony los invalida al generar un set nuevo), también los que tienen los clientes: cada cliente recibe sus códigos nuevos automáticamente. ¿Seguir?")) return;
      st.textContent = "Guardando..."; st.className = "form-status";
      try {
        const r2 = await apiPost("/api/purchases", { action: "codigos-guardar", account_email: email, plataforma, codigos: texto, modo: agregar ? "agregar" : "reemplazar" });
        invMarkStale();
        await cargar(`✓ ${r2.agregados} ${r2.agregados === 1 ? "código nuevo" : "códigos nuevos"} guardados.`
          + (r2.repetidos ? ` ${r2.repetidos} ya ${r2.repetidos === 1 ? "estaba" : "estaban"} en la lista.` : "")
          + (r2.ignorados?.length ? ` ⚠️ No ${r2.ignorados.length === 1 ? "entró" : "entraron"} (no ${r2.ignorados.length === 1 ? "parece" : "parecen"} código): ${r2.ignorados.join(", ")}.` : "")
          + (r2.clientes_actualizados ? ` ${r2.clientes_actualizados} ${r2.clientes_actualizados === 1 ? "cliente recibió" : "clientes recibieron"} sus códigos nuevos.` : "")
          + (r2.clientes_sin_codigos ? ` ⚠️ A ${r2.clientes_sin_codigos} no les alcanzó: cargá más.` : ""));
      } catch (err) { st.textContent = err.message; st.className = "form-status error"; }
    });
  };
  const cargar = async (msg) => {
    try {
      pintar(await apiPost("/api/purchases", { action: "codigos-cuenta", account_email: email, plataforma }), msg);
    } catch (err) {
      modal.innerHTML = `<h3>🔑 Códigos</h3><p class="form-status error">${escapeHtml(err.message)}</p><div class="edit-modal-actions"><button type="button" class="admin-modal-cancel" id="codCerrar">Cerrar</button></div>`;
      modal.querySelector("#codCerrar").addEventListener("click", () => modal.close());
    }
  };
  modal.innerHTML = `<p>Cargando códigos...</p>`;
  if (!modal.open) modal.showModal();
  await cargar();
}

// Siguiente código libre de bundle de la web: BPS### (PlayStation) o BXB### (Xbox),
// mirando los bundles publicados y las cuentas ya enlazadas ("Web: BPS006").
async function siguienteBundleId(fam) {
  const xb = fam === "Xbox";
  if (!adminBundlesCache.ps.length && !adminBundlesCache.xbox.length) {
    const d = await apiPost("/api/bundles", { action: "list" });
    adminBundlesCache = { ps: d.ps || [], xbox: d.xbox || [] };
  }
  const pre = xb ? "BXB" : "BPS", re = new RegExp(`\\b${pre}(\\d{3,})\\b`, "gi");
  let max = 0;
  const ver = t => { for (const m of String(t || "").matchAll(re)) max = Math.max(max, Number(m[1])); };
  for (const b of adminBundlesCache[xb ? "xbox" : "ps"]) { ver(b.id); ver(b.title); }
  // Las cuentas también cuentan: un bundle que se saca del JSON para
  // ocultarlo deja su cuenta con "Web: BPS0xx".
  if (!invLoaded) await loadInventory();
  if (!invLoaded) throw new Error("No se pudieron leer las cuentas para elegir el código.");
  for (const a of invAccounts()) ver(a.bundleId);
  return pre + String(max + 1).padStart(3, "0");
}
const tituloBundle = id => `Bundle ${esBundleXbox(id) ? "Xbox" : "Play Station"} ⚔️ ${id}`;

// pre: datos para una cuenta nueva ({ juego, plataforma }), p. ej. desde "¿Lo tengo?".
async function openCuentaModal(acc, pre = {}) {
  let modal = document.getElementById("cuentaModal");
  if (!modal) {
    modal = document.createElement("dialog");
    modal.id = "cuentaModal";
    modal.className = "edit-modal admin-form";
    document.body.appendChild(modal);
  }
  let c = acc?.cuenta || null;
  let password = "";
  if (acc) {
    try {
      const r = await invFetchAccount(acc.key);
      if (r.cuenta) { c = r.cuenta; password = r.cuenta.password || ""; }
      else password = r.purchases[r.purchases.length - 1]?.account_password || "";
    } catch (err) { showToast(err.message); }
  }
  const v = {
    plataforma: c?.plataforma || acc?.family || pre.plataforma || "PlayStation",
    juego: c?.juego || acc?.game || pre.juego || "",
    correo: c?.correo || acc?.email || "",
    region: c?.region || "",
    tipo: c?.tipo || "auto",
    notas: notasSinJuegos(c?.notas),
    costo_usd: c?.costo_usd != null ? String(c.costo_usd) : "",
    fecha_compra: String(c?.fecha_compra || "").slice(0, 10),
  };
  const regions = [...new Set(["USA", "Turkey", ...invAccounts().map(a => a.region).filter(Boolean)])];
  const sales = acc?.sales?.length || 0;
  // Juegos extra guardados en las notas ("Juegos: principal | a | b").
  const extrasGuardados = juegosDeNotas(c?.notas).filter(j => invTitleKey(j) !== invTitleKey(v.juego));
  // Cuenta que ya está enlazada a un bundle ("Web: BPS005"): no se publica otro.
  // Si el código está en las notas pero el bundle no está publicado (falló al
  // publicar), se ofrece publicarlo con ESE código.
  const webId = ((v.notas.match(/\bWeb:\s*(B(?:PS|XB)\d{3,})/i) || [])[1] || "").toUpperCase();
  const bundlesLeidos = adminBundlesCache.ps.length + adminBundlesCache.xbox.length > 0;
  const webPendiente = webId && bundlesLeidos && ![...adminBundlesCache.ps, ...adminBundlesCache.xbox].some(b => String(b.id).toUpperCase() === webId) ? webId : "";
  if (webPendiente) v.notas = v.notas.replace(/\s*(?:·\s*)?Web:\s*B(?:PS|XB)\d{3,}\s*(?:·\s*)?/i, " ").replace(/^\s*·\s*|\s*·\s*$/g, "").trim();
  const yaWeb = !!webId && !webPendiente;
  modal.innerHTML = `
    <h3>${c ? "Editar cuenta" : acc ? "Registrar cuenta" : "Nueva cuenta"}</h3>
    <div class="row">
      <label>Plataforma
        <select name="plataforma">
          ${["PlayStation", "Xbox", "Nintendo"].map(p => `<option value="${p}"${v.plataforma === p ? " selected" : ""}>${p}</option>`).join("")}
        </select>
      </label>
      <label>Región
        <input name="region" type="text" list="cuentaRegions" value="${escapeAttr(v.region)}" placeholder="USA, Turkey…" autocomplete="off">
        <datalist id="cuentaRegions">${regions.map(r => `<option value="${escapeAttr(r)}">`).join("")}</datalist>
      </label>
    </div>
    <div class="pf-acc-field cuenta-juego-field">
      <label>Juego
        <input name="juego" type="text" required value="${escapeAttr(v.juego)}" placeholder="Escribí y elegí de la lista: Grand Theft Auto V…" autocomplete="off">
      </label>
      <div class="pf-acc-suggest cuenta-juego-suggest" hidden></div>
    </div>
    ${!c && !acc ? `<p class="field-hint cuenta-dup-hint" hidden></p>` : ""}
    <label class="cuenta-tipo-field">Cupos (PlayStation)
      <select name="tipo">
        <option value="auto">Automático (según el catálogo)</option>
        <option value="cross">PS4 y PS5 · 5 cupos</option>
        <option value="ps5only">Solo PS5 · 3 cupos</option>
      </select>
      <small class="field-hint cuenta-tipo-hint"></small>
    </label>
    <label>Juegos extra de la cuenta (opcional)
      <textarea name="extras" rows="3" autocomplete="off" placeholder="Si la cuenta trae más juegos, uno por línea:&#10;Need for Speed Payback&#10;Hogwarts Legacy | 80 GB">${escapeHtml(extrasGuardados.join("\n"))}</textarea>
      <small class="field-hint">Quedan anotados en la cuenta (“Juegos: …” en las notas). Opcional el peso después de “ | ”. Podés pegar la lista entera.</small>
    </label>
    <div class="pf-acc-field cuenta-extra-add">
      <input class="cuenta-extra-q" type="text" placeholder="＋ Agregar un juego: escribí y elegí de la lista (re 4, gta…)" autocomplete="off" aria-label="Agregar un juego extra">
      <div class="pf-acc-suggest cuenta-extra-suggest" hidden></div>
    </div>
    <div class="cuenta-extras-check" hidden></div>
    ${yaWeb ? `<div class="cuenta-bundle-sync" hidden></div>` : ""}
    ${!yaWeb ? `<div class="cuenta-bundle" hidden>
      <label class="checkbox-label">
        <input name="pub_bundle" type="checkbox">
        📦 Publicar de una vez en Bundles de la web
      </label>
      <div class="cuenta-bundle-campos" hidden>
        <div class="row">
          <label>Precio principal (₡)
            <input name="b_precio" type="number" min="1000" step="1" placeholder="8500">
          </label>
          <label>Precio secundaria (₡) — no se publica
            <input name="b_precio_sec" type="number" min="1000" step="1" placeholder="Opcional: 6000">
          </label>
        </div>
        <div class="row">
          <label>Descuento (%)
            <input name="b_desc" type="number" min="1" max="99" step="1" placeholder="Opcional: 40">
          </label>
          <label>Peso total
            <input name="b_peso" type="text" placeholder="Opcional: 109 GB" autocomplete="off">
          </label>
        </div>
        <label>Portada — subí una imagen
          <input name="b_portada_file" type="file" accept="image/*">
        </label>
        <label>…o pegá un enlace de imagen
          <input name="b_portada" type="text" placeholder="https://…/portada.jpg" autocomplete="off">
        </label>
        <small class="field-hint cuenta-bundle-hint"></small>
        <small class="field-hint cuenta-bundle-ref"></small>
      </div>
    </div>` : ""}
    <label>Correo de la cuenta
      <span class="cuenta-correo-row">
        <input name="correo" type="text" required value="${escapeAttr(v.correo)}" autocomplete="off" placeholder="gta6ultimate3@reymidascr.com">
        ${!c && !acc ? `<button type="button" class="pc-btn" id="cuentaSugerir" title="Siguiente correo libre según el juego">Sugerir</button>` : ""}
      </span>
      <small class="field-hint cuenta-correo-hint"></small>
    </label>
    ${!c && !acc ? `<label class="checkbox-label cuenta-crear-correo">
      <input name="crear_correo" type="checkbox" checked>
      Crear el correo en Banahosting (con la contraseña de abajo, o una generada si la dejás vacía)
    </label>` : ""}
    ${c && /@reymidascr\.com$/i.test(v.correo) ? `<div class="cuenta-mail">
      <button type="button" class="pc-btn" id="cuentaMailBtn">📩 Correos de PlayStation</button>
      <div id="cuentaMailBox" class="cuenta-mail-box" hidden></div>
    </div>` : ""}
    ${sales && c ? `<p class="field-hint">Si cambiás el correo, sus ${sales} ${sales === 1 ? "venta pasa" : "ventas pasan"} al correo nuevo.</p>` : ""}
    <label>Contraseña de la cuenta
      <input name="password" type="text" value="${escapeAttr(password)}" autocomplete="off">
      <small class="field-hint cuenta-pwd-hint"></small>
    </label>
    <div class="row">
      <label>Costo de la licencia (USD)
        <input name="costo_usd" type="text" inputmode="decimal" value="${escapeAttr(v.costo_usd)}" placeholder="Ej: 19.99" autocomplete="off">
        <small class="field-hint cuenta-costo-hint"></small>
      </label>
      <label>Fecha de compra
        <input name="fecha_compra" type="date" value="${escapeAttr(v.fecha_compra)}">
      </label>
    </div>
    ${!c ? `<label>Códigos de verificación (opcional)
      <textarea name="codigos" rows="4" placeholder="Pegá los 10 códigos de Sony, uno por línea" autocomplete="off"></textarea>
      <small class="field-hint">Se guardan en la bóveda de la cuenta (🔑) al registrarla.</small>
    </label>` : ""}
    <label>Notas
      <textarea name="notas" rows="2" placeholder="Opcional">${escapeHtml(v.notas)}</textarea>
    </label>
    <div class="edit-modal-actions">
      <button id="cuentaSaveBtn" type="button">Guardar cuenta</button>
      <button id="cuentaCancelBtn" type="button" class="admin-modal-cancel">Cancelar</button>
      ${c ? `<button id="cuentaDeleteBtn" type="button" class="admin-modal-delete">🗑 Eliminar cuenta</button>` : ""}
    </div>
    <p id="cuentaStatus" class="form-status"></p>`;
  const $ = n => modal.querySelector(`[name="${n}"]`);
  $("tipo").value = v.tipo;
  const tipoField = modal.querySelector(".cuenta-tipo-field");
  const hint = modal.querySelector(".cuenta-tipo-hint");
  const syncTipo = () => {
    tipoField.style.display = $("plataforma").value === "PlayStation" ? "" : "none";
    const k = invPsKind($("juego").value);
    hint.textContent = $("tipo").value !== "auto" ? "Elegido a mano: manda sobre el catálogo."
      : k === "ps5only" ? "El catálogo dice: solo PS5 (3 cupos)."
      : k === "cross" ? "El catálogo dice: PS4 y PS5 (5 cupos)."
      : "El juego no aparece en el catálogo: elegí a mano si es PS4 o solo PS5.";
  };
  ["plataforma", "tipo"].forEach(n => $(n).addEventListener("change", syncTipo));
  const crear = $("crear_correo");
  // Solo se pueden crear correos @reymidascr.com: con otro dominio la casilla
  // se apaga sola (es una cuenta que ya existe en otro lado).
  const syncCrear = () => {
    if (!crear) return;
    const mail = $("correo").value.trim().toLowerCase();
    const otroDominio = mail.includes("@") && !/@reymidascr\.com$/.test(mail);
    if (crear.dataset.off === "1") { crear.checked = false; crear.disabled = true; $("password").placeholder = ""; modal.querySelector(".cuenta-pwd-hint").textContent = ""; return; }
    if (otroDominio) crear.checked = false;
    crear.disabled = otroDominio;
    crear.closest("label").title = otroDominio ? "Solo se crean correos @reymidascr.com" : "";
    // El campo de contraseña se ve siempre: con "Crear el correo" es opcional.
    const pwd = $("password");
    pwd.placeholder = crear.checked ? "Vacía = se genera sola" : "";
    modal.querySelector(".cuenta-pwd-hint").textContent = crear.checked
      ? "Opcional: poné la que vas a usar en PlayStation/Xbox (8+ caracteres, letras y números) o dejala vacía y se genera una." : "";
  };
  crear?.addEventListener("change", syncCrear);
  $("correo").addEventListener("input", () => { correoTocado = true; syncCrear(); });
  // Si crear correos no está activado en el servidor (falta el token de
  // cPanel), la casilla se apaga y se explica cómo seguir.
  if (crear) {
    apiPost("/api/purchases", { action: "correo-estado" }).then(st => {
      if (st.crear_correos || st.comodin) return; // con el comodín no hace falta cPanel
      crear.dataset.off = "1";
      crear.checked = false;
      crear.disabled = true;
      crear.closest("label").insertAdjacentHTML("afterend", `<p class="field-hint">Crear correos automáticamente todavía no está activado: crealo en cPanel → Cuentas de correo y registrá la cuenta acá con su contraseña.</p>`);
      syncCrear();
    }).catch(() => {});
  }
  // Sugerir el siguiente correo libre a partir del juego (solo cuentas nuevas).
  let correoTocado = false;
  const hintCorreo = modal.querySelector(".cuenta-correo-hint");
  const sugerir = async (forzar) => {
    if (!crear?.checked) return;
    if (correoTocado && !forzar) return;
    const base = forzar && $("correo").value.trim() && !$("correo").value.includes("@")
      ? $("correo").value.trim().replace(/-?\d+$/, "").toLowerCase().replace(/[^a-z0-9]/g, "")
      : correoBase($("juego").value);
    if (base.length < 3) { if (forzar) hintCorreo.textContent = "Escribí primero el juego."; return; }
    hintCorreo.textContent = "Buscando el siguiente número libre…";
    try {
      const r = await apiPost("/api/purchases", { action: "correo-sugerir", base });
      $("correo").value = r.sugerido;
      correoTocado = false;
      hintCorreo.textContent = r.ocupados.length ? `Ya existen: ${r.ocupados.slice(-4).join(", ")}${r.ocupados.length > 4 ? "…" : ""}` : "Es el primero con ese nombre.";
    } catch (err) {
      hintCorreo.textContent = err.message;
    }
  };
  $("juego").addEventListener("change", () => sugerir(false));
  modal.querySelector("#cuentaSugerir")?.addEventListener("click", () => sugerir(true));
  syncCrear();
  modal.querySelector("#cuentaMailBtn")?.addEventListener("click", async () => {
    const box = modal.querySelector("#cuentaMailBox");
    box.hidden = false;
    box.innerHTML = "Buscando correos de PlayStation…";
    try {
      const r = await apiPost("/api/purchases", { action: "correo-leer", correo: v.correo });
      box.innerHTML = r.mensajes.length ? r.mensajes.map(m => `
        <div class="cuenta-mail-msg">
          <strong>${escapeHtml(m.asunto || "(sin asunto)")}</strong>
          <span>${escapeHtml(new Date(m.fecha).toLocaleString("es-CR"))}</span>
          ${m.codigos.map(cd => `<div class="pc-value-row"><code class="pc-value">${escapeHtml(cd)}</code><button type="button" class="pc-btn pc-copy" data-copy-value="${escapeAttr(cd)}">${COPY_ICON}<span>Copiar</span></button></div>`).join("")}
          ${m.enlaces.map(l => `<a href="${escapeAttr(l)}" target="_blank" rel="noopener">Abrir enlace de verificación</a>`).join("")}
        </div>`).join("") : "No llegó ningún correo de PlayStation en los últimos 7 días.";
    } catch (err) {
      box.textContent = err.message;
    }
  });
  $("juego").addEventListener("input", syncTipo);
  syncTipo();
  cuentaJuegoAutocompletar(modal, { nueva: !c && !acc, alElegir: syncTipo }); // el "change" del juego hace lo demás (correo, costo, bundle)
  if (pre.juego && !c && !acc) sugerir(false);
  // Costo: muestra en colones y, si está vacío, sugiere el precio normal del catálogo.
  const costoHint = modal.querySelector(".cuenta-costo-hint");
  const syncCosto = () => {
    const n = Number(String($("costo_usd").value).replace(",", "."));
    const cat = invCatalogUSD($("juego").value);
    costoHint.textContent = n > 0
      ? `≈ ${formatCRC(Math.round(n * CONFIG.pricing.costoPorDolar))} (× ₡${CONFIG.pricing.costoPorDolar} por dólar)`
      : cat ? `Precio normal en el catálogo: $${cat}. Si la compraste en oferta, poné lo que pagaste.` : "Lo que pagaste en la PlayStation Store, en dólares.";
  };
  $("costo_usd").addEventListener("input", syncCosto);
  $("juego").addEventListener("change", syncCosto);
  syncCosto();
  // Juegos extra y bundle de la web (solo cuentas nuevas, PlayStation o Xbox).
  const bundleBox = modal.querySelector(".cuenta-bundle");
  const bundleCampos = modal.querySelector(".cuenta-bundle-campos");
  const bundleHint = modal.querySelector(".cuenta-bundle-hint");
  let bundleIdNuevo = "";
  const extrasDe = () => parseGamesText($("extras")?.value || "");
  const syncBundle = async () => {
    if (!bundleBox) return;
    const fam = $("plataforma").value;
    bundleBox.hidden = fam === "Nintendo" || !extrasDe().length;
    if (bundleBox.hidden) $("pub_bundle").checked = false;
    bundleCampos.hidden = !$("pub_bundle").checked;
    if (bundleCampos.hidden) return;
    bundleHint.textContent = "Buscando el siguiente código de bundle…";
    try {
      bundleIdNuevo = webPendiente || await siguienteBundleId(fam);
      if ($("plataforma").value !== fam) return;
      const juegos = [$("juego").value.trim(), ...extrasDe().map(g => g.name)].filter(Boolean);
      bundleHint.textContent = `Se publica como “${tituloBundle(bundleIdNuevo)}” con ${juegos.length} juegos (${juegos.join(", ")}) y la cuenta queda enlazada (“Web: ${bundleIdNuevo}”). Aparece en la web en 2–3 minutos.`;
    } catch (err) {
      bundleIdNuevo = "";
      bundleHint.textContent = `No se pudo leer la lista de bundles: ${err.message}`;
    }
  };
  if (bundleBox) {
    $("extras").addEventListener("input", () => { bundleBox.hidden = $("plataforma").value === "Nintendo" || !extrasDe().length; });
    $("extras").addEventListener("change", syncBundle);
    $("pub_bundle").addEventListener("change", syncBundle);
    $("plataforma").addEventListener("change", syncBundle);
    $("juego").addEventListener("change", () => { if ($("pub_bundle").checked) syncBundle(); });
    syncBundle(); // al editar una cuenta con juegos extra, la casilla aparece de una vez
  }
  cuentaExtrasEditor(modal);
  // Cuenta ya enlazada a un bundle publicado (11/12/2026): si al editarla la
  // lista de juegos no coincide con la del bundle, se ofrece actualizar el
  // bundle en el mismo guardado (como ＋ Juego). Se suman los juegos de la
  // cuenta que el bundle no tiene; se quitan solo los que se borraron de la
  // cuenta en esta edición (nunca por faltar en notas viejas).
  const syncBox = modal.querySelector(".cuenta-bundle-sync");
  const normJ = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const listaGuardada = [v.juego, ...extrasGuardados].filter(Boolean);
  let bundleSync = null; // { bundle, plat, games } cuando hay algo que actualizar
  const bundleEnlazado = async () => {
    const plat = $("plataforma").value === "Xbox" ? "xbox" : "ps";
    if (!(adminBundlesCache[plat] || []).length) {
      try { const d = await apiPost("/api/bundles", { action: "list" }); adminBundlesCache = { ps: d.ps || [], xbox: d.xbox || [] }; } catch {}
    }
    const b = (adminBundlesCache[plat] || []).find(x => String(x.id).toUpperCase() === webId) || null;
    return b ? { bundle: b, plat } : null;
  };
  let reqSync = 0;
  const pintarSync = async () => {
    if (!syncBox) return;
    const mio = ++reqSync;
    const enl = await bundleEnlazado();
    if (mio !== reqSync) return;
    bundleSync = null;
    if (!enl) { syncBox.hidden = true; syncBox.innerHTML = ""; return; }
    const { bundle, plat } = enl;
    const extras = extrasDe();
    const cuenta = [{ name: $("juego").value.trim(), size: "" }, ...extras].filter(g => g.name);
    const enCuenta = new Set(cuenta.map(g => normJ(g.name)));
    const borrados = new Set(listaGuardada.map(normJ).filter(k => !enCuenta.has(k)));
    const actuales = bundle.games || [];
    const enBundle = new Set(actuales.map(g => normJ(g.name)));
    const nuevos = cuenta.filter(g => !enBundle.has(normJ(g.name)));
    const quitados = actuales.filter(g => borrados.has(normJ(g.name)));
    if (!nuevos.length && !quitados.length) { syncBox.hidden = true; syncBox.innerHTML = ""; return; }
    const games = [...actuales.filter(g => !borrados.has(normJ(g.name))), ...nuevos.map(g => ({ name: g.name, size: g.size || "" }))];
    const fam = $("plataforma").value;
    const lista = await invTitulosCatalogo(fam);
    if (mio !== reqSync) return;
    const antes = sueltosDe(lista, actuales.map(g => g.name), fam), despues = sueltosDe(lista, games.map(g => g.name), fam);
    const precio = Number(bundle.priceCRC_principal || bundle.priceCRC) || 0;
    const nuevo = precioBundleNuevo(precio, antes, despues);
    const secAct = Number(bundle.priceCRC_secundaria) || 0;
    const secNuevo = secAct && precio ? Math.max(1000, Math.round(secAct * nuevo / precio / 100) * 100) : 0;
    // Lo que el dueño ya tocó en el formulario se respeta al repintar.
    const prev = { on: syncBox.querySelector('[name="bs_on"]'), p: syncBox.querySelector('[name="bs_precio"]'), s: syncBox.querySelector('[name="bs_sec"]') };
    syncBox.innerHTML = `
      <div class="jm-bundle">
        <label class="jm-check"><input type="checkbox" name="bs_on" checked> Actualizar también el bundle <b>${escapeHtml(bundle.id)}</b> de la tienda</label>
        <p class="field-hint">El bundle tiene ${actuales.length} ${actuales.length === 1 ? "juego" : "juegos"} a ${formatCRC(precio)}${bundle.discountPct ? ` (−${bundle.discountPct} %)` : ""}.
          ${nuevos.length ? `Se suma: ${escapeHtml(nuevos.map(g => g.name).join(", "))}.` : ""}
          ${quitados.length ? `Se quita: ${escapeHtml(quitados.map(g => g.name).join(", "))}.` : ""}
          ${despues.completa ? `Sueltos en la tienda: ${formatCRC(despues.pri)}.` : "A algún juego le falta el precio en el catálogo: no hay suma de referencia."}
          ${nuevo !== precio ? `Con la misma proporción contra los sueltos, el precio sería ${formatCRC(nuevo)}.` : ""}</p>
        <label>Precio principal del bundle (₡)
          <input type="number" name="bs_precio" min="1000" step="500" value="${nuevo || ""}">
        </label>
        ${secAct ? `<label>Precio secundaria (₡)
          <input type="number" name="bs_sec" min="1000" step="100" value="${secNuevo || secAct}">
        </label>` : ""}
      </div>`;
    const keep = (el, n) => { const nv = syncBox.querySelector(`[name="${n}"]`); if (el && nv && el.dataset.tocado) { nv.value = el.value; nv.dataset.tocado = "1"; } };
    keep(prev.p, "bs_precio"); keep(prev.s, "bs_sec");
    if (prev.on && !prev.on.checked) syncBox.querySelector('[name="bs_on"]').checked = false;
    syncBox.querySelectorAll('input[type="number"]').forEach(i => i.addEventListener("input", () => { i.dataset.tocado = "1"; }));
    syncBox.hidden = false;
    bundleSync = { bundle, plat, games };
  };
  if (syncBox) {
    let tSync = null;
    const luego = () => { clearTimeout(tSync); tSync = setTimeout(pintarSync, 250); };
    ["extras", "juego", "plataforma"].forEach(n => { $(n).addEventListener("input", luego); $(n).addEventListener("change", luego); });
    pintarSync();
  }
  // Actualiza el bundle enlazado después de guardar la cuenta. Si falla, la
  // cuenta ya quedó guardada: se avisa para editarlo en Bundles.
  const actualizarBundle = async () => {
    if (!bundleSync || !syncBox?.querySelector('[name="bs_on"]')?.checked) return "";
    const { bundle, plat, games } = bundleSync;
    const precio = Number(syncBox.querySelector('[name="bs_precio"]')?.value);
    const secIn = syncBox.querySelector('[name="bs_sec"]');
    status.textContent = `Actualizando el bundle ${bundle.id}…`;
    try {
      const d = await apiPost("/api/bundles", { action: "save", platform: plat, bundle: {
        id: bundle.id,
        title: bundle.title || tituloBundle(bundle.id),
        priceCRC: precio,
        priceCRC_secundaria: secIn ? secIn.value.trim() : "",
        discountPct: bundle.discountPct ?? "", // el descuento lo pone el dueño a ojo: no se toca
        totalSize: bundle.totalSize || "",
        coverUrl: bundle.coverUrl || "",
        date: bundle.date,
        games,
      } });
      if (d.bundles) adminBundlesCache[plat] = d.bundles;
      try { renderAdminBundles(); } catch {}
      return ` · 📦 ${bundle.id} actualizado a ${formatCRC(precio)} (sale en la web en 2–3 min)`;
    } catch (err) {
      alert(`La cuenta quedó guardada, pero el bundle ${bundle.id} no se actualizó: ${err.message}\n\nEditalo en Admin → Bundles.`);
      return "";
    }
  };
  // Notas que se guardan: las escritas + "Web: BPS006" + "Juegos: a | b | c"
  // (al final: así lo leen el inventario y la Entrega inmediata).
  const notasFinales = (webId) => {
    const extras = extrasDe().map(g => g.name);
    return [$("notas").value.trim(), webId ? `Web: ${webId}` : "",
      extras.length ? `Juegos: ${[$("juego").value.trim(), ...extras].join(" | ")}` : ""].filter(Boolean).join(" · ");
  };
  modal.showModal();
  modalFijo(modal);
  modal.querySelector("#cuentaCancelBtn").addEventListener("click", () => modal.close());
  const status = modal.querySelector("#cuentaStatus");
  // Cuenta nueva: los códigos pegados van a la bóveda apenas existe la cuenta.
  // Si fallan, la cuenta ya quedó registrada: se avisa y se cargan desde 🔑.
  const guardarCodigos = async (correo, plataforma) => {
    const texto = $("codigos")?.value.trim();
    if (!texto) return "";
    try {
      const r = await apiPost("/api/purchases", { action: "codigos-guardar", account_email: correo, plataforma, codigos: texto, modo: "agregar" });
      return ` · ${r.agregados} ${r.agregados === 1 ? "código guardado" : "códigos guardados"}`
        + (r.ignorados?.length ? ` (⚠️ no ${r.ignorados.length === 1 ? "entró" : "entraron"}: ${r.ignorados.join(", ")})` : "");
    } catch (err) {
      alert(`La cuenta quedó registrada, pero los códigos no se guardaron: ${err.message}\nCargalos desde 🔑 en la cuenta.`);
      return "";
    }
  };
  modal.querySelector("#cuentaSaveBtn").addEventListener("click", async () => {
    if (!$("juego").value.trim() || !$("correo").value.trim()) {
      status.textContent = "Poné el juego y el correo de la cuenta.";
      status.className = "form-status error";
      return;
    }
    // Bundle: se valida todo ANTES de crear la cuenta.
    let pub = null;
    if ($("pub_bundle")?.checked && !bundleBox.hidden) {
      const precio = Number($("b_precio").value);
      const secB = Number($("b_precio_sec").value);
      if ((precio > 0 && precio < 1000) || (secB > 0 && secB < 1000)) {
        status.textContent = "El precio del bundle va completo en colones (ej. 40000, no 40).";
        status.className = "form-status error";
        return;
      }
      if (!(precio > 0)) {
        status.textContent = "Poné el precio principal del bundle (o desmarcá “Publicar en Bundles”).";
        status.className = "form-status error";
        return;
      }
      const file = $("b_portada_file").files[0];
      if (file && file.size > 3 * 1024 * 1024) {
        status.textContent = "La portada es muy pesada (máx ~3 MB).";
        status.className = "form-status error";
        return;
      }
      try {
        if (!bundleIdNuevo) bundleIdNuevo = webPendiente || await siguienteBundleId($("plataforma").value);
      } catch (err) {
        status.textContent = `No se pudo leer la lista de bundles: ${err.message}`;
        status.className = "form-status error";
        return;
      }
      const platform = $("plataforma").value === "Xbox" ? "xbox" : "ps";
      const payload = { action: "save", platform, bundle: {
        id: bundleIdNuevo,
        title: tituloBundle(bundleIdNuevo),
        priceCRC: precio,
        priceCRC_secundaria: $("b_precio_sec").value.trim(),
        discountPct: $("b_desc").value.trim(),
        totalSize: $("b_peso").value.trim(),
        coverUrl: $("b_portada").value.trim(),
        games: [{ name: $("juego").value.trim(), size: "" }, ...extrasDe()],
      } };
      if (file) payload.coverFile = { dataBase64: await readFileAsBase64(file), ext: (file.name.split(".").pop() || "jpg").toLowerCase() };
      pub = { platform, payload };
    }
    if (bundleSync && syncBox.querySelector('[name="bs_on"]')?.checked && !(Number(syncBox.querySelector('[name="bs_precio"]')?.value) >= 1000)) {
      status.textContent = "El precio del bundle va completo en colones (mínimo ₡1 000), o desmarcá “Actualizar también el bundle”.";
      status.className = "form-status error";
      return;
    }
    const notas = notasFinales(pub ? bundleIdNuevo : webPendiente);
    // Publica el bundle después de registrar la cuenta. Si falla, la cuenta
    // ya quedó enlazada ("Web: …"): se carga a mano en Bundles con ese código.
    const publicar = async () => {
      if (!pub) return "";
      status.textContent = `Publicando el bundle ${bundleIdNuevo}…`;
      try {
        const d = await apiPost("/api/bundles", pub.payload);
        adminBundlesCache[pub.platform] = d.bundles || adminBundlesCache[pub.platform];
        renderAdminBundles();
        return ` · 📦 Bundle ${bundleIdNuevo} publicado (sale en la web en 2–3 min)`;
      } catch (err) {
        alert(`La cuenta quedó registrada y enlazada a ${bundleIdNuevo}, pero el bundle no se publicó: ${err.message}\n\nCargalo en Admin → Bundles con el código ${bundleIdNuevo}.`);
        return "";
      }
    };
    status.textContent = "Guardando...";
    status.className = "form-status";
    if (crear?.checked) {
      const pw = $("password").value.trim();
      if (pw && !(pw.length >= 8 && /[a-z]/i.test(pw) && /\d/.test(pw) && !/\s/.test(pw))) {
        status.textContent = "La contraseña tiene que tener al menos 8 caracteres, con letras y números (sin espacios). O dejala vacía y se genera sola.";
        status.className = "form-status error";
        return;
      }
      status.textContent = "Creando el correo en Banahosting…";
      try {
        const r = await apiPost("/api/purchases", {
          action: "cuenta-nueva",
          correo: $("correo").value.trim(),
          password: $("password").value.trim(),
          plataforma: $("plataforma").value,
          juego: $("juego").value,
          region: $("region").value,
          tipo: $("plataforma").value === "PlayStation" ? $("tipo").value : "auto",
          notas,
          costo_usd: $("costo_usd").value,
          fecha_compra: $("fecha_compra").value,
        });
        const cods = await guardarCodigos(r.correo, $("plataforma").value) + await publicar();
        showToast((r.correo_por_comodin ? `Cuenta ${r.correo} lista ✓ (sus correos llegan a ${r.correo_por_comodin})` : `Correo ${r.correo} creado ✓`) + cods);
        modal.close();
        invMarkStale();
        await loadInventory();
        // Se abre la cuenta para ver la contraseña generada y crear la cuenta PSN.
        const nueva = invFindAccount(r.correo, $("plataforma").value);
        if (nueva) openCuentaModal(nueva);
      } catch (err) {
        status.textContent = `Error: ${err.message}`;
        status.className = "form-status error";
      }
      return;
    }
    try {
      await apiPost("/api/purchases", {
        action: "cuenta-save",
        id: c?.id || null,
        plataforma: $("plataforma").value,
        juego: $("juego").value,
        correo: $("correo").value,
        password: $("password").value,
        region: $("region").value,
        tipo: $("plataforma").value === "PlayStation" ? $("tipo").value : "auto",
        notas,
        costo_usd: $("costo_usd").value,
        fecha_compra: $("fecha_compra").value,
      });
      // El bundle se publica también al editar una cuenta (antes solo con las nuevas).
      const cods = (c ? "" : await guardarCodigos($("correo").value.trim(), $("plataforma").value)) + await publicar() + await actualizarBundle();
      showToast((c ? "Cuenta actualizada ✓" : "Cuenta registrada ✓") + cods);
      modal.close();
      invMarkStale();
      loadInventory();
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
      status.className = "form-status error";
    }
  });
  modal.querySelector("#cuentaDeleteBtn")?.addEventListener("click", async () => {
    const msg = sales
      ? `¿Eliminar el registro de esta cuenta? Sus ${sales} ${sales === 1 ? "venta se queda" : "ventas se quedan"} igual.`
      : "¿Eliminar esta cuenta?";
    if (!confirm(msg)) return;
    try {
      await apiPost("/api/purchases", { action: "cuenta-delete", id: c.id });
      showToast("Cuenta eliminada");
      modal.close();
      invMarkStale();
      loadInventory();
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
      status.className = "form-status error";
    }
  });
}

// ===== Pestaña Asistente: crear y revocar accesos limitados =====
let asisSetupDone = false;
async function loadAsistente() {
  const list = document.getElementById("asisList");
  if (!list) return;
  if (!asisSetupDone) {
    asisSetupDone = true;
    document.getElementById("asisForm").addEventListener("submit", async e => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      try {
        const { token } = await apiPost("/api/clients", { action: "asistente-crear", nota: document.getElementById("asisNota").value });
        const box = document.getElementById("asisToken");
        box.hidden = false;
        box.innerHTML = `
          <p><strong>Acceso creado.</strong> Copialo ahora: no se vuelve a mostrar.</p>
          <div class="pc-value-row">
            <code class="pc-value" id="asisTokenValue">${escapeHtml(token)}</code>
            <button type="button" class="pc-btn pc-copy" data-copy-value="${escapeAttr(token)}">${COPY_ICON}<span>Copiar</span></button>
          </div>
          <p class="asis-hint">Pegalo en el formulario seguro que te muestra Claude (no en el chat). Si lo perdés, revocá este y creá otro.</p>`;
        loadAsistente();
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
    list.addEventListener("click", async e => {
      const b = e.target.closest("[data-asis-revoke]");
      if (!b) return;
      if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "¿Seguro? Tocá de nuevo"; return; }
      try {
        await apiPost("/api/clients", { action: "asistente-revocar", id: b.dataset.asisRevoke });
        showToast("Acceso revocado");
        loadAsistente();
      } catch (err) { showToast(err.message); }
    });
  }
  try {
    const { accesos } = await apiPost("/api/clients", { action: "asistente-lista" });
    if (accesos === null) {
      list.innerHTML = `<p class="admin-cofre-warn">Falta crear la tabla de accesos: en Supabase → SQL Editor → New query, pegá <code>migrations/add_asistente.sql</code> y dale Run.</p>`;
      return;
    }
    if (!accesos.length) { list.innerHTML = `<p class="empty-state-small">Todavía no creaste ningún acceso.</p>`; return; }
    const f = d => d ? new Date(d).toLocaleDateString("es-CR", { day: "numeric", month: "short", year: "numeric" }) : "—";
    list.innerHTML = accesos.map(a => {
      const vencido = a.expires_at && new Date(a.expires_at) < new Date();
      const estado = a.revoked_at ? ["Revocado", "is-off"] : vencido ? ["Vencido", "is-off"] : ["Activo", "is-on"];
      return `<div class="asis-row">
        <div><strong>${escapeHtml(a.nota || "Asistente")}</strong><span>Creado ${escapeHtml(f(a.created_at))} · vence ${escapeHtml(f(a.expires_at))}${a.revoked_at ? " · revocado " + escapeHtml(f(a.revoked_at)) : ""}</span></div>
        <span class="asis-state ${estado[1]}">${estado[0]}</span>
        ${!a.revoked_at && !vencido ? `<button type="button" class="admin-modal-delete" data-asis-revoke="${escapeAttr(a.id)}">Revocar</button>` : ""}
      </div>`;
    }).join("");
  } catch (err) {
    list.innerHTML = `<div class="status error">${escapeHtml(err.message)}</div>`;
  }
}

function showClientProfile(client, cardId = "clientProfileCard") {
  const card = document.getElementById(cardId);
  if (!card) return;
  card.hidden = false;
  card.innerHTML = `
    <div class="cp-header">
      ${client.customer_number ? `<span class="cp-id">${escapeHtml(fmtClientId(client.customer_number))}</span>` : ""}
      <span class="cp-email">${escapeHtml(client.email)}</span>
      ${client.full_name ? `<span class="cp-name">${escapeHtml(client.full_name)}</span>` : ""}
      ${client.phone ? `<span class="cp-meta">📱 ${escapeHtml(client.phone)}</span>` : ""}
      ${client.console ? `<span class="cp-meta">🎮 ${escapeHtml(client.console)}</span>` : ""}
    </div>
    <div class="cp-actions">
      <button id="cpEditToggle" class="cp-btn">✎ Editar datos</button>
      <button id="cpResetPassToggle" class="cp-btn">🔑 Cambiar contraseña</button>
    </div>
    <form id="cpEditForm" class="cp-form" hidden>
      <label>Nombre completo
        <input name="full_name" type="text" value="${escapeAttr(client.full_name || "")}">
      </label>
      <label>Email
        <input name="email" type="email" required value="${escapeAttr(client.email)}">
      </label>
      <label>Celular
        <input name="phone" type="tel" value="${escapeAttr(client.phone || "")}" placeholder="8888-8888">
      </label>
      <label>Consola
        <select name="console">
          ${["", "PS5", "PS4", "XBOX", "NINTENDO"].map(v =>
            `<option value="${escapeAttr(v)}"${(client.console || "") === v ? " selected" : ""}>${v || "— Seleccionar —"}</option>`
          ).join("")}
        </select>
      </label>
      <div class="edit-modal-actions">
        <button type="submit">Guardar</button>
        <button type="button" id="cpEditCancel" class="admin-modal-cancel">Cancelar</button>
      </div>
      <p id="cpEditStatus" class="form-status"></p>
    </form>
    <form id="cpResetPassForm" class="cp-form" hidden>
      <label>Nueva contraseña
        <input name="password" type="text" required minlength="6" placeholder="Mínimo 6 caracteres">
      </label>
      <div class="edit-modal-actions">
        <button type="submit">Cambiar contraseña</button>
        <button type="button" id="cpResetCancel" class="admin-modal-cancel">Cancelar</button>
      </div>
      <p id="cpResetStatus" class="form-status"></p>
    </form>
  `;
  card.querySelector("#cpEditToggle").addEventListener("click", () => {
    card.querySelector("#cpEditForm").hidden = !card.querySelector("#cpEditForm").hidden;
    card.querySelector("#cpResetPassForm").hidden = true;
  });
  card.querySelector("#cpEditCancel").addEventListener("click", () => {
    card.querySelector("#cpEditForm").hidden = true;
  });
  card.querySelector("#cpResetPassToggle").addEventListener("click", () => {
    card.querySelector("#cpResetPassForm").hidden = !card.querySelector("#cpResetPassForm").hidden;
    card.querySelector("#cpEditForm").hidden = true;
  });
  card.querySelector("#cpResetCancel").addEventListener("click", () => {
    card.querySelector("#cpResetPassForm").hidden = true;
  });
  card.querySelector("#cpEditForm").addEventListener("submit", async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const status = card.querySelector("#cpEditStatus");
    status.textContent = "Guardando...";
    status.className = "form-status";
    try {
      await apiPost("/api/clients", {
        action: "update",
        id: client.id,
        email: String(fd.get("email")).trim().toLowerCase(),
        full_name: fd.get("full_name") || null,
        phone: fd.get("phone") || null,
        console: fd.get("console") || null,
      });
      client.email = String(fd.get("email")).trim().toLowerCase();
      client.full_name = fd.get("full_name") || null;
      client.phone = fd.get("phone") || null;
      client.console = fd.get("console") || null;
      loadClientsCache();
      showToast("✓ Datos actualizados");
      showClientProfile(client, cardId); // re-render con los datos nuevos (cierra el form)
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
      status.className = "form-status error";
    }
  });
  card.querySelector("#cpResetPassForm").addEventListener("submit", async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const password = String(fd.get("password"));
    const status = card.querySelector("#cpResetStatus");
    status.textContent = "Cambiando...";
    status.className = "form-status";
    try {
      await apiPost("/api/clients", { action: "reset-password", id: client.id, password });
      status.innerHTML = `✓ Contraseña cambiada: <code>${escapeHtml(password)}</code>`;
      status.className = "form-status ok";
      e.target.reset();
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
      status.className = "form-status error";
    }
  });
}

function openEditModal(p, onSaved = loadAdminPurchases) {
  let modal = document.getElementById("editPurchaseModal");
  if (!modal) {
    modal = document.createElement("dialog");
    modal.id = "editPurchaseModal";
    modal.className = "edit-modal admin-form";
    document.body.appendChild(modal);
  }
  modal.innerHTML = `
    <h3>Editar compra — ${p.app_users?.customer_number ? escapeHtml(fmtClientId(p.app_users.customer_number)) + " · " : ""}${escapeHtml(p.app_users?.email || p.id)}</h3>
    <div class="row">
      <label>Fecha de compra
        <input name="purchase_date" type="date" value="${escapeAttr(p.purchase_date)}">
      </label>
      <label>Plataforma
        <select name="platform">
          ${["PS5","PS4","PS3","Xbox","Switch"].map(pl =>
            `<option value="${escapeAttr(pl)}"${p.platform === pl ? " selected" : ""}>${escapeHtml(pl)}</option>`
          ).join("")}
        </select>
      </label>
      <label>Modalidad
        <select name="modality">
          <option value="">—</option>
          ${modalitiesFor(p.platform).map(([v,l]) =>
            `<option value="${escapeAttr(v)}"${p.modality === v ? " selected" : ""}>${escapeHtml(l)}</option>`
          ).join("")}
        </select>
      </label>
      <label>Monto pagado (₡)
        <input name="amount" type="number" min="0" step="1" inputmode="numeric" value="${p.amount != null ? escapeAttr(p.amount) : ""}" placeholder="Ej: 12000">
      </label>
    </div>
    <label>Email de la cuenta vendida
      <input name="account_email" type="text" value="${escapeAttr(p.account_email)}">
    </label>
    <label>Contraseña de la cuenta
      <input name="account_password" type="text" value="${escapeAttr(p.account_password)}">
    </label>
    <label>Nombre del juego titular
      <input name="game_name" type="text" value="${escapeAttr(p.game_name || "")}" placeholder="Ej: God of War Ragnarök">
    </label>
    <label>Juegos incluidos en la cuenta
      <textarea name="games" rows="4" placeholder="Uno por línea">${escapeHtml(p.games || "")}</textarea>
    </label>
    <label>Códigos entregados a este cliente (los ve en su compra)
      <textarea name="verifier_codes" rows="3" placeholder="Uno por línea">${escapeHtml(p.verifier_codes || "")}</textarea>
    </label>
    <div class="edit-codes-row">
      <button id="editMoreCode" type="button" class="pc-btn">＋ Entregar 1 código más</button>
      <span id="editMoreCodeMsg" class="field-hint">Sale de la bóveda de la cuenta y queda anotado a este cliente.</span>
    </div>
    <label>Notas
      <textarea name="notes" rows="2">${escapeHtml(notasSinVip(p.notes))}</textarea>
    </label>
    <label class="checkbox-label">
      <input name="is_redemption" type="checkbox"${p.is_redemption ? " checked" : ""}>
      🎁 Es un CANJE: cambió 7 monedas por este juego gratis (le QUITA 7, no suma). Para darle su moneda, dejala sin marcar.
    </label>
    <label class="checkbox-label">
      <input name="vip" type="checkbox"${esVentaVip(p) ? " checked" : ""}>
      ⭐ Cuenta VIP (solo de este cliente)
    </label>
    <div class="edit-modal-actions">
      <button id="editSaveBtn" type="button">Guardar cambios</button>
      <button id="editCancelBtn" type="button" class="admin-modal-cancel">Cancelar</button>
      <button id="editDeleteBtn" type="button" class="admin-modal-delete">🗑 Eliminar venta</button>
    </div>
    <p id="editModalStatus" class="form-status"></p>
  `;
  modal.showModal();
  const editPlatform = modal.querySelector('[name="platform"]');
  editPlatform.addEventListener("change", () =>
    fillModalitySelect(modal.querySelector('[name="modality"]'), editPlatform.value));
  modal.querySelector("#editCancelBtn").addEventListener("click", () => modal.close());
  modal.querySelector("#editMoreCode").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget, msg = modal.querySelector("#editMoreCodeMsg");
    btn.disabled = true;
    try {
      const r = await apiPost("/api/purchases", { action: "codigos-entregar", purchase_id: p.id, n: 1 });
      const ta = modal.querySelector('[name="verifier_codes"]');
      ta.value = [ta.value.trim(), ...(r.codigos || [])].filter(Boolean).join("\n");
      msg.textContent = `✓ Entregado. Quedan ${r.resumen?.libres ?? "?"} libres en la cuenta.`;
      invMarkStale();
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
  modal.querySelector("#editDeleteBtn").addEventListener("click", async () => {
    if (!confirm("¿Eliminar esta venta? El cupo queda libre otra vez.")) return;
    const status = modal.querySelector("#editModalStatus");
    try {
      await apiPost("/api/purchases", { action: "delete", id: p.id });
      invMarkStale();
      modal.close();
      showToast("Venta eliminada");
      onSaved?.();
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
      status.className = "form-status error";
    }
  });
  modalFijo(modal);
  syncCanjeMonto(modal);
  modal.querySelector("#editSaveBtn").addEventListener("click", async () => {
    const status = modal.querySelector("#editModalStatus");
    syncCanjeMonto(modal); // con monto nunca es canje
    const canjeEdit = modal.querySelector('[name="is_redemption"]').checked;
    status.textContent = "Guardando...";
    status.className = "form-status";
    try {
      await apiPost("/api/purchases", {
        action: "update",
        id: p.id,
        purchase_date: modal.querySelector('[name="purchase_date"]').value,
        platform: modal.querySelector('[name="platform"]').value,
        modality: modal.querySelector('[name="modality"]').value || null,
        amount: modal.querySelector('[name="amount"]').value === "" ? null : modal.querySelector('[name="amount"]').value,
        account_email: modal.querySelector('[name="account_email"]').value,
        account_password: modal.querySelector('[name="account_password"]').value,
        game_name: modal.querySelector('[name="game_name"]').value || null,
        games: modal.querySelector('[name="games"]').value || null,
        verifier_codes: modal.querySelector('[name="verifier_codes"]').value || null,
        notes: modal.querySelector('[name="notes"]').value || null,
        is_redemption: canjeEdit,
        vip: modal.querySelector('[name="vip"]').checked,
      });
      status.textContent = "✓ Guardado";
      status.className = "form-status ok";
      invMarkStale();
      setTimeout(() => { modal.close(); onSaved?.(); }, 700);
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
      status.className = "form-status error";
    }
  });
}

// Lo que la venta hizo con su cuenta (completarCuentaDeVenta en api/purchases.js).
const MOTIVO_SIN_BUNDLE = {
  "secundaria": "es una venta de secundaria (el bundle se publica con el precio de una principal)",
  "sin-precio": "la venta no tiene monto de ₡1 000 o más para ponerle precio",
  "canje": "es un canje del Cofre",
  "vip": "es una cuenta VIP",
};
function resumenCuentaDeVenta(c) {
  if (!c) return "";
  if (c.error) return ` · ⚠ La cuenta no se pudo completar: ${c.error}`;
  let t = c.registrada ? ` · 🗂 Cuenta ${c.correo} registrada en Cuentas` : c.actualizada ? ` · 🗂 Cuenta ${c.correo} actualizada` : "";
  if (c.bundle) t += ` · 📦 Publicada como ${c.bundle.id} (${c.bundle.juegos} juegos, ${formatCRC(c.bundle.precio)}): sale en la web en 2–3 min. Portada y peso se ajustan en Bundles.`;
  else if (MOTIVO_SIN_BUNDLE[c.bundle_motivo]) t += ` · No se publicó en Bundles: ${MOTIVO_SIN_BUNDLE[c.bundle_motivo]}.`;
  return t;
}

// ===== Mensaje de entrega para el cliente (después de guardar una venta) =====
// Texto listo para WhatsApp con los datos de la cuenta. Los códigos de
// verificación NO van en el mensaje: el cliente los ve en Mis compras (así
// toca "Ya lo usé" y recibe otro).
const MODALIDAD_TXT = { principal: "Principal", secundaria: "Secundaria", bundle: "Bundle (cuenta completa)", individual: "Cuenta completa" };
function textoEntrega(e) {
  const nombre = String(e.cliente?.full_name || "").trim().split(/\s+/)[0] || "";
  const xbox = /xbox/i.test(e.platform || "");
  const modalidad = xbox && e.modality === "secundaria" ? "Segundo plano" : (MODALIDAD_TXT[e.modality] || "");
  const juegos = parseGamesText(e.juegos).map(g => g.name).filter(g => invTitleKey(g) !== invTitleKey(e.juego));
  const lineas = [
    `¡Hola${nombre ? ` ${nombre}` : ""}! 👑 Gracias por tu compra en Rey Midas Digitales.`,
    "",
    `🎮 ${e.juego || "Tu juego"}`,
    `🕹️ ${e.platform}${modalidad ? ` · ${modalidad}` : ""}`,
    `📧 Correo: ${e.correo}`,
    `🔑 Contraseña: ${e.password}`,
  ];
  if (juegos.length) lineas.push(`📦 Incluye también: ${juegos.join(", ")}`);
  lineas.push("");
  if (!xbox && e.codigos !== 0) {
    lineas.push(`🔐 ${e.codigos ? `Tus ${e.codigos} códigos de verificación` : "Tus códigos de verificación"} están en reymidascr.com/mi-cuenta → Mis compras. Cada código sirve una sola vez: cuando uses uno, tocá "Ya lo usé" y te damos otro.`);
    lineas.push("");
  }
  lineas.push("Cualquier duda con la instalación, escribinos por aquí. ¡A jugar! 🎮");
  return lineas.join("\n");
}
function waClienteUrl(phone, texto) {
  let n = normalizePhone(phone);
  if (n.length === 8) n = "506" + n; // celular de Costa Rica sin código de país
  return n.length >= 10 ? `https://wa.me/${n}?text=${encodeURIComponent(texto)}` : "";
}
function pfMostrarEntrega(e) {
  const box = document.getElementById("pfEntregaMsg");
  if (!box) return;
  const texto = textoEntrega(e);
  const nombre = e.cliente?.full_name || e.cliente?.email || "el cliente";
  box.innerHTML = `
    <div class="pf-entrega-head">
      <strong>📩 Mensaje para ${escapeHtml(nombre)}</strong>
      <button type="button" class="pf-entrega-x" data-entrega-cerrar aria-label="Cerrar">✕</button>
    </div>
    <textarea rows="11" class="pf-entrega-txt" aria-label="Mensaje para el cliente">${escapeHtml(texto)}</textarea>
    <div class="pf-entrega-btns">
      <button type="button" class="pc-btn" data-entrega-copiar>📋 Copiar mensaje</button>
      ${e.cliente?.phone ? `<button type="button" class="pc-btn" data-entrega-wa="${escapeAttr(e.cliente.phone)}">💬 Abrir WhatsApp de ${escapeHtml(String(e.cliente.full_name || "").split(/\s+/)[0] || "el cliente")}</button>` : `<span class="field-hint">El cliente no tiene celular registrado: copiá el mensaje.</span>`}
    </div>
    <p class="field-hint">Podés corregir el texto antes de copiarlo.</p>`;
  box.hidden = false;
}
document.addEventListener("click", (ev) => {
  const box = ev.target.closest("#pfEntregaMsg");
  if (!box) return;
  const txt = () => box.querySelector(".pf-entrega-txt")?.value || "";
  if (ev.target.closest("[data-entrega-cerrar]")) { box.hidden = true; box.innerHTML = ""; return; }
  if (ev.target.closest("[data-entrega-copiar]")) {
    navigator.clipboard?.writeText(txt()).then(() => showToast("Mensaje copiado ✓"), () => showToast("No se pudo copiar: seleccioná el texto y copialo a mano"));
    return;
  }
  const wa = ev.target.closest("[data-entrega-wa]");
  if (wa) {
    const url = waClienteUrl(wa.dataset.entregaWa, txt());
    if (url) window.open(url, "_blank", "noopener");
    else showToast("El celular del cliente no es válido: copiá el mensaje");
  }
});

async function handleAdminSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const status = document.getElementById("purchaseFormStatus");
  syncCanjeMonto(form); // con monto nunca es canje
  const fd = new FormData(form);

  const clientEmail = String(fd.get("client_email") || "").trim().toLowerCase();
  if (!clientEmail) {
    status.textContent = "Elegí un cliente primero (buscalo por código, email o nombre).";
    status.className = "form-status error";
    return;
  }



  // El campo de la cuenta también busca por juego: lo que se guarda tiene que ser un correo.
  if (!String(fd.get("account_email") || "").includes("@")) {
    status.textContent = "Elegí la cuenta de la lista (escribí el juego o el correo) o poné el correo completo de una cuenta nueva.";
    status.className = "form-status error";
    document.getElementById("pfAccountEmail")?.focus();
    return;
  }

  // Si la cuenta ya existe y ese cupo está lleno, preguntamos antes de guardar.
  const taken = pfSlotTaken(fd.get("account_email"), fd.get("platform"), fd.get("modality"));
  if (taken && !confirm(`${taken}\n\n¿Guardar la venta igual?`)) return;

  status.textContent = "Guardando...";
  status.className = "form-status";

  try {
    const creada = await apiPost("/api/purchases", {
      action: "create",
      client_email: clientEmail,
      purchase_date: fd.get("purchase_date"),
      platform: fd.get("platform"),
      modality: fd.get("modality") || null,
      amount: fd.get("amount") || null,
      account_email: fd.get("account_email"),
      account_password: fd.get("account_password"),
      verifier_codes: fd.get("verifier_codes") || null,
      codigos_entregar: fd.get("codigos_entregar") ?? 2,
      games: fd.get("games") || null,
      game_name: fd.get("game_name") || null,
      notes: fd.get("notes") || null,
      is_redemption: fd.get("is_redemption") === "on",
      vip: fd.get("vip") === "on",
      publicar_bundle: fd.get("publicar_bundle") === "on",
    });
    const cod = creada?.codigos;
    status.textContent = (cod
      ? `✓ Compra cargada · ${cod.entregados} ${cod.entregados === 1 ? "código entregado" : "códigos entregados"} · quedan ${cod.libres} libres en la cuenta${cod.libres <= 2 ? " ⚠ generá códigos nuevos en Sony" : ""}`
      : "✓ Compra cargada") + resumenCuentaDeVenta(creada?.cuenta);
    if (creada?.cuenta?.bundle) adminBundlesCache = { ps: [], xbox: [] }; // se relee con el bundle nuevo
    status.className = "form-status ok";
    pfMostrarEntrega({
      cliente: allClientsCache.find(c => String(c.email || "").toLowerCase() === clientEmail) || null,
      correo: String(fd.get("account_email") || "").trim(),
      password: String(fd.get("account_password") || ""),
      platform: fd.get("platform"),
      modality: fd.get("modality") || "",
      juego: String(fd.get("game_name") || "").trim(),
      juegos: String(fd.get("games") || ""),
      codigos: cod ? cod.entregados : null,
    });
    form.reset();
    syncCanjeMonto(form);
    fillModalitySelect(form.querySelector('[name="modality"]'), form.querySelector('[name="platform"]').value, "");
    form.querySelector('input[name="purchase_date"]').value = new Date().toISOString().slice(0,10);
    clearPurchaseClientSelection();
    pfResetAccount();
    pfGameHint();
    invMarkStale();
    loadAdminPurchases();
  } catch (err) {
    status.textContent = `Error: ${err.message}`;
    status.className = "form-status error";
  }
}


// ============================================================
// 🏆 Ranking de embajadores (api/ranking.js, migrations/add_ranking.sql)
// ============================================================
// Cada cliente invita con su código RM: su enlace lleva ?r=RM0083. Al abrir un
// enlace así, la tienda guarda el código (cookie rmd_ref, 30 días: el registro
// lo usa aunque sea con Google) y avisa una visita por día y por embajador.
const REF_KEY = "rmd_ref", VID_KEY = "rmd_vid";
const MESES_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
function refCodigo(n) { return n ? `RM${String(n).padStart(4, "0")}` : ""; }
function refGuardado() { try { return localStorage.getItem(REF_KEY) || ""; } catch { return ""; } }
// El enlace que comparte un cliente con sesión lleva su código de invitación.
function conInvitacion(url) {
  const n = currentUser?.customer_number;
  if (!n) return url;
  try { const u = new URL(url, location.origin); u.searchParams.set("r", refCodigo(n)); return u.toString(); } catch { return url; }
}
function capturarInvitacion() {
  let p;
  try { p = new URLSearchParams(location.search); } catch { return; }
  const r = String(p.get("r") || "").trim();
  if (!r) return;
  p.delete("r");
  const q = p.toString();
  try { history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash); } catch { /* sin history */ }
  if (!/^rm-?\d{1,7}$/i.test(r)) return;
  const code = refCodigo(parseInt(r.replace(/\D/g, ""), 10));
  try { localStorage.setItem(REF_KEY, code); } catch { /* sin storage */ }
  document.cookie = `rmd_ref=${code}; Max-Age=${30 * 86400}; Path=/; SameSite=Lax; Secure`;
  let vid = "";
  try {
    vid = localStorage.getItem(VID_KEY) || "";
    if (!vid) { vid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); localStorage.setItem(VID_KEY, vid); }
  } catch { /* sin storage */ }
  const marca = `rmd_vis_${code}_${new Date().toISOString().slice(0, 10)}`;
  let ya = false;
  try { ya = !!localStorage.getItem(marca); localStorage.setItem(marca, "1"); } catch { /* sin storage */ }
  if (!ya) fetch("/api/ranking", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "visita", r: code, vid, ruta: location.pathname }) }).catch(() => {});
}
function mesLargo(mes) {
  const [y, m] = String(mes || "").split("-").map(Number);
  return m ? `${MESES_ES[m - 1]} ${y}` : "";
}
function rankFin() {
  // Fin del mes en hora de Costa Rica (UTC−6).
  const ahora = new Date(Date.now() - 6 * 3600 * 1000);
  return new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth() + 1, 1, 6, 0, 0));
}
function rankCuentaRegresiva(el) {
  const fin = rankFin().getTime();
  const tick = () => {
    if (!document.body.contains(el)) return clearInterval(t);
    const s = Math.max(0, Math.floor((fin - Date.now()) / 1000));
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    el.textContent = `${String(d).padStart(2, "0")}d ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m ${String(x).padStart(2, "0")}s`;
  };
  const t = setInterval(tick, 1000);
  tick();
}
function rankContarHasta(el, n) {
  const fin = Number(n) || 0;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || fin < 2) { el.textContent = String(fin).padStart(5, "0"); return; }
  const t0 = performance.now(), dur = 1200;
  const paso = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    el.textContent = String(Math.round(fin * (1 - Math.pow(1 - k, 3)))).padStart(5, "0");
    if (k < 1) requestAnimationFrame(paso);
  };
  requestAnimationFrame(paso);
}
function rankEnlaceHTML(codigo, compacto = false) {
  const link = `${location.origin}/?r=${codigo}`;
  const msg = `Te invito a Rey Midas Digitales: juegos digitales para PS5, PS4, Xbox y Switch en Costa Rica, con entrega inmediata. Registrate con mi código ${codigo} 👉 ${link}`;
  return `
    <div class="rk-link${compacto ? " is-compact" : ""}">
      <div class="rk-code"><span>Tu código</span><b>${escapeHtml(codigo)}</b></div>
      <div class="rk-url"><code>${escapeHtml(link)}</code></div>
      <div class="rk-share">
        <a class="rk-btn rk-wa" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a>
        <a class="rk-btn rk-fb" href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}" target="_blank" rel="noopener">Facebook</a>
        <button type="button" class="rk-btn rk-copy" data-copy-value="${escapeAttr(link)}">Copiar enlace</button>
      </div>
      <p class="rk-tip">Tip: al compartir cualquier juego con el botón <b>Compartir</b> estando con tu sesión iniciada, el enlace ya lleva tu código.</p>
    </div>`;
}
function rankCopiarEnlaces(root) {
  root.querySelectorAll(".rk-copy[data-copy-value]").forEach(b => b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(b.dataset.copyValue); showToast("Enlace copiado 🏆"); } catch { showToast("No se pudo copiar"); }
  }));
}
function rankMonedas() {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return "";
  return `<div class="rk-coins" aria-hidden="true">${Array.from({ length: 12 }, (_, i) =>
    `<img src="/assets/coin.png" alt="" style="left:${(i * 8.3 + (i % 3) * 2) % 98}%;animation-delay:${(i * 0.73) % 6}s;animation-duration:${5 + (i % 4)}s">`).join("")}</div>`;
}

// Requisitos de cada premio desde diciembre 2026 (iguales a reglasDe en
// api/_ranking.js; la página usa los que manda el servidor).
const RK_LUGARES = [
  { minimo: 100, registros: 0, compras: 3 },
  { minimo: 90, registros: 3, compras: 2 },
  { minimo: 50, registros: 3, compras: 1 },
];
function rkReqTexto(req) {
  if (!req) return "";
  return [`${req.minimo} pts`, req.registros ? `${req.registros} registros` : "", req.compras ? `${req.compras} ${req.compras === 1 ? "venta" : "ventas"}` : ""].filter(Boolean).join(" + ");
}

async function renderRanking() {
  setPageMeta("🏆 Ranking de embajadores | Rey Midas Digitales",
    "Invitá a tus amigos a Rey Midas Digitales, sumá puntos y ganá juegos cada mes. Ranking mensual de embajadores.");
  app.innerHTML = `
    <section class="rk-page">
      ${rankMonedas()}
      <div class="container rk-wrap">
        <header class="rk-hero">
          <p class="rk-insert">INSERT COIN</p>
          <h1 class="rk-title">SALÓN DE LA FAMA</h1>
          <p class="rk-sub">Ranking de embajadores · <span id="rkMes">${escapeHtml(mesLargo(new Date(Date.now() - 6 * 3600 * 1000).toISOString().slice(0, 7)))}</span></p>
          <p class="rk-timer">El mes cierra en <b id="rkTimer">--</b></p>
        </header>
        <div id="rkPodio" class="rk-podio"><p class="rk-loading">CARGANDO…</p></div>
        <div class="rk-board"><div class="rk-screen" id="rkTabla"></div></div>
        <div id="rkYo"></div>
        <div class="rk-how">
          <h2>¿Cómo sumo puntos?</h2>
          <div class="rk-how-grid">
            <div class="rk-how-card"><b>+1</b><span>Una persona nueva abre tu enlace</span><small>máximo 30 por día</small></div>
            <div class="rk-how-card"><b>+10</b><span>Se registra con tu código o tu enlace</span><small>una vez por persona</small></div>
            <div class="rk-how-card is-gold"><b>+50</b><span>Tu invitado compra</span><small>por cada compra</small></div>
          </div>
          <h2>Premios del mes</h2>
          <ol class="rk-prizes" id="rkPremios">
            <li><span>🥇</span><p>Un bundle a elegir de la lista de <a href="/bundles/PS">Bundles</a><small class="rk-req" data-rk-req="0">${rkReqTexto(RK_LUGARES[0])}</small></p></li>
            <li><span>🥈</span><p>Un juego a elegir de <a href="/entrega-inmediata">Entrega inmediata</a><small class="rk-req" data-rk-req="1">${rkReqTexto(RK_LUGARES[1])}</small></p></li>
            <li><span>🥉</span><p>1 mes de TV por streaming<small class="rk-req" data-rk-req="2">${rkReqTexto(RK_LUGARES[2])}</small></p></li>
          </ol>
          <p class="rk-rules">Niveles del mes: Bronce (10 pts), Plata (50), Oro (150) y Rey Midas (300). Cada premio pide sus requisitos en el mes (puntos, invitados registrados y ventas a tus invitados) y es para el de más puntos que los cumpla.
            El ranking arranca de cero el día 1 de cada mes. No cuentan las visitas propias, repetidas ni de robots; los puntos sospechosos se anulan.
            Los ganadores se anuncian los primeros días del mes y el premio se entrega por WhatsApp.</p>
        </div>
        <div id="rkGanadores"></div>
      </div>
    </section>`;
  rankCuentaRegresiva(document.getElementById("rkTimer"));
  let data;
  try {
    data = await apiPost("/api/ranking", { action: "tabla" });
  } catch (err) {
    document.getElementById("rkPodio").innerHTML = `<p class="rk-loading">${/no está activo/.test(err.message) ? "EL RANKING ARRANCA MUY PRONTO" : "NO SE PUDO CARGAR EL RANKING"}</p>`;
    return;
  }
  document.getElementById("rkMes").textContent = mesLargo(data.mes);
  const lugares = data.reglas?.lugares || RK_LUGARES;
  document.querySelectorAll("[data-rk-req]").forEach(el => { el.textContent = rkReqTexto(lugares[+el.dataset.rkReq]); });
  const top = data.top || [];
  // Al podio (y al premio) solo sube quien llega al mínimo del mes: con menos
  // puntos se ve en la tabla, pero no parece que va ganando.
  // Cada lugar tiene sus requisitos (reglas.lugares); el servidor ya dice
  // quién va ganando cada premio (podio, con su lugar).
  const podio = [0, 1, 2].map(i => (data.podio || []).find(g => g.lugar === i + 1));
  const lugar = (f, i) => f ? `
    <div class="rk-step rk-step-${i + 1}">
      <div class="rk-crown">${["👑", "🥈", "🥉"][i]}</div>
      <div class="rk-name">${escapeHtml(f.alias)}</div>
      <div class="rk-pts"><span data-count="${f.puntos}">00000</span> PTS</div>
      <div class="rk-block"><b>${i + 1}</b></div>
    </div>` : `
    <div class="rk-step rk-step-${i + 1} is-empty">
      <div class="rk-crown">❔</div><div class="rk-name">¿Vos?</div><div class="rk-pts">${escapeHtml(rkReqTexto(lugares[i]).toUpperCase())}</div>
      <div class="rk-block"><b>${i + 1}</b></div>
    </div>`;
  const lider = top[0]?.puntos || 0;
  const nota = podio.some(g => !g) ? `<p class="rk-podio-nota">Cada lugar del podio pide sus requisitos en el mes (mirá "Premios del mes").${
    !podio.some(Boolean) && lider ? ` El que va primero tiene ${lider} ${lider === 1 ? "punto" : "puntos"}: ¡todavía nadie califica!` : ""}</p>` : "";
  document.getElementById("rkPodio").innerHTML = lugar(podio[1], 1) + lugar(podio[0], 0) + lugar(podio[2], 2) + nota;
  document.getElementById("rkTabla").innerHTML = top.length ? `
    <div class="rk-row rk-head"><span>RANK</span><span>JUGADOR</span><span>NIVEL</span><span>PTS</span></div>
    ${top.map((f, i) => `
      <div class="rk-row" style="animation-delay:${i * 90}ms">
        <span class="rk-rank">${String(i + 1).padStart(2, "0")}</span>
        <span class="rk-player">${escapeHtml(f.alias)}</span>
        <span class="rk-lvl rk-lvl-${escapeAttr(String(f.nivel).toLowerCase().replace(/\s+/g, "-"))}">${escapeHtml(f.nivel)}</span>
        <span class="rk-score" data-count="${f.puntos}">00000</span>
      </div>`).join("")}` : `<p class="rk-empty">TODAVÍA NADIE SUMA PUNTOS ESTE MES.<br>¡SÉ EL PRIMERO!</p>`;
  document.querySelectorAll("[data-count]").forEach(el => rankContarHasta(el, el.dataset.count));
  const gan = data.ganadores_mes_anterior || [];
  if (gan.length) document.getElementById("rkGanadores").innerHTML = `
    <div class="rk-winners"><h2>Ganadores de ${escapeHtml(mesLargo(data.mes_anterior))}</h2>
      <ol>${gan.map((g, i) => `<li><span>${["🥇", "🥈", "🥉"][(g.lugar || i + 1) - 1]}</span> ${escapeHtml(g.alias)} · ${g.puntos} pts</li>`).join("")}</ol></div>`;
  // Tu puntaje / tu enlace
  const yo = document.getElementById("rkYo");
  if (!currentUser) {
    yo.innerHTML = `<div class="rk-me"><p>Iniciá sesión o creá tu cuenta para obtener tu código de embajador y empezar a sumar.</p>
      <div class="rk-share"><a class="rk-btn rk-wa" href="/crear-cuenta" data-route="crear-cuenta">Crear cuenta</a><a class="rk-btn" href="/login" data-route="login">Iniciar sesión</a></div></div>`;
    return;
  }
  try {
    const m = await apiPost("/api/ranking", { action: "mio" });
    yo.innerHTML = rankMiTarjetaHTML(m);
    rankCopiarEnlaces(yo);
  } catch { /* sin sesión válida */ }
}

function rankMiTarjetaHTML(m) {
  const pct = m.siguiente ? Math.round(100 * m.puntos / (m.puntos + m.siguiente.faltan)) : 100;
  return `
    <div class="rk-me">
      <div class="rk-me-top">
        <div><span class="rk-me-label">Tus puntos de ${escapeHtml(mesLargo(m.mes))}</span><b class="rk-me-pts">${m.puntos}</b></div>
        <div><span class="rk-me-label">Posición</span><b class="rk-me-pos">${m.posicion ? `#${m.posicion}` : "—"}</b></div>
        <div><span class="rk-me-label">Nivel</span><b class="rk-me-lvl">${escapeHtml(m.nivel)}</b></div>
      </div>
      <div class="rk-bar"><i style="width:${pct}%"></i></div>
      <p class="rk-me-next">${m.siguiente ? `Te faltan <b>${m.siguiente.faltan}</b> puntos para <b>${escapeHtml(m.siguiente.nombre)}</b>.` : "¡Llegaste al nivel máximo!"}
        · ${m.desglose.visitas} visitas · ${m.desglose.registros} registros · ${m.desglose.compras} compras</p>
      ${m.reglas?.lugares ? `<div class="rk-me-req">${m.reglas.lugares.map((req, i) => {
        const ok = m.puntos >= req.minimo && m.desglose.registros >= req.registros && m.desglose.compras >= req.compras;
        return `<p>${["🥇", "🥈", "🥉"][i]} ${ok ? "✅" : ""} <b>${Math.min(m.puntos, req.minimo)}/${req.minimo}</b> pts${
          req.registros ? ` · <b>${Math.min(m.desglose.registros, req.registros)}/${req.registros}</b> registros` : ""}${
          req.compras ? ` · <b>${Math.min(m.desglose.compras, req.compras)}/${req.compras}</b> ${req.compras === 1 ? "venta" : "ventas"}` : ""}</p>`;
      }).join("")}</div>` : ""}
      ${rankEnlaceHTML(m.codigo, true)}
    </div>`;
}

// Tarjeta "Embajador" en Mi cuenta.
async function renderMiEmbajador() {
  const box = document.getElementById("acctEmbajador");
  if (!box) return;
  try {
    const m = await apiPost("/api/ranking", { action: "mio" });
    box.innerHTML = acctFoldHTML("🏆 Embajador", `${m.puntos} pts · ${escapeHtml(m.nivel)}`,
      `<div class="rk-acct"><p class="rk-acct-link"><a href="/ranking" data-route="ranking">Ver ranking</a></p>${rankMiTarjetaHTML(m)}</div>`);
    rankCopiarEnlaces(box);
  } catch { box.innerHTML = ""; }
}

// Panel → 🏆 Ranking: detalle del mes para revisar antes de premiar.
async function loadAdminRanking() {
  const box = document.getElementById("adminRanking");
  const sel = document.getElementById("adminRankingMes");
  if (!box || !sel) return;
  if (!sel.options.length) {
    const base = new Date(Date.now() - 6 * 3600 * 1000);
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - i, 1));
      const v = d.toISOString().slice(0, 7);
      sel.add(new Option(mesLargo(v), v));
    }
    sel.addEventListener("change", loadAdminRanking);
  }
  box.innerHTML = "Cargando…";
  try {
    const d = await apiPost("/api/ranking", { action: "admin", mes: sel.value });
    if (!d.filas.length) { box.innerHTML = `<p>Nadie sumó puntos en ${escapeHtml(mesLargo(d.mes))}.</p>`; return; }
    box.innerHTML = `
      <p class="field-hint">Requisitos del mes: ${(d.lugares || []).map((req, i) => `${["🥇", "🥈", "🥉"][i]} ${escapeHtml(rkReqTexto(req))}`).join(" · ")}. Si un embajador tiene muchas visitas de pocas personas distintas, o compras raras, podés anular esos puntos.</p>
      <div class="rk-admin-wrap"><table class="cod-table rk-admin">
        <thead><tr><th>#</th><th>Cliente</th><th>Puntos</th><th>Visitas (personas)</th><th>Registros</th><th>Compras</th><th></th></tr></thead>
        <tbody>${d.filas.map(f => `
          <tr${f.lugar ? ` class="rk-admin-top"` : ""}>
            <td>${f.lugar ? ["🥇", "🥈", "🥉"][f.lugar - 1] : f.posicion}</td>
            <td>${escapeHtml(f.nombre || f.email)}<br><small>${escapeHtml(f.codigo)} · ${escapeHtml(f.email)}</small>${f.lugar ? `<br><small>Premio: ${escapeHtml(d.premios[f.lugar - 1])}</small>` : ""}</td>
            <td><b>${f.puntos}</b><br><small>${escapeHtml(f.nivel)}</small></td>
            <td>${f.visitas} (${f.visitantes_distintos})</td><td>${f.registros}</td><td>${f.compras}</td>
            <td><button type="button" class="pc-btn" data-rk-revisar="${escapeAttr(f.ref_user_id)}">🔍 Revisar</button>
                <button type="button" class="pc-btn" data-rk-anular="${escapeAttr(f.ref_user_id)}" data-rk-tipo="visita">Anular visitas</button>
                <button type="button" class="pc-btn" data-rk-anular="${escapeAttr(f.ref_user_id)}" data-rk-tipo="">Anular todo</button></td>
          </tr>`).join("")}</tbody></table></div>`;
    box.querySelectorAll("[data-rk-revisar]").forEach(b => b.addEventListener("click", () => abrirRevisionRanking(b.dataset.rkRevisar, sel.value)));
    box.querySelectorAll("[data-rk-anular]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm(b.dataset.rkTipo ? "¿Anular los puntos por visitas de este cliente en este mes?" : "¿Anular TODOS los puntos de este cliente en este mes?")) return;
      try { await apiPost("/api/ranking", { action: "anular", ref_user_id: b.dataset.rkAnular, mes: sel.value, tipo: b.dataset.rkTipo || undefined }); showToast("Puntos anulados"); loadAdminRanking(); }
      catch (err) { showToast(err.message); }
    }));
  } catch (err) {
    box.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// 🔍 Revisar: invitados, visitas por día, conexiones y alertas de un
// embajador en el mes (acción "detalle" de /api/ranking). Las conexiones son
// letras (A, B…): la misma letra = misma IP, sin mostrar la IP.
async function abrirRevisionRanking(refId, mes) {
  let modal = document.getElementById("rkRevisionModal");
  if (!modal) {
    modal = document.createElement("dialog");
    modal.id = "rkRevisionModal";
    modal.className = "edit-modal admin-form rk-revision";
    document.body.appendChild(modal);
    modal.addEventListener("click", e => { if (e.target === modal || e.target.closest("[data-rk-cerrar]")) modal.close(); });
  }
  modal.innerHTML = `<p>Cargando…</p>`;
  modal.showModal();
  let d;
  try { d = await apiPost("/api/ranking", { action: "detalle", ref_user_id: refId, mes }); }
  catch (err) { modal.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p><button type="button" data-rk-cerrar>Cerrar</button>`; return; }
  const fecha = iso => iso ? new Date(iso).toLocaleString("es-CR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Costa_Rica" }) : "—";
  const icono = { alta: "🚩", media: "⚠️", baja: "ℹ️", ok: "✅" };
  const r = d.resumen, e = d.embajador;
  const tabla = (cab, filas) => filas.length
    ? `<div class="rk-admin-wrap"><table class="cod-table rk-admin"><thead><tr>${cab.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${filas.join("")}</tbody></table></div>`
    : `<p class="field-hint">Nada en este mes.</p>`;
  modal.innerHTML = `
    <h3>🔍 ${escapeHtml(e.nombre || e.email)} · ${escapeHtml(e.codigo)}</h3>
    <p class="field-hint">${escapeHtml(e.email)}${e.telefono ? ` · ${escapeHtml(e.telefono)}` : ""} · cliente desde ${fecha(e.desde)} · ${escapeHtml(mesLargo(d.mes))}</p>
    <p><b>${r.puntos} puntos</b>: ${r.puntos_por.visitas} por visitas, ${r.puntos_por.registros} por registros y ${r.puntos_por.compras} por compras${r.anulados ? ` · ${r.anulados} anulados` : ""}.
      ${r.visitas} visitas desde ${r.conexiones} ${r.conexiones === 1 ? "conexión" : "conexiones"} distintas.</p>
    ${r.requisitos ? `<p>${r.requisitos.mejor_lugar ? `✅ Cumple los requisitos del ${["🥇 1.º", "🥈 2.º", "🥉 3.º"][r.requisitos.mejor_lugar - 1]} lugar` : "❌ No cumple los requisitos de ningún premio"}:
      ${r.puntos} pts · ${r.requisitos.registros_validos} registros · ${r.requisitos.compras_validas} ventas a invitados.</p>` : ""}
    <h4>Alertas</h4>
    <ul class="rk-alertas">${d.alertas.map(a => `<li>${icono[a.nivel] || "•"} ${escapeHtml(a.texto)}</li>`).join("")}</ul>
    <h4>Invitados (${d.invitados.length})</h4>
    ${tabla(["Cliente", "Contacto", "Registro", "Conexión", "Puntos", "Compras"], d.invitados.map(i => `<tr>
      <td>${escapeHtml(i.nombre || "—")}<br><small>${escapeHtml(i.codigo)}</small></td>
      <td><small>${escapeHtml(i.email)}<br>${escapeHtml(i.telefono || "sin teléfono")}${i.consola ? ` · ${escapeHtml(i.consola)}` : ""}</small></td>
      <td><small>${fecha(i.registrado)}</small></td>
      <td>${escapeHtml(i.conexion || "—")}</td>
      <td>${i.puntos}${i.sin_puntos ? `<br><small>${escapeHtml(i.sin_puntos)}</small>` : ""}</td>
      <td>${i.compras ? `${i.compras} · ${formatCRC(i.monto)}` : "0"}</td></tr>`))}
    <h4>Visitas por día</h4>
    ${tabla(["Día", "Visitas", "Conexiones"], d.por_dia.map(x => `<tr><td>${escapeHtml(x.dia)}</td><td>${x.visitas}${x.anuladas ? ` <small>(${x.anuladas} anuladas)</small>` : ""}</td><td>${x.conexiones}</td></tr>`))}
    <h4>Conexiones</h4>
    <p class="field-hint">Cada letra es una conexión a internet distinta (sin mostrar la IP). Varias visitas o registros con la misma letra vienen de la misma casa o del mismo celular.</p>
    ${tabla(["Conexión", "Visitas", "Dispositivos", "Días", "Registros"], d.conexiones.map(x => `<tr><td><b>${escapeHtml(x.conexion)}</b></td><td>${x.visitas}</td><td>${x.dispositivos}</td><td>${x.dias}</td><td>${x.registros}</td></tr>`))}
    <h4>Páginas que abrieron</h4>
    ${tabla(["Página", "Visitas"], d.rutas.map(x => `<tr><td>${escapeHtml(x.ruta)}</td><td>${x.n}</td></tr>`))}
    <div class="edit-modal-actions"><button type="button" data-rk-cerrar>Cerrar</button></div>`;
}

// ============================================================
// Boot
// ============================================================
// Estas claves de localStorage tienen que declararse antes de los
// llamados a mountNewsletter() y startLiveActivity() porque están
// en TDZ — si las dejamos abajo, mountNewsletter() lee POPUP_SEEN_KEY,
// tira ReferenceError y aborta el script.
const POPUP_SEEN_KEY = "rmd_popup_seen";
const LIVE_ACTIVITY_DISMISSED_KEY = "rmd_live_dismissed";

capturarInvitacion();
render();
// Entrega inmediata y combos: el inventario se pide ya, en paralelo con el
// catálogo, en vez de esperar a que termine load().
if (/^\/(entrega-inmediata|combo)/.test(location.pathname)) ensureComboInventory();
load();
initAuth();
// Iniciamos el feed de actividad después de un breve delay para que cargue el catálogo.
setTimeout(() => startLiveActivity(), 4000);

// Newsletter footer + popup
mountNewsletter();

// ============================================================
// Newsletter — footer form + popup del Cofre de Oro
// ============================================================

function mountNewsletter() {
  // Footer form
  const footerForm = document.getElementById("footerNewsletter");
  if (footerForm) {
    footerForm.addEventListener("submit", (e) => handleNewsletterSubmit(e, footerForm, "footer"));
  }

  // Popup
  const popup = document.getElementById("discountPopup");
  if (!popup) return;

  // Cerrar al click en backdrop o ×
  popup.querySelectorAll("[data-close-popup]").forEach(el =>
    el.addEventListener("click", closeDiscountPopup)
  );
  // ESC para cerrar
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !popup.hidden) closeDiscountPopup();
  });

  const popupForm = document.getElementById("popupForm");
  popupForm.addEventListener("submit", (e) => handleNewsletterSubmit(e, popupForm, "popup"));

  // Migración: la clave vieja del código de descuento ya no se usa.
  localStorage.removeItem("rmd_discount_code");

  // Ya no sale sola a los 25 s (tapaba "Agregar al carrito" en las fichas):
  // aparece al intentar salir de la página (computadora) o unos segundos
  // después de agregar algo al carrito. Una sola vez.
  const t0 = Date.now();
  document.addEventListener("mouseout", (e) => {
    if (e.relatedTarget || e.clientY > 0 || Date.now() - t0 < 8000) return;
    cofrePopupLuego("salida");
  });
}

let cofrePopupPendiente = false;
function cofrePopupLuego(motivo) {
  try { if (localStorage.getItem(POPUP_SEEN_KEY)) return; } catch { return; }
  if (cofrePopupPendiente) return;
  cofrePopupPendiente = true;
  setTimeout(() => {
    cofrePopupPendiente = false;
    // No molestar en checkout/admin/login
    if (["cart", "admin", "login", "mi-cuenta", "crear-cuenta", "completar-datos"].includes(parseRoute().name)) return;
    try { if (localStorage.getItem(POPUP_SEEN_KEY)) return; } catch { return; }
    const p = document.getElementById("discountPopup");
    if (p && p.hidden) openDiscountPopup();
  }, motivo === "carrito" ? 3500 : 0);
}

function openDiscountPopup() {
  const popup = document.getElementById("discountPopup");
  if (!popup) return;
  popup.hidden = false;
  document.body.style.overflow = "hidden";
  requestAnimationFrame(() => popup.classList.add("show"));
}

function closeDiscountPopup() {
  const popup = document.getElementById("discountPopup");
  if (!popup) return;
  popup.classList.remove("show");
  document.body.style.overflow = "";
  localStorage.setItem(POPUP_SEEN_KEY, String(Date.now()));
  setTimeout(() => { popup.hidden = true; }, 300);
}

async function handleNewsletterSubmit(e, form, source) {
  e.preventDefault();
  const email = form.querySelector('input[name="email"]').value.trim();
  if (!email) return;
  const btn = form.querySelector('button[type="submit"]');
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Enviando...";
  try {
    const res = await fetch("/api/newsletter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "subscribe", email, source }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Error al suscribir");

    if (source === "popup") {
      // Mostrar pantalla de éxito en el popup
      document.getElementById("popupForm").hidden = true;
      document.getElementById("popupSuccess").hidden = false;
      localStorage.setItem(POPUP_SEEN_KEY, String(Date.now()));
    } else {
      showToast("¡Listo! Ya estás suscrito a las ofertas.", "success");
      btn.textContent = "✓ Suscrito";
      form.querySelector('input[name="email"]').value = "";
      setTimeout(() => { btn.textContent = originalText; btn.disabled = false; }, 3000);
      return;
    }
  } catch (err) {
    btn.disabled = false;
    btn.textContent = originalText;
    showToast(err.message || "Error al suscribir. Intentá de nuevo.", "error");
  }
}

// ============================================================
// Feed de actividad en tiempo real (prueba social)
// ============================================================
function startLiveActivity() {
  const el = document.getElementById("liveActivity");
  if (!el) return;
  // Respetar la decisión del usuario de cerrarlo (24h)
  const dismissed = parseInt(localStorage.getItem(LIVE_ACTIVITY_DISMISSED_KEY) || "0", 10);
  if (dismissed && Date.now() - dismissed < 24 * 60 * 60 * 1000) return;

  const totalGames = (allGames || []).length;
  const platforms = CONFIG.activePlatforms.length;
  const onSaleCount = (allGames || []).filter(g => g.onSale).length;

  const facts = [
    {
      type: "viewing",
      text: `<strong>${totalGames}+ juegos</strong><br>disponibles en el catálogo`,
      time: "actualizado hoy",
    },
    {
      type: "delivered",
      text: `<strong>${platforms} plataformas</strong><br>PS5, PS4, Xbox y Switch`,
      time: "disponibles",
    },
    {
      type: "delivered",
      text: `<strong>${onSaleCount} juegos en oferta</strong><br>con descuentos reales`,
      time: "hoy",
    },
    {
      type: "viewing",
      text: `<strong>Entrega en &lt;10 min</strong><br>si está en stock, tras el pago`,
      time: "L a S, 8am–8pm",
    },
  ];
  let factIdx = 0;

  function buildActivity() {
    const f = facts[factIdx % facts.length];
    factIdx++;
    return f;
  }

  function showNext() {
    const a = buildActivity();
    const icons = {
      purchase: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>`,
      viewing: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
      delivered: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    };
    el.innerHTML = `
      <button class="live-close" aria-label="Cerrar">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <div class="live-icon ${a.type}">${icons[a.type]}</div>
      <div class="live-text">
        <div class="live-msg">${a.text}</div>
        <small class="live-time">${escapeHtml(a.time)}</small>
      </div>
    `;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("show"));
    setTimeout(() => el.classList.remove("show"), 5500);
  }

  // No mostrar en estas rutas
  function shouldShow() {
    const r = parseRoute();
    if (["cart", "admin", "login", "mi-cuenta", "auth-callback"].includes(r.name)) return false;
    // Con la barrita del carrito abajo no hay lugar: se montaban uno encima del otro.
    const mini = document.getElementById("miniCart");
    return !(mini && !mini.hidden);
  }

  let timer;
  function start() {
    if (timer) return;
    if (shouldShow()) showNext();
    timer = setInterval(() => {
      if (shouldShow()) showNext();
    }, 12000);
  }
  function stop() {
    clearInterval(timer);
    timer = null;
    el.classList.remove("show");
  }

  start();
  el.addEventListener("click", (e) => {
    if (e.target.closest(".live-close")) {
      localStorage.setItem(LIVE_ACTIVITY_DISMISSED_KEY, String(Date.now()));
      stop();
      el.hidden = true;
    }
  });
  // Pausar cuando la pestaña está oculta
  document.addEventListener("visibilitychange", () => {
    document.hidden ? stop() : start();
  });
}
