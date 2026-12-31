# Notas para Claude

## Flujo de trabajo

- **Mergear a `main` sin preguntar.** Cuando el trabajo esté terminado y
  verificado, mergealo a `main` y hacé push. No hace falta pedir permiso ni
  abrir un PR para esperar aprobación. (Indicación del dueño, 27/08/2026.)
- Antes de mergear, dejá el trabajo verificado: los cambios de front se prueban
  en el navegador y los de `api/` con sus propias pruebas, no solo leyendo el
  código.
- Desde noviembre 2026 el sitio vive en **Banahosting** (cPanel, ya no en
  Vercel). Un push a `main` sale a producción: el workflow
  `.github/workflows/deploy-banahosting.yml` hace `npm run build`, arma `dist/`
  (tienda estática) y `dist-api/` (funciones) con `scripts/build-dist.mjs` y los
  sube por FTP. También corre al terminar cada robot de datos (precios,
  catálogos, bundles), porque sus commits no disparan workflows por sí solos.
  Los `?v=` de `index.html` y la caché del PWA los renueva solo `npm run build`
  (ver `scripts/stamp-version.mjs`): no hay que tocarlos a mano.
- Hosting: la tienda va a `~/reymidascr.com` (Apache; `deploy/.htaccess` hace lo
  que hacía `vercel.json`). `/api/*` lo atiende la app Node.js de cPanel ("Setup
  Node.js App", Node 20, raíz `~/rey-midas-api`, arranque `server/start.cjs`):
  `server/app.mjs` imita la interfaz de Vercel para que `api/*.js` corra igual.
  Las claves (Supabase, Google, Groq…) son variables de entorno de esa app en
  cPanel. `https://reymidascr.com/hosting.txt` dice qué versión está publicada.
- **Tope de procesos de Banahosting (caída del 14/11/2026):** la cuenta comparte
  memoria y procesos con todos sus sitios (apk.reymidascr.com, agrologos, etc.).
  Se acumularon ~100 procesos de copias viejas de la app Node.js y se cayó toda
  la API y también apk ("cagefs_enter: Unable to fork… resource limits"). Para
  que no se repita: `restart.txt` solo cambia cuando cambia el código de la API
  (huella en `scripts/build-dist.mjs`), toda llamada externa corta a los 12 s y
  toda consulta a los 30 s, las copias viejas se cierran solas
  (`server/app.mjs`) y la vista previa usa `og-index.json` en vez del catálogo
  de 11 MB. No agregar `setInterval` sin `.unref()` ni conexiones que queden
  abiertas. El robot `vigilar-api.yml` avisa por correo si la API no responde.
  Si vuelve a pasar: cPanel → Setup Node.js App → Restart; si no deja, ticket a
  Banahosting para que termine los procesos.
- **Rutas y 404 (29/11/2026):** `deploy/.htaccess` manda a `index.html` solo
  las rutas que conoce `parseRoute()` en `app.js`; las demás responden 404 (con
  la tienda mostrando "Página no encontrada"). Ruta nueva en `parseRoute()` →
  sumarla también a la lista de `.htaccess`, o va a dar 404.
- **Sesiones (29/11/2026):** "Cerrar sesión en todos los dispositivos" (Mi
  cuenta, acción `logout-all`) y el cambio de contraseña guardan
  `app_users.sesiones_desde`; `requireAuth` rechaza las cookies emitidas antes.
  Necesita migrations/add_sesiones_desde.sql (sin ella todo sigue igual y
  `logout-all` avisa que falta).
- **Seguridad (07/12/2026):** revisión completa. Verificación en dos pasos
  de los admin (TOTP, `api/_2fa.js`, migrations/add_admin_2fa.sql, columna
  `app_users.totp_secret` cifrada): con ella, `login` (y Google) devuelve un
  pase de 5 min con scope "2fa" (requireAuth lo rechaza) y la sesión sale
  recién en `login-2fa` con el código; se activa en Mi cuenta → 🔐 (aviso en
  Admin → Compras mientras no esté). Si el dueño pierde el celular:
  `UPDATE app_users SET totp_secret = NULL WHERE email = '…'` en Supabase.
  RLS prendido en todas las tablas con migrations/enable_rls_todas.sql (la
  web solo usa service_role; antes app_users y purchases tenían RLS apagado).
  `verifyToken` compara la firma en tiempo constante. Todo `makeSessionToken`
  de un admin nuevo tiene que pasar por la verificación en dos pasos.
  (08/12/2026) El asistente ya no ve correos de cambio de contraseña en
  `correo-leer` (`soloVerificacion` en api/purchases.js: sin enlaces ni
  códigos; el admin sí) y sus tokens nuevos duran 30 días. IP real:
  `deploy/.htaccess` manda `X-RM-Peer` (quién se conectó a Apache) y
  `clientIp` solo cree `cf-connecting-ip` si esa conexión es de Cloudflare
  (`esDeCloudflare`, rangos oficiales; si Cloudflare publica rangos nuevos,
  sumarlos ahí). Diagnóstico: `https://reymidascr.com/api/analytics?ip`.
  Los avisos de Compras (cuentas sin códigos, canjes corregidos) van plegados
  (`aviso-plegable`): se abren tocando el título.
- **Deploy con "Timeout (control socket)" (16/12/2026):** de 10:53 a 13:15
  (hora CR) todos los deploys fallaron al conectar al FTP de Banahosting
  (paso "Subir la tienda por FTP"). Según el dueño, la causa fue la
  verificación en dos pasos de cPanel: el FTP no deja entrar hasta que el
  dueño abre sesión en cPanel (con el código). Abrió sesión y el reintento
  publicó bien. Si vuelve a pasar, pedirle que entre a cPanel antes de tocar
  el workflow; después reintentar con `rerun-failed-jobs` del run fallido.
- DNS: el dominio usa los servidores de **Cloudflare** (no los de Banahosting);
  los registros se cambian en dash.cloudflare.com, no en el editor de zonas de
  cPanel.
- **RAWG/IGDB:** NO cargar `RAWG_API_KEY` ni IGDB en cPanel: con clave, el
  inicio hace ~426 consultas por visita y el cupo se va en un rato. Sin clave,
  `rawgFetch`/`igdbFetch` mandan un solo pedido de prueba por visita y pausan
  24 h (localStorage).
- Los precios en vivo NO se calculan en el servidor: los robots de GitHub
  generan `ps-prices.json` y `featured-prices.json` cada 3 h. Las funciones
  `/api/scrape` y `/api/featured-prices` agotaron la CPU del plan gratis de
  Vercel y Vercel pausó el sitio; no volver a llamarlas desde la web.
- **Precios:** la tabla vive en TRES lugares que tienen que coincidir:
  `CONFIG.pricing` en `app.js`, `middleware.js` (vista previa) y `api/chat.js`
  (asistente). Modelo de licencia: PS5/PS4 y solo PS4 = 5 ventas (2 primarias
  PS4, 2 primarias PS5, 1 secundaria); solo PS5 = 3; Xbox = 2 (Principal y
  Segundo plano: más usos traen avisos de "alguien usa la cuenta" y gastan
  las 5 activaciones al año); PlayStation Plus (Essential/Extra/Deluxe) = 2
  principales en cualquier consola, sin secundaria (se reconoce por el nombre). Regla (22/11/2026): toda
  licencia se recupera con 2 ventas. La secundaria se vende DESPUÉS de las principales
  (22/11/2026): en PlayStation, la de una consola espera a que se vendan las
  2 principales de esa consola; en Xbox, Segundo plano después de la Principal
  (`invSecWaiting` en `app.js` e `inventarioCombo` en `api/purchases.js`). `CONFIG.pricing.costoPorDolar` es el
  costo real por dólar con la tarjeta; lo usa el panel (costo, ganancia y
  recuperación por cuenta, y "Conviene comprar ahora").
- La base de datos es Supabase; su organización la creó la integración de
  Vercel, así que no borrar la cuenta/proyecto de Vercel sin antes sacar el
  proyecto de Supabase de ahí.

## Asistente Midas

- El cerebro vive en `api/chat.js` y el widget en `chat-widget.js`.
- Los proveedores retiran modelos cada tanto y eso deja el chat mudo. El
  diagnóstico rápido es `https://reymidascr.com/api/chat?selftest`, y los fallos
  quedan en el log de la app Node.js de cPanel (`~/rey-midas-api/stderr.log`,
  o el de Passenger) con el prefijo `[chat]`.
- El catálogo viaja dentro del prompt en cada consulta: agrandar
  `featured-games.json` sale caro en cuota. Ver `ASISTENTE-IA-SETUP.md`.

## Asistente (acceso limitado) y correos

- El dueño crea un acceso en Admin → 🤖 Asistente (token de 90 días, scope
  `asistente`, tabla `asistente_accesos`; revocar lo corta al instante). En la
  sesión de Claude ese token va como credencial del host reymidascr.com
  (`Authorization: Bearer`), nunca en el chat.
- Solo lo aceptan las acciones de `/api/purchases` que llaman a `requireStaff`:
  `accounts`, `client-lookup` (por RM, solo nombre), `create` (cliente por RM;
  si no se manda contraseña la toma de la cuenta registrada o de la última
  venta), `cuenta-save`, `cuenta-nueva`, `correo-leer`, `correo-estado`, `importar-excel`
  (carga única de cuentas anteriores: notas "Origen: Excel", ventas del
  cliente "Ventas anteriores (Excel)" fechadas 2025-12-31; el panel las separa
  con el filtro Origen y no las cuenta en inversión/ganancia), `excel-asignar`
  (06/12/2026: pasa ventas que siguen en "Ventas anteriores (Excel)" al RM del
  cliente; solo cambia el dueño, sin monto ni fecha nueva, así que no suma
  monedas, ranking ni dinero; resumen y "dale" antes). Todo
  lo demás es solo de admin y `requireAuth` rechaza tokens con scope.
- Antes de cargar una venta o crear una cuenta para el dueño, mostrale el
  resumen y esperá su "dale".
- El mismo token sirve en `/api/searcade` (tienda SEARCADE) para listar, subir
  y editar artes (ver `searcade/README.md`); antes de publicar artes, también
  resumen y "dale".
- `cuenta-nueva` registra la cuenta con la contraseña que puso el dueño (el
  campo se ve siempre desde el 06/12/2026; 8+ caracteres con letras y números,
  `contrasenaValida`) o, si la dejó vacía, una generada, y DESPUÉS
  crea el buzón <usuario>@reymidascr.com por la API web de cPanel (UAPI por
  HTTPS al 2083, autenticación básica con las variables CPANEL_USER,
  CPANEL_PASS y CPANEL_HOST=single-4760.banahosting.com de la app Node.js:
  Banahosting no habilita tokens de API en hosting compartido); si cPanel
  falla, borra la cuenta. Si cPanel rechaza la contraseña no se reintenta por
  30 min (cPHulk bloquearía la cuenta). NUNCA lanzar `uapi` ni otros comandos como
  proceso hijo desde la API: el 21/11/2026 crear un buzón así hizo que
  Banahosting cortara la app (tope de recursos) y quedó un buzón sin su
  contraseña guardada. `correo-leer` lee el Maildir (~/mail/reymidascr.com/<usuario>) y
  devuelve solo correos de PlayStation de 7 días (código y enlace).
- **Correo comodín (22/11/2026):** cPanel tiene verificación en dos pasos y
  así rechaza la UAPI con usuario/contraseña. Si existe el buzón
  `cuentas@reymidascr.com` (variable CORREO_COMODIN) y la Dirección
  predeterminada de reymidascr.com reenvía ahí, `cuenta-nueva` NO crea buzón
  (registra la cuenta con contraseña generada) y `correo-leer` busca los
  correos de Sony en el comodín filtrando por destinatario (Envelope-to/To).
- **Códigos de verificación (bóveda, 22/11/2026):** todos los códigos 2FA de una
  cuenta viven cifrados en `cuentas.codigos` (`api/_codigos.js`,
  migrations/add_cuenta_codigos.sql); solo el admin los ve (Admin → Cuentas →
  🔑). Cada venta recibe 2 libres (`codigos_entregar`) y el cliente ve solo esos
  en Mis compras; "＋ Entregar 1 código más" en el editor de la venta. Estados:
  libre, entregado, usado, expuesto (un cliente los vio cuando se copiaban todos) y
  anulado (set nuevo de Sony). Nunca volver a copiar todos los códigos a una venta.
  Sony acepta cada código UNA vez (25/11/2026): el cliente toca "Ya lo usé" en
  Mis compras (acción `codigo-usado`), el código sale de su compra y recibe otro
  libre, hasta `TOPE_POR_VENTA` (5) por venta; el admin puede marcar/deshacer en
  la bóveda (`codigos-marcar`). Al cargar un set nuevo se anulan también los
  entregados sin usar y cada venta recibe automáticamente sus códigos nuevos.
  Los códigos pegados que ya estaban no se anulan (Sony los sigue mostrando).
  Hasta el 25/11/2026 `parseCodigos` descartaba en silencio los códigos sin
  números (ABCDEF): muchas cuentas del Excel quedaron con 1–3 códigos; hay que
  volver a pegar los vigentes desde Sony.
  Cuentas agotadas (07/12/2026): Admin → Compras muestra arriba "🔑 N cuentas
  se quedaron sin códigos" (acción `codigos-agotados`): cuentas con 0 libres o
  con clientes esperando (`esperandoDe`: usaron los suyos sin reposición, menos
  de 2 vigentes y bajo el tope), y aparte las de 1 libre. Al pegar códigos en 🔑
  (agregar o set nuevo), `cargarSet(…, vivas)` completa solos a los que esperan
  (solo ventas que existen, sin "Ventas anteriores (Excel)").
- Excepción a "secundaria después de las principales": en el inventario la
  secundaria en espera dice "vender igual" y en el formulario hay "Vender la
  secundaria igual" (con confirmación, solo para esa sesión del panel).
- **Ranking de embajadores (23/11/2026):** `api/ranking.js` + `api/_ranking.js`,
  migrations/add_ranking.sql (tabla `ranking_eventos`, `app_users.referido_por`).
  Enlace ?r=RM0083 → la tienda guarda cookie `rmd_ref` y avisa la visita. Puntos:
  visita +1 (tope 30/día, sin robots, propias ni repetidas en 24 h), registro de
  invitado +10 (auth.js) y venta a un invitado +50 (purchases.js create; canjes
  no). Mensual, página /ranking (arcade), Mi cuenta y Admin → 🏆 Ranking
  (anular puntos). Premios: 1.º un bundle, 2.º un juego de Entrega inmediata,
  3.º 1 mes de TV. Desde diciembre 2026 cada lugar pide lo suyo en el mes
  (`reglasDe(mes)` y `ganadoresDe` en api/_ranking.js; copia en `RK_LUGARES`
  de app.js): 1.º 100 pts + 3 ventas a invitados, 2.º 90 pts + 3 registros +
  2 ventas, 3.º 50 pts + 3 registros + 1 venta; cada premio va al de más puntos
  que lo cumple. Noviembre 2026 y antes se cierran con 30 pts sin compras.
  Registros que no cuentan (desde diciembre, `registrosInvalidos` en
  api/_ranking.js, se calcula al sumar): de un embajador vale solo el primer
  invitado de cada conexión (toda su historia) y ninguno que se llame igual
  que otro invitado o que el embajador; 🔍 Revisar dice por qué (en noviembre
  solo avisa). Contra trampas (29/11/2026): el `vid` lo
  manda el navegador, así que los topes se cuentan por IP (los 16 primeros
  caracteres de `visitante` son la huella de la IP): 3 visitas por IP y
  embajador en 24 h, 2 registros con puntos por IP y embajador al mes (el
  invitado queda enlazado igual), y el registro admite 3/min y 10/h por IP.
  Revisión (01/12/2026): Admin → 🏆 Ranking → "🔍 Revisar" (acción `detalle`,
  `analizarEmbajador` en api/_ranking.js) muestra invitados (contacto, compras,
  conexión), visitas por día, conexiones como letras (misma letra = misma IP,
  sin mostrarla) y alertas: registros desde la misma conexión o seguidos,
  correos/teléfonos repetidos (también con el embajador), visitas concentradas.
- **Bóveda sin pisarse (29/11/2026):** `guardarBoveda` guarda solo si
  `cuentas.updated_at` no cambió desde que se leyó; si chocó, `conBoveda` (y el
  `create` de ventas) vuelve a leer y reintenta. Así dos "Ya lo usé" a la vez
  no entregan el mismo código. Todo guardado nuevo de la bóveda debe pasar la
  `updated_at` leída.
- **👑 Tarjeta del Rey (29/11/2026):** saldo prepago. Tabla en
  `api/tarjeta.js` (`TABLA_TARJETA`): ₡7 500 (+0), ₡10 000 (+500), ₡20 000
  (+1 500), ₡30 000 (+3 000), ₡50 000 (+6 000); premio solo al recargar (no
  hay cashback por compra: para eso está el Cofre). El dueño acredita en
  Admin → 👑 Tarjeta después del SINPE; el cliente paga desde el carrito
  ("Pagar con mi Tarjeta del Rey"; si no alcanza, el resto por SINPE) y el
  pedido queda pendiente hasta "Entregado" o "Cancelar y devolver" (la venta
  se carga como siempre). Regalos: códigos RMD-XXXX-XXXX con imagen para
  WhatsApp. Todo movimiento pasa por la función SQL `tarjeta_mover` (bloqueo
  por cliente: no hay doble gasto). Migración: migrations/add_tarjeta_rey.sql.
  El saldo no se retira ni se transfiere (si se pudiera, sería un servicio
  financiero regulado). Regalar a otro cliente (migrations/add_tarjeta_envios.sql):
  el cliente compra una tarjeta NUEVA para el RM de otro (ve solo "Ana M."),
  paga por SINPE y queda pendiente hasta "✅ Pago recibido: acreditar" en
  Admin; ahí se acredita al otro con el premio y les llega el aviso a los dos.
  El menú de arriba no tiene lugar para otra opción
  (entrada "🎁 Tarjetas de regalo" en el desplegable Suscripciones, franja
  dorada en el inicio, pie, Mi cuenta y carrito).
- **Entrega ⚡/🕐 en el carrito (29/11/2026):** cada juego dice "⚡ Entrega
  inmediata" (hay cupo en el inventario de Entrega inmediata) o "🕐 Por pedido:
  de 1 a 3 horas máximo". Una secundaria sin cupo muestra "No hay secundaria
  disponible en este momento, solo principal" (cambiar a principal o consultar
  por WhatsApp) y NO se puede pagar con saldo; el servidor lo vuelve a revisar
  (`api/_inventario.js`, misma regla que `invTitleKey`/`entregaCarrito` en
  app.js) y guarda `entrega` en cada ítem del pedido.
- **⚡ Entrega automática (30/11/2026):** interruptor en Admin → 👑 Tarjeta
  (`tienda_ajustes.entrega_auto`, migrations/add_entrega_auto.sql; sin la
  tabla queda apagada). Encendida: lo pagado TODO con saldo (nunca con resto
  por SINPE), con cupo para la consola del perfil del cliente y con el precio
  igual o mayor al que calcula el servidor (`precioEsperado`: og-index +
  `principalCRC`/`secundariaCRC` de api/chat.js) se carga solo con
  `crearVentaInterna` (la misma función del formulario de Admin: contraseña,
  2 códigos, Cofre, ranking). Si dos compras toman el último cupo a la vez,
  gana la venta más vieja (`ventaSobra`) y la otra queda pendiente. "Deshacer
  y devolver saldo" (cancelar el pedido) borra las ventas automáticas, libera
  sus códigos y anula los puntos del ranking. Avisos 🔔 al cliente y a los
  admin. `api/_entrega.js`. Doble toque en "Pagar" (30/11/2026, creó dos
  pedidos en la prueba del dueño): el botón se bloquea al primer toque y el
  servidor no cobra un pedido igual (mismos juegos y precios) del mismo
  cliente en 2 minutos; si llegan a la vez, vale el más viejo y el otro se
  anula antes de cobrar. La entrega automática exige el nombre EXACTO del
  juego (sin palabras de edición) y usa el inventario recién calculado; la
  etiqueta ⚡ del carrito acepta palabras de más ("Payback" ↔ "Need for
  Speed"), así que nunca usarla para entregar. Consola (30/11/2026): un
  cliente de PS5 recibe el cupo PS5 de un juego de PS4 (se juega en PS5); uno
  de PS4 solo cupos PS4. Lo mismo en las etiquetas ⚡/🕐 del carrito.
  `invTitleKey` borra los paréntesis, así que "Resident Evil 4 (2005)" y
  "Resident Evil 4" (remake) dan la misma clave: la entrega automática exige
  además el mismo año entre paréntesis (`anioDe` en api/_entrega.js).
  Los perfiles de admin no tienen consola obligatoria (`missingClientData`):
  sin consola en el perfil, el carrito pregunta "¿En qué consola vas a
  jugar?" (localStorage `rmd_consola`, va como `consola` en `pagar`); si el
  perfil tiene consola, manda la del perfil. Admin muestra por qué un
  juego no se entregó solo (`MOTIVO_NO_AUTO`; motivo desconocido se muestra
  tal cual). En cada pedido pendiente, "⚡ Entregar automático" (acción
  `pedido-auto`) hace la misma entrega con un toque; si el cliente no tiene
  consola en el perfil, la elige el admin ahí.
- **Bundles PS en el carrito (30/11/2026):** en /ps-bundle/BPS… hay
  "🛒 Agregar al carrito (Principal)" (id de carrito `bundle:BPS005`,
  plataforma "PS5/PS4"; solo principal, la secundaria va por WhatsApp). El
  cupo sale de las cuentas con "Web: BPS005" en las notas (`bundles` del
  inventario público: solo números, sin correos) y la entrega automática usa
  esa cuenta con el precio de ps-bundles.json (`bundlePorId` en api/og.js).
  Una cuenta de bundle nunca se vende como juego suelto.
  Bundle lleno (08/12/2026): `inventario-combo` manda `enlazados` (todo
  bundle con cuenta "Web: B…", con o sin cupo); la tienda oculta de la lista
  y de su página los enlazados que no están en `bundles` (`bundleLleno` en
  app.js). Los que no tienen cuenta enlazada siguen visibles siempre.
  Solo principal (10/12/2026): los bundles PS/Xbox se publican con UN precio
  (`bundlePrecioPublico` en app.js): la principal; cuando a la cuenta enlazada
  ya no le quedan principales pero sí la secundaria, `inventario-combo` manda
  `bundles[BPS…] = { ps4: 0, ps5: 0, sec: 1 }` y la tienda lo muestra como
  secundaria (precio `priceCRC_secundaria`, o 55 % de la principal si no tiene:
  `bundleSecCRC`), sin descuento ni carrito: se pide por WhatsApp.
  Bundle sin portada (08/12/2026, BPS069): `/api/bundles` (save y
  `publicarBundleNuevo`) pone sola la portada del primer juego conocido
  (`portadaDeJuegos`, con `findCover`) y no repite un juego dos veces.
  Bundles Xbox (30/11/2026): igual con ids BXB… en xbox-bundles.json y
  "Web: BXB001" en las notas de una cuenta Xbox (plataforma del ítem "Xbox",
  cupo `{ xbox }`; solo se entrega solo a un cliente de Xbox). Un BXB en una
  cuenta PlayStation (o BPS en una Xbox) se ignora.
- **Cuenta = correo + plataforma (30/11/2026):** el dueño a veces usa el
  mismo correo para una cuenta de PlayStation y otra de Xbox. El índice único
  de `cuentas` es (correo, plataforma) (migrations/add_cuentas_por_plataforma.sql;
  sin ella, registrar la segunda da 409 y avisa de la migración). Todo lo que
  busca una cuenta por correo pasa también la familia: `cuentaByEmail(correo,
  fam)`, `bovedaDe`, `ventasDeCuenta` y `famDe(platform)` (en api/_codigos.js:
  "PS5/PS4" → PlayStation); `by-account` y `codigos-*` aceptan `plataforma`.
  El inventario usa la clave `correo|Plataforma` (servidor y `a.key` en
  app.js); `invFindAccount(ref, fam)` acepta esa clave o un correo suelto.
  El inventario público (`comboInventory` en app.js, `cuposDe` en
  api/_inventario.js) también separa Xbox de PlayStation: "Mortal Kombat 1"
  en una cuenta de cada una no suma cupos. En /entrega-inmediata, entre
  ediciones con la misma clave ("Forza Horizon 5 Standard/Deluxe") gana la
  que tiene las mismas palabras de edición que la cuenta (`stockEdicion`).
- **⭐ Cuenta VIP (03/12/2026):** cuenta comprada para un solo cliente (el
  dueño la arma con tarjetas de regalo de Sony). Casilla "⭐ Cuenta VIP" en el
  formulario y el editor de la venta; la marca vive en las notas de la venta
  ("⭐ Cuenta VIP", `VIP_RE` en api/purchases.js y app.js, sin migración). Una
  cuenta con una venta VIP no suma a nada (Entrega inmediata, bundles, combo,
  entrega automática: `a.full` en `datosInventario`), y `chequearVip` rechaza
  (409) una venta de otro cliente en ella, o marcar VIP una cuenta con ventas
  de otros. Al mismo cliente sí se le suman juegos (la venta nueva hereda la ⭐).
- **Nueva cuenta con bundle (04/12/2026):** el formulario de cuenta nueva
  tiene "Juegos extra" (van a las notas como "Juegos: a | b | c", al final) y
  "📦 Publicar de una vez en Bundles": toma el siguiente código libre
  (`siguienteBundleId`: BPS###/BXB### de los bundles y de las notas "Web:"),
  registra la cuenta con "Web: BPS006" y después publica el bundle por
  `/api/bundles` (si eso falla, la cuenta queda enlazada y el bundle se carga a
  mano en Bundles con ese código). "Juegos extra" también sale al editar o
  registrar una cuenta (se leen y se reescriben en "Juegos:" con
  `juegosDeNotas`/`notasSinJuegos`). En Compras, al elegir la cuenta
  (`pfApplyAccount`) "Juegos incluidos" sale de esas notas en TODA cuenta (no
  solo bundles) y en una de bundle el monto toma el precio publicado
  (principal o secundaria); lo autollenado se reemplaza al cambiar de cuenta
  (`data-auto`), lo escrito a mano no. Al EDITAR una cuenta también se publica
  el bundle (06/12/2026: antes solo con cuentas nuevas y BPS067 quedó en las
  notas sin publicarse); si las notas tienen "Web: BPS0xx" pero ese bundle no
  está en la lista, el formulario ofrece publicarlo con ese mismo código
  (`webPendiente`). Los formularios del panel (cuenta, venta,
  códigos) ya no se cierran tocando afuera (`modalFijo`): solo Cancelar/Guardar,
  y Esc pregunta si hay algo escrito.
- **La venta completa su cuenta (07/12/2026):** al cargar una venta (`create`),
  `completarCuentaDeVenta` en api/purchases.js deja la cuenta en Cuentas con lo
  de la venta: la registra si no estaba, le pone la contraseña si no tenía y
  anota "Juegos: titular | a | b" si la venta trae 2+ juegos y la cuenta no
  tenía. Si es la PRIMERA venta de la cuenta, trae 2+ juegos, es principal
  (o bundle) con monto ≥ ₡1 000, no es canje ni VIP y la casilla
  "📦 … publicarla sola en Bundles" está marcada (solo admin), publica el bundle
  con `publicarBundleNuevo` (api/bundles.js: siguiente BPS/BXB dentro del mismo
  commit, precio = monto, portada del titular con `findCover`) y enlaza
  "Web: BPS0xx". Si algo de esto falla, la venta queda igual y el panel avisa.
- **🔥 Remate de secundarias (04/12/2026):** página /remate (franja en
  /entrega-inmediata y /ofertas, enlace en el pie). Entran los juegos del
  inventario público a los que solo les queda la secundaria (PlayStation: sin
  principal libre en ninguna consola del juego; Xbox: sin Principal libre),
  a la secundaria normal de la tienda −10 % redondeada hacia abajo a ₡100
  (`remateItems`/`remateCRC` y `CONFIG.pricing.rematePct` en app.js). El
  carrito guarda ese precio; la entrega automática lo acepta solo para una
  secundaria y en una cuenta sin principales libres (`remateDe`,
  `cuentaEnRemate`, `REMATE_PCT` en api/_entrega.js: las dos cuentas tienen
  que coincidir); si no, el pedido queda pendiente con motivo "precio".
- **Buzón de avisos (29/11/2026):** campanita 🔔 en el menú (clientes con
  sesión) y página /avisos; el dueño publica en Admin → 🔔 Avisos (plantillas de
  ranking, entrega inmediata, ofertas, Cofre), para todos o para un RM, con
  vencimiento opcional. `api/avisos.js` + migrations/add_avisos.sql (tabla
  `avisos`, `app_users.avisos_leidos_hasta`). Enlaces solo de la tienda o WhatsApp.
- **Compartir con ficha (29/11/2026):** el botón Compartir abre una ventanita
  que arma en un `<canvas>` una imagen como la tarjeta (portada, consola,
  descuento, Principal y Secundaria) y la comparte como FOTO con el texto y el
  enlace (`shareGame` en `app.js`). En un bundle (06/12/2026) la imagen lleva
  además "INCLUYE N JUEGOS" con la lista (`armarFichaCompartir`, sale de
  `data-share-juegos`): portada más baja según cuántos juegos, una columna
  mientras quepa, dos columnas y "y N más" si no. Si Sony/Microsoft no dejan leer la portada,
  la trae `/api/cover?img=` (solo hosts de tiendas, 4 MB, 12 s). La vista previa
  de los enlaces (`og:image`, `absImg` en `middleware.js`) también pide las
  portadas de las tiendas por ahí, desde reymidascr.com. La vista previa
  usa `data:` porque la CSP no permite `blob:` en `img-src`.
- La CSP (`script-src 'self'`) bloquea `onerror=`/`onclick=` escritos en el
  HTML: usar `data-fallback` (manejador único al principio de `app.js`) o
  `addEventListener`.
- **Cofre y canjes (06/12/2026):** un canje es una venta con `is_redemption`
  y NO suma moneda (tampoco puntos de ranking). Se encontraron 41 ventas PAGADAS
  marcadas a mano como canje: esos clientes perdieron su moneda y el cofre se les
  vaciaba. Ahora un canje descuenta 7 (las que sobran siguen, `cofreCoins`),
  guardar un canje con monto pide confirmación (`confirmarCanjeConMonto`) y
  Admin → Compras muestra un aviso con las ventas pagadas marcadas como canje
  para quitarles la marca (acciones `canjes-con-monto` y `canjes-quitar`).
  Causa (07/12/2026): el dueño leía la casilla "🪙 Canje del Cofre" como "darle
  su moneda". Ahora dice "🎁 Es un CANJE … (le QUITA 7, no suma)", arriba hay
  "Toda venta le suma 1 moneda sola" y cada venta en Compras muestra 🪙 +1 (o
  🎁 canje −7). No volver a poner la moneda en la casilla de canje.
  Una venta PAGADA nunca es canje (07/12/2026): `create`/`update` fuerzan
  `is_redemption=false` con monto > 0, la casilla se apaga sola con monto
  (`syncCanjeMonto`, sin pregunta) y `canjes-con-monto` ya no pide nada:
  corrige solo las que encuentre al abrir Compras y el panel avisa cuáles.
  Un canje de verdad va sin monto.
- **Panel más rápido (10/12/2026):** arriba de Admin → Compras está
  "🔎 ¿Lo tengo?" (`ltRender`): busca el juego en las cuentas y en los juegos
  de sus bundles y muestra los cupos libres, cada uno con su botón para
  vender (`invSellSlot`). El buscador de Ventas → Por cuenta y juego, el
  campo "Cuenta vendida (juego o correo)" de la venta y "¿Lo tengo?" usan la
  búsqueda de la tienda (`textMatchesQuery`: "spiderman", "gow 2", "gta").
  Ese campo acepta escribir el juego, pero la venta solo se guarda con un
  correo. Al escribir el juego titular sin cuenta elegida, se ofrecen las
  cuentas con cupo (`pfGameHint`). En ＋ Cuenta, el Juego sugiere nombres
  del catálogo (`cuentaJuegoAutocompletar`; en Xbox lee xbox-catalog.json
  completo) y avisa si ya hay cuentas del mismo juego con cupos libres
  (`invCuentasConCupoDe`). Al guardar una venta sale el mensaje para el
  cliente (`textoEntrega`), que se puede corregir, copiar o abrir en el
  WhatsApp del cliente. Los códigos no van en el mensaje: se ven en Mis
  compras.
  "🛒 Conviene comprar ahora" tiene la columna "Libres hoy"
  (`invStockPorJuego`). El dueño trabaja por pedido: casi nunca compra una
  licencia antes de que se la paguen, así que no proponer listas de "qué
  reponer" ni compras por adelantado (10/12/2026: se quitó "Conviene reponer").
  Juegos extra de ＋ Cuenta (`cuentaExtrasEditor`): el cuadro de texto sigue
  siendo lo que se guarda, pero se puede agregar desde el catálogo, pegar una
  lista (`limpiarListaJuegos`: saca viñetas, números, precios y repetidos) y
  cada línea se marca ✓ o ⚠ contra el catálogo (`juegoEnCatalogo`), con "¿Es
  …?" para corregirla; avisa si algún juego es solo de PS5. Con "Publicar en
  Bundles" muestra lo que valen los juegos sueltos y llena el descuento contra
  eso (el dueño lo pone a ojo: solo si el campo está vacío o lo llenó el panel).
  Las ediciones vienen con `isBundle` en los catálogos (FC 27 Ultimate, Forza
  Standard): se sugieren igual. Si a un juego le falta el precio, la suma no
  se usa y el descuento no se llena solo.
- **Revisión del sitio (11/12/2026):** la ficha lee el mismo inventario que el
  carrito (`marcarStockFicha` usa `entregaCarrito`): "En stock · Entrega
  inmediata" o "Por pedido", y la secundaria sin cupo sale "Agotada" sin
  botón de agregar. Horario único en todo el sitio: menos de 10 min si está
  en stock, 1 a 3 h por pedido, lunes a sábado 8am–8pm (no volver a poner
  "24/7"; solo el asistente responde a toda hora). Las reseñas muestran la
  cantidad y el promedio reales de testimonials.json (no `stats.totalReviews`).
  El Cofre ya no sale solo a los 25 s: al agregar al carrito o al intentar
  salir (`cofrePopupLuego`). Los parsers de Telegram y la tienda descartan
  nombres tipo "PERSISTED_QUERY_NOT_FOUND". Vista previa de /nintendo/<id>:
  `og-index.json` trae `nintendo` (índice chico, `buildNintendoIndex`).
- **＋ Juego (11/12/2026):** botón en cada cuenta del inventario
  (`openJuegoModal` en app.js, acción `cuenta-juego` en api/purchases.js):
  suma un juego a "Juegos: …" de las notas sin tocar contraseña ni costo (si
  no había lista, arranca con el titular; repetidos → 409, sin tildes; guarda
  solo si `updated_at` no cambió). Si la cuenta tiene "Web: BPS0xx" y ese
  bundle está publicado, en el mismo paso lo agrega al bundle y propone el
  precio nuevo en la misma proporción contra los sueltos (`precioBundleNuevo`);
  el dueño lo puede cambiar. El `discountPct` del bundle no se toca (lo pone a
  ojo). Se hizo en lugar de un aviso de "bundle con más juegos que su precio".
  Editar la cuenta también (11/12/2026, BPS066 quedó sin FC 27): si la cuenta
  tiene "Web: BPS0xx" publicado y su lista de juegos no coincide con la del
  bundle, el formulario muestra "Actualizar también el bundle" (marcado) con
  lo que se suma/quita y el precio propuesto; se quita del bundle solo lo que
  se borró de la cuenta en esa edición. Juegos repetidos (BPS068 tenía GTA VI
  dos veces): `juegosSinRepetir` en api/bundles.js (sin tildes, ™/® ni signos)
  en `save` y `publicarBundleNuevo`.
- La cuenta PSN y la compra en playstation.com las hace el dueño: Sony lo
  bloquea a programas y sus términos lo prohíben.
- **Panel de revendedores (26/12/2026):** negocio APARTE de la tienda, en
  `reymidascr.com/revendedores/` (archivos en `revendedores/`) y
  `/revendedores/admin.html` para el dueño (usa la sesión de admin de la
  tienda). API `api/revendedores.js`, tablas `revendedores` y `reventas`
  (migrations/add_revendedores.sql). No mezclarlo con `app_users`, `purchases`,
  inventario, Cofre, ranking ni `CONFIG.pricing`: el dueño escribe el precio de
  playstation.com en US$ y se descuenta el % del revendedor (60 por defecto;
  el total lo calcula el servidor). El revendedor se registra, el dueño lo
  aprueba y SOLO el dueño carga ventas (correo a activar, país, plataforma,
  método de pago). Garantía: 30 días desde `inicio`, fecha de Costa Rica.
  Sesión propia: cookie `rv_session` con scope "revendedor". No está enlazado
  desde la tienda y lleva noindex.
- **Bundles de Nintendo: solo DLC y portadas (30/12/2026):** un bundle en el
  que ningún renglón trae el juego ("[DLC Only]", "| only dlc", "| no game" o
  un pase de expansión suelto; `esSoloDlc`) sale con "⚠️ Solo DLC, no incluye
  el juego" en tarjeta, ficha, imagen para compartir, vista previa y mensaje de
  WhatsApp. La regla está en DOS lugares que tienen que coincidir: `app.js` y
  `api/_nintendo-cover.js`. "Juego + dlc" sí trae el juego; "Juego DLC" a secas
  (sin "+") NO lo trae (confirmado por el dueño). Si Nintendo no tiene la portada del primer juego,
  el robot usa la de otro juego del mismo bundle y lo anota en `coverPrestada`
  (misma URL que `coverUrl`): se vuelve a resolver en cada corrida; una
  portada pegada a mano no se toca.
