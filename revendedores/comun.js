// Lo que comparten la página del revendedor (panel.js) y la del dueño (admin.js).
window.RV = (() => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const usd = n => `$${Number(n || 0).toFixed(2)}`;
  const fecha = iso => { const [a, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}/${a}`; };
  const PAISES = [["Costa Rica", "506"], ["Argentina", "54"], ["Bolivia", "591"], ["Brasil", "55"], ["Chile", "56"], ["Colombia", "57"], ["Cuba", "53"], ["Ecuador", "593"], ["El Salvador", "503"], ["España", "34"], ["Estados Unidos", "1"], ["Guatemala", "502"], ["Honduras", "504"], ["México", "52"], ["Nicaragua", "505"], ["Panamá", "507"], ["Paraguay", "595"], ["Perú", "51"], ["Puerto Rico", "1"], ["República Dominicana", "1"], ["Uruguay", "598"], ["Venezuela", "58"], ["Otro", ""]];
  const opcionesPais = sel => `<option value="">— Elegí —</option>` + [...PAISES.map(p => p[0]), ...(sel && !PAISES.some(p => p[0] === sel) ? [sel] : [])]
    .map(p => `<option${p === sel ? " selected" : ""}>${esc(p)}</option>`).join("");
  const opcionesPlataforma = sel => ["PS5", "PS4", "PS5/PS4"].map(p => `<option${p === sel ? " selected" : ""}>${p}</option>`).join("");

  async function api(action, datos = {}) {
    let r;
    try {
      r = await fetch("/api/revendedores", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...datos }), signal: AbortSignal.timeout(20000) });
    } catch { throw Object.assign(new Error("No pudimos conectar. Probá de nuevo en unos minutos."), { status: 0 }); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || `Error ${r.status}`), { status: r.status, datos: d });
    return d;
  }

  // Contador de la garantía: número grande + barra que se va vaciando.
  const estadoGarantia = v => v.dias_restantes < 0 ? "vencida" : v.dias_restantes <= 5 ? "pronto" : "activa";
  function contador(v) {
    const n = v.dias_restantes, est = estadoGarantia(v);
    const txt = n < 0 ? `Venció hace ${-n} ${n === -1 ? "día" : "días"}` : n === 0 ? "Vence hoy" : `${n === 1 ? "Queda" : "Quedan"} <b>${n}</b> ${n === 1 ? "día" : "días"}`;
    const pct = Math.max(0, Math.min(100, n / v.garantia_dias * 100));
    return `<div class="cont ${est}"><span>${txt}</span><i><em style="width:${pct}%"></em></i><small>Del ${fecha(v.inicio)} al ${fecha(v.vence)}</small></div>`;
  }

  // Envía un formulario: bloquea el botón y muestra el error abajo.
  function alEnviar(form, fn) {
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const btn = form.querySelector("[type=submit]"), err = form.querySelector(".error");
      btn.disabled = true; err.textContent = "";
      try { await fn(Object.fromEntries(new FormData(form))); }
      catch (x) { err.textContent = x.message; }
      finally { btn.disabled = false; }
    });
  }
  return { esc, usd, fecha, PAISES, opcionesPais, opcionesPlataforma, api, contador, estadoGarantia, alEnviar };
})();
