// Página del revendedor: registro, ingreso, su descuento y sus ventas.
(() => {
  const { esc, usd, PAISES, opcionesPais, opcionesPlataforma, api, contador, estadoGarantia, alEnviar } = window.RV;
  const WHATSAPP = "50661468733";
  const app = document.getElementById("app");
  const wa = t => `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(t)}`;

  function acceso(modo) {
    const nuevo = modo === "registro";
    app.innerHTML = `
      <section class="caja">
        <h1>Panel de revendedores</h1>
        <p class="tenue">${nuevo ? "Registrate y revisamos tu solicitud. Cuando te aprobemos vas a ver aquí tu descuento y tus ventas." : "Entrá para ver tu descuento, tus ventas y la garantía de cada una."}</p>
        <form>
          ${nuevo ? `<label>Nombre completo <input name="nombre" required minlength="3" maxlength="100" autocomplete="name"></label>
          <label>Negocio o tienda (opcional) <input name="negocio" maxlength="100"></label>
          <div class="fila">
            <label>País <select name="pais" required>${opcionesPais("")}</select></label>
            <label>Plataforma que vendés <select name="plataforma" required><option value="">— Elegí —</option>${opcionesPlataforma("")}</select></label>
          </div>
          <label>WhatsApp con código de país <input name="whatsapp" type="tel" required placeholder="+506 8888 8888" autocomplete="tel"></label>` : ""}
          <label>Correo <input name="email" type="email" required maxlength="160" autocomplete="email"></label>
          <label>Contraseña${nuevo ? " (mínimo 8 caracteres)" : ""} <input name="password" type="password" required ${nuevo ? 'minlength="8"' : ""} autocomplete="${nuevo ? "new-password" : "current-password"}"></label>
          <button type="submit" class="btn">${nuevo ? "Enviar solicitud" : "Entrar"}</button>
          <p class="error" role="alert"></p>
        </form>
        <p class="tenue">${nuevo ? "¿Ya tenés cuenta?" : "¿Todavía no sos revendedor?"} <button type="button" class="enlace" id="otro">${nuevo ? "Entrar" : "Registrarme"}</button></p>
        ${nuevo ? "" : `<p class="tenue"><a href="${esc(wa("Hola, olvidé mi contraseña del panel de revendedores."))}" target="_blank" rel="noopener">Olvidé mi contraseña</a></p>`}
      </section>`;
    app.querySelector("#otro").addEventListener("click", () => acceso(nuevo ? "entrar" : "registro"));
    const form = app.querySelector("form");
    form.elements.pais?.addEventListener("change", () => {
      const w = form.elements.whatsapp, cod = PAISES.find(p => p[0] === form.elements.pais.value)?.[1];
      if (cod && (!w.value.trim() || /^\+\d{1,3}\s*$/.test(w.value))) w.value = `+${cod} `;
    });
    alEnviar(form, async d => pintar(await api(nuevo ? "registro" : "entrar", d)));
  }

  function pintar({ revendedor: r, ventas }) {
    const cabeza = `<header class="barra"><div><h1>Hola, ${esc(r.nombre.split(" ")[0])}</h1><p class="tenue">${esc(r.email)} · ${esc(r.pais)}</p></div><button type="button" class="btn sec" id="salir">Salir</button></header>`;
    const aviso = {
      pendiente: `<section class="caja"><h2>Tu solicitud está en revisión</h2><p>Cuando la aprobemos vas a ver aquí tu descuento y tus ventas.</p><p><a class="btn" href="${esc(wa(`Hola, soy ${r.nombre} (${r.email}). Me registré como revendedor y quiero que revisen mi solicitud.`))}" target="_blank" rel="noopener">Avisar por WhatsApp</a></p></section>`,
      rechazado: `<section class="caja"><h2>No aprobamos tu solicitud</h2><p>Si creés que es un error, <a href="${esc(wa(`Hola, soy ${r.nombre} (${r.email}). Quiero consultar por mi solicitud de revendedor.`))}" target="_blank" rel="noopener">escribinos por WhatsApp</a>.</p></section>`,
      suspendido: `<section class="caja"><h2>Tu cuenta está suspendida</h2><p>No podés hacer compras nuevas, pero aquí seguís viendo la garantía de las anteriores.</p></section>`,
      aprobado: `<section class="precio"><div><b>${esc(r.descuento)}%</b><span>de descuento sobre el precio de playstation.com</span></div>
        <div class="calc"><label>Precio en playstation.com (US$) <input id="calc" type="number" min="0" step="0.01" inputmode="decimal" placeholder="69.99"></label><p>Tu precio: <b id="calcRes">—</b></p>
        <a class="btn" id="pedir" href="${esc(wa(`Hola, soy ${r.nombre}, revendedor. Quiero pedir un juego.`))}" target="_blank" rel="noopener">Pedir por WhatsApp</a></div></section>`,
    }[r.estado];
    const lista = ["aprobado", "suspendido"].includes(r.estado) ? `
      <h2>Mis ventas (${ventas.length})</h2>
      ${ventas.length ? `<div class="tarjetas">${ventas.map(v => `
        <article class="tarjeta">
          <h3>${esc(v.juego)}</h3>
          <p class="tenue">${esc(v.plataforma)} · ${esc(v.pais)}</p>
          <p class="correo">${esc(v.correo)}</p>
          ${contador(v)}
          <p><b>${usd(v.total)}</b> <span class="tenue">(${usd(v.precio_ps)} − ${esc(v.descuento)}%)${v.metodo_pago ? ` · ${esc(v.metodo_pago)}` : ""}</span>${v.pagado ? "" : ` <span class="sello">Pago pendiente</span>`}</p>
          ${estadoGarantia(v) === "vencida" ? "" : `<a href="${esc(wa(`Hola, soy ${r.nombre}, revendedor. Necesito usar la garantía de ${v.juego} (${v.plataforma}), correo ${v.correo}.`))}" target="_blank" rel="noopener">Usar garantía</a>`}
        </article>`).join("")}</div>` : `<p class="tenue">Todavía no tenés ventas. Cuando te activemos un juego, aparece aquí con su garantía.</p>`}` : "";
    app.innerHTML = cabeza + aviso + lista;
    app.querySelector("#salir").addEventListener("click", async () => { await api("salir").catch(() => {}); acceso("entrar"); });
    app.querySelector("#calc")?.addEventListener("input", e => {
      const n = Number(e.target.value);
      app.querySelector("#calcRes").textContent = n > 0 ? usd(Math.round(Math.round(n * 100) * (100 - r.descuento) / 100) / 100) : "—";
    });
  }

  api("yo").then(pintar).catch(err => {
    acceso("entrar");
    if (err.status !== 401) app.querySelector(".error").textContent = err.message;
  });
})();
