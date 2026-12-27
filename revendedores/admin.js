// Administración de revendedores. Entra con la sesión de admin de la tienda.
(() => {
  const { esc, usd, fecha, opcionesPais, opcionesPlataforma, api, contador, estadoGarantia, alEnviar } = window.RV;
  const app = document.getElementById("app");
  let datos = null, vista = "ventas", filtro = "vigentes", busca = "";
  const METODOS = ["SINPE Móvil", "Transferencia", "PayPal", "Binance / USDT", "Zelle", "Western Union", "Otro"];
  const rev = id => datos.revendedores.find(r => r.id === id) || {};
  const plano = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const waDe = (r, t) => `https://wa.me/${String(r.whatsapp || "").replace(/\D/g, "")}?text=${encodeURIComponent(t)}`;

  async function cargar() {
    try { datos = await api("admin"); pintar(); }
    catch (err) {
      app.innerHTML = err.datos?.falta_migracion
        ? `<section class="caja"><h1>Falta un paso</h1><p>Corré <code>migrations/add_revendedores.sql</code> en Supabase (SQL Editor → New query → Run) y recargá esta página.</p></section>`
        : err.status === 401 || err.status === 403
          ? `<section class="caja"><h1>Administración de revendedores</h1><p>Entrá primero con tu cuenta de administrador y después volvé a esta página.</p><p><a class="btn" href="/login">Iniciar sesión</a></p></section>`
          : `<section class="caja"><p class="error">${esc(err.message)}</p><button type="button" class="btn" id="otra">Reintentar</button></section>`;
      app.querySelector("#otra")?.addEventListener("click", cargar);
    }
  }

  function pintar() {
    const vivas = datos.ventas.filter(v => !v.anulada_at);
    const cuenta = e => vivas.filter(v => estadoGarantia(v) === e).length;
    const mes = vivas.filter(v => v.inicio.slice(0, 7) === datos.hoy.slice(0, 7));
    const pend = datos.revendedores.filter(r => r.estado === "pendiente").length;
    app.innerHTML = `
      <header class="barra"><h1>Revendedores</h1><button type="button" class="btn" id="nueva">+ Nueva venta</button></header>
      <div class="resumen">
        <div><b>${cuenta("activa") + cuenta("pronto")}</b><span>garantías vigentes</span></div>
        <div class="${cuenta("pronto") ? "alerta" : ""}"><b>${cuenta("pronto")}</b><span>vencen en 5 días o menos</span></div>
        <div class="${pend ? "alerta" : ""}"><b>${pend}</b><span>solicitudes por revisar</span></div>
        <div><b>${usd(mes.reduce((s, v) => s + v.total, 0))}</b><span>vendido este mes (${mes.length})</span></div>
      </div>
      <nav class="pestanas"><button type="button" data-vista="ventas">Ventas</button><button type="button" data-vista="revendedores">Revendedores${pend ? ` (${pend})` : ""}</button></nav>
      <div class="filtros"><input type="search" id="busca" aria-label="Buscar" value="${esc(busca)}">
        <select id="filtro" aria-label="Filtrar por garantía"><option value="vigentes">Garantía vigente</option><option value="pronto">Por vencer</option><option value="vencida">Garantía vencida</option><option value="nopago">Pago pendiente</option><option value="todas">Todas</option><option value="anuladas">Anuladas</option></select></div>
      <div id="lista"></div>`;
    app.querySelectorAll("[data-vista]").forEach(b => {
      b.setAttribute("aria-pressed", String(b.dataset.vista === vista));
      b.addEventListener("click", () => { vista = b.dataset.vista; busca = ""; pintar(); });
    });
    const q = app.querySelector("#busca"), f = app.querySelector("#filtro");
    q.placeholder = vista === "ventas" ? "Buscar por juego, correo, país o revendedor" : "Buscar por nombre, correo o país";
    q.addEventListener("input", () => { busca = q.value; lista(); });
    f.value = filtro; f.hidden = vista !== "ventas";
    f.addEventListener("change", () => { filtro = f.value; lista(); });
    app.querySelector("#nueva").addEventListener("click", () => abrirVenta());
    lista();
  }

  function lista() {
    const box = app.querySelector("#lista");
    const ok = (...campos) => plano(campos.join(" ")).includes(plano(busca).trim());
    if (vista === "ventas") {
      const pasa = v => filtro === "anuladas" ? v.anulada_at : !v.anulada_at && (filtro === "todas" || (filtro === "nopago" ? !v.pagado : filtro === "vigentes" ? estadoGarantia(v) !== "vencida" : estadoGarantia(v) === filtro));
      const vs = datos.ventas.filter(v => pasa(v) && ok(v.juego, v.correo, v.pais, v.plataforma, v.metodo_pago, rev(v.revendedor_id).nombre));
      if (["vigentes", "pronto"].includes(filtro)) vs.sort((a, b) => a.dias_restantes - b.dias_restantes); // lo que vence antes, primero
      box.innerHTML = vs.length ? `<div class="tarjetas">${vs.map(v => `
        <article class="tarjeta">
          <h3>${esc(v.juego)}</h3>
          <p class="tenue">${esc(v.plataforma)} · ${esc(v.pais)} · ${esc(rev(v.revendedor_id).nombre)}</p>
          <p class="correo">${esc(v.correo)}</p>
          ${contador(v)}
          <p><b>${usd(v.total)}</b> <span class="tenue">(${usd(v.precio_ps)} − ${esc(v.descuento)}%)${v.metodo_pago ? ` · ${esc(v.metodo_pago)}` : ""}</span>${v.pagado ? "" : ` <span class="sello">Pago pendiente</span>`}</p>
          ${v.nota ? `<p class="tenue">Nota: ${esc(v.nota)}</p>` : ""}
          <div class="acciones">${v.anulada_at ? "" : `<button type="button" class="enlace" data-editar="${v.id}">Editar</button>`}<button type="button" class="enlace" data-anular="${v.id}">${v.anulada_at ? "Recuperar" : "Anular"}</button></div>
        </article>`).join("")}</div>` : `<p class="tenue">${datos.ventas.length ? "No hay ventas con ese filtro." : "Todavía no hay ventas. Aprobá a un revendedor y cargá la primera con “+ Nueva venta”."}</p>`;
    } else {
      const orden = { pendiente: 0, aprobado: 1, suspendido: 2, rechazado: 3 };
      const rs = datos.revendedores.filter(r => ok(r.nombre, r.email, r.pais, r.negocio, r.whatsapp)).sort((a, b) => orden[a.estado] - orden[b.estado]);
      box.innerHTML = rs.length ? `<div class="tarjetas">${rs.map(r => {
        const vs = datos.ventas.filter(v => v.revendedor_id === r.id && !v.anulada_at);
        return `<article class="tarjeta">
          <h3>${esc(r.nombre)} <span class="sello ${r.estado}">${r.estado}</span></h3>
          <p class="tenue">${esc(r.pais)} · ${esc(r.plataforma || "")}${r.negocio ? ` · ${esc(r.negocio)}` : ""} · desde ${fecha(new Date(Date.parse(r.created_at) - 6 * 3600000).toISOString())}</p>
          <p class="correo">${esc(r.email)}</p>
          <p><a href="${esc(waDe(r, `Hola ${r.nombre.split(" ")[0]}, te escribo por tu cuenta de revendedor.`))}" target="_blank" rel="noopener">${esc(r.whatsapp)}</a></p>
          <p><b>${esc(r.descuento)}%</b> de descuento · ${vs.length} ${vs.length === 1 ? "venta" : "ventas"} · ${usd(vs.reduce((s, v) => s + v.total, 0))}</p>
          ${r.nota ? `<p class="tenue">Nota: ${esc(r.nota)}</p>` : ""}
          <div class="acciones">
            ${r.estado === "aprobado" ? `<button type="button" class="enlace" data-vender="${r.id}">Nueva venta</button><button type="button" class="enlace" data-estado="suspendido" data-id="${r.id}">Suspender</button>` : `<button type="button" class="btn" data-estado="aprobado" data-id="${r.id}">Aprobar</button>`}
            ${r.estado === "pendiente" ? `<button type="button" class="enlace" data-estado="rechazado" data-id="${r.id}">Rechazar</button>` : ""}
            <button type="button" class="enlace" data-ajustar="${r.id}">Descuento y nota</button>
            <button type="button" class="enlace" data-clave="${r.id}">Nueva contraseña</button>
          </div></article>`;
      }).join("")}</div>` : `<p class="tenue">${datos.revendedores.length ? "Nadie coincide con la búsqueda." : `Todavía no hay revendedores. Pasales este enlace para que se registren: <b>${esc(location.origin)}/revendedores/</b>`}</p>`;
    }
  }

  async function hacer(fn) { try { await fn(); await cargar(); } catch (err) { alert(err.message); } }
  app.addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.editar) abrirVenta(datos.ventas.find(v => v.id === d.editar));
    if (d.vender) abrirVenta(null, d.vender);
    if (d.anular) {
      const v = datos.ventas.find(x => x.id === d.anular);
      if (v.anulada_at || confirm(`¿Anular la venta de ${v.juego}? El revendedor deja de verla. Después la podés recuperar.`)) hacer(() => api("venta-anular", { id: v.id, deshacer: !!v.anulada_at }));
    }
    if (d.estado) {
      const r = rev(d.id);
      if (d.estado === "aprobado" || confirm(`¿${d.estado === "suspendido" ? "Suspender" : "Rechazar"} a ${r.nombre}?`)) hacer(() => api("estado", { id: r.id, estado: d.estado }));
    }
    if (d.ajustar) ajustar(rev(d.ajustar));
    if (d.clave) {
      const r = rev(d.clave);
      if (confirm(`¿Generar una contraseña nueva para ${r.nombre}? La actual deja de servir.`)) hacer(async () => {
        const { clave } = await api("clave", { id: r.id });
        prompt(`Contraseña nueva de ${r.nombre}. Copiala ahora: no se vuelve a mostrar.`, clave);
      });
    }
  });

  // Los formularios no se cierran tocando afuera.
  function dialogo(html, alGuardar) {
    const dlg = document.createElement("dialog");
    dlg.innerHTML = `<form>${html}<p class="error" role="alert"></p><div class="acciones"><button type="submit" class="btn">Guardar</button><button type="button" class="btn sec" data-cerrar>Cancelar</button></div></form>`;
    document.body.append(dlg);
    let sucio = false;
    dlg.addEventListener("input", () => { sucio = true; });
    dlg.addEventListener("cancel", e => { if (sucio && !confirm("¿Cerrar sin guardar? Se pierde lo que escribiste.")) e.preventDefault(); });
    dlg.addEventListener("close", () => dlg.remove());
    dlg.querySelector("[data-cerrar]").addEventListener("click", () => dlg.close());
    alEnviar(dlg.querySelector("form"), async d => { await alGuardar(d); dlg.close(); await cargar(); });
    dlg.showModal();
    return dlg.querySelector("form");
  }

  function ajustar(r) {
    dialogo(`<h2>${esc(r.nombre)}</h2>
      <label>Descuento sobre playstation.com (%) <input name="descuento" type="number" min="0" max="99" step="0.01" required value="${esc(r.descuento)}"></label>
      <p class="tenue">Vale para las ventas nuevas. Las ya cargadas no cambian.</p>
      <label>Nota interna (el revendedor no la ve) <textarea name="nota" maxlength="500" rows="3">${esc(r.nota || "")}</textarea></label>`, d => api("estado", { id: r.id, ...d }));
  }

  function abrirVenta(v, revId) {
    const ap = datos.revendedores.filter(r => r.estado === "aprobado" || r.id === v?.revendedor_id);
    if (!ap.length) { alert("Primero aprobá a un revendedor."); vista = "revendedores"; pintar(); return; }
    const sel = v?.revendedor_id || revId || (ap.length === 1 ? ap[0].id : "");
    const f = dialogo(`<h2>${v ? "Editar venta" : "Nueva venta"}</h2>
      <label>Revendedor <select name="revendedor_id" required><option value="">— Elegí —</option>${ap.map(r => `<option value="${r.id}"${r.id === sel ? " selected" : ""}>${esc(r.nombre)} (${esc(r.pais)})</option>`).join("")}</select></label>
      <label>Juego <input name="juego" required maxlength="160" value="${esc(v?.juego)}"></label>
      <label>Correo a activar <input name="correo" type="email" required maxlength="160" autocomplete="off" value="${esc(v?.correo)}"></label>
      <div class="fila">
        <label>País <select name="pais" required>${opcionesPais(v?.pais)}</select></label>
        <label>Plataforma <select name="plataforma" required>${opcionesPlataforma(v?.plataforma)}</select></label>
      </div>
      <div class="fila">
        <label>Precio en playstation.com (US$) <input name="precio_ps" type="number" min="0.01" step="0.01" inputmode="decimal" required value="${esc(v?.precio_ps)}"></label>
        <label>Descuento (%) <input name="descuento" type="number" min="0" max="99" step="0.01" required value="${esc(v?.descuento)}"></label>
      </div>
      <p>A cobrar: <b id="total">—</b></p>
      <div class="fila">
        <label>Método de pago <input name="metodo_pago" list="metodos" maxlength="60" value="${esc(v?.metodo_pago)}"><datalist id="metodos">${METODOS.map(m => `<option value="${esc(m)}">`).join("")}</datalist></label>
        <label class="check"><input name="pagado" type="checkbox"${v?.pagado === false ? "" : " checked"}> Ya pagó</label>
      </div>
      <div class="fila">
        <label>Inicio de la garantía <input name="inicio" type="date" required value="${esc(v?.inicio || datos.hoy)}"></label>
        <label>Días de garantía <input name="garantia_dias" type="number" min="1" max="365" required value="${esc(v?.garantia_dias || datos.garantia_dias)}"></label>
      </div>
      <label>Nota interna (el revendedor no la ve) <textarea name="nota" maxlength="500" rows="2">${esc(v?.nota)}</textarea></label>`,
    d => api("venta-guardar", { ...d, id: v?.id, pagado: d.pagado === "on", garantia_dias: Number(d.garantia_dias) }));
    const x = f.elements;
    const total = () => { const p = Number(x.precio_ps.value), q = Number(x.descuento.value); f.querySelector("#total").textContent = p > 0 && q >= 0 && q < 100 ? usd(Math.round(Math.round(p * 100) * (100 - q) / 100) / 100) : "—"; };
    // Al elegir revendedor se llenan su descuento y su país (el país se puede cambiar).
    const deRev = () => { const r = rev(x.revendedor_id.value); if (r.id) { x.descuento.value = r.descuento; if (!v) { x.pais.innerHTML = opcionesPais(r.pais); x.plataforma.value = r.plataforma || "PS5"; } } total(); };
    x.revendedor_id.addEventListener("change", deRev);
    f.addEventListener("input", total);
    if (v) total(); else deRev();
  }

  cargar();
})();
