# Auditoría de reymidascr.com — 29 de noviembre de 2026

**Cómo se hizo:** se consultó producción en modo lectura (cabeceras,
archivos expuestos, vista previa para WhatsApp/Facebook, autoprueba del
asistente), se probaron 11 páginas en Chromium a 360 px, se revisó el código
de `api/` y se comparó la tabla de precios de `app.js`, `middleware.js` y
`api/chat.js` en 1.195 combinaciones (0 diferencias). También se revisaron las
últimas 40 corridas de los robots de GitHub (todas bien). Los arreglos se
probaron con una base Supabase simulada en memoria: el código anterior
reproduce cada falla y el nuevo la corrige. La velocidad no se midió: desde
el entorno de trabajo no cargan las imágenes de Sony/Microsoft.

## Corregido en esta auditoría

| Problema | Arreglo |
|---|---|
| Ranking: un script desde una sola IP sumaba 30 visitas por día cambiando el `vid` (~900 pts/mes) | Tope de 3 visitas por IP y embajador en 24 h (`api/ranking.js`) |
| Ranking: cuentas falsas en serie daban +10 cada una (3 = mínimo para ganar) | Registro limitado a 3/min y 10/h por IP; solo 2 registros con puntos por IP y embajador al mes (`api/auth.js`, `api/_ranking.js`) |
| Dos "Ya lo usé" a la vez en la misma cuenta entregaban el mismo código libre a dos ventas (igual con una venta nueva del admin) | Guardado condicional de la bóveda por `updated_at` y reintento (`api/_codigos.js`, `api/purchases.js`) |
| La CSP bloqueaba dos `onerror` en el HTML: banner y carátulas de Mis compras quedaban con la imagen rota | Manejador único con `data-fallback` en `app.js` |

## Pendientes

### Para el dueño (fuera del código)

1. **Cloudflare inyecta un script de detección de robots** en cada página y la
   CSP lo bloquea (error en consola; esa detección no corre). Apagar esa
   detección en dash.cloudflare.com (sección de Bots: "JavaScript
   detections"; el nombre exacto del menú puede variar).

### Media

2. **Las direcciones que no existen responden 200** con la tienda (soft 404):
   Google puede indexar basura. Responder 404 en las rutas desconocidas.
3. **Las sesiones no se pueden revocar:** la cookie de admin vale 30 días
   aunque se cierre sesión; si se roba, solo se corta cambiando `AUTH_SECRET`
   (saca a todos). Guardar una versión de sesión por usuario.

### Baja

4. `/api/newsletter` (subscribe) sin límite por IP.
5. El token del asistente puede llamar `codigos-entregar`, `codigos-migrar` y
   `correo-sugerir` (no figuran en CLAUDE.md). `codigos-migrar` con
   `dry_run:false` reescribe la bóveda de todas las cuentas: dejarlo solo para
   admin.
6. `ps-catalog.json` todavía pesa 1,3 MB comprimido (5,4 MB sin comprimir).
7. `verifyToken` compara la firma sin tiempo constante (riesgo teórico).

## Resuelto desde la auditoría del 9/11

Respaldo diario de Supabase (24 corridas bien), vista previa con juego y foto
para WhatsApp/Facebook (`api/og.js`), límite de uso del chat (6/min, 20/h) y
del contador de visitas, destacados con precio en vivo 152/167 (antes 125).

## Lo que está bien

Precios idénticos en los tres lugares; robots al día; autoprueba del asistente
OK; cabeceras de seguridad; no se ven `.git`, `.env` ni el código de `api/`; el
token del asistente no ve códigos ni correos de clientes; sin desborde
horizontal a 360 px.
