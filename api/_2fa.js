// Verificación en dos pasos (TOTP, RFC 6238) para los administradores
// (07/12/2026). Códigos de 6 dígitos cada 30 s, los mismos de Google
// Authenticator, Microsoft Authenticator, Authy, etc. El secreto vive cifrado
// en app_users.totp_secret (migrations/add_admin_2fa.sql); sin él, el login de
// admin sigue como antes.

import crypto from "crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const s = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const nuevoSecreto = () => base32Encode(crypto.randomBytes(20));

// Código de 6 dígitos para un contador de 30 s.
export function codigoTotp(secreto, contador) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(contador));
  const h = crypto.createHmac("sha1", base32Decode(secreto)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, "0");
}

// Códigos ya usados (usuario:contador), para que uno visto por alguien no
// sirva otra vez en los mismos 90 s. Se limpia solo.
const usados = new Map();

// Valida el código (acepta el anterior y el siguiente por relojes corridos).
// Devuelve true una sola vez por código.
export function verificarTotp(secreto, codigo, userId = "", ahora = Date.now()) {
  const c = String(codigo || "").replace(/\D/g, "");
  if (c.length !== 6 || !secreto) return false;
  const t = Math.floor(ahora / 30000);
  for (const [k, v] of usados) if (v < ahora) usados.delete(k);
  for (const d of [0, -1, 1]) {
    const esperado = codigoTotp(secreto, t + d);
    if (crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(c))) {
      const k = `${userId}:${t + d}`;
      if (usados.has(k)) return false;
      usados.set(k, ahora + 90000);
      return true;
    }
  }
  return false;
}

// Enlace que abre la app de autenticación en el celular (otpauth://).
export function uriTotp(secreto, email) {
  const etiqueta = encodeURIComponent(`Rey Midas:${email}`);
  return `otpauth://totp/${etiqueta}?secret=${secreto}&issuer=${encodeURIComponent("Rey Midas")}&algorithm=SHA1&digits=6&period=30`;
}

// La columna todavía no existe (migración sin correr).
export const totpMissing = err => /totp_secret/i.test(`${err?.message || ""} ${err?.data?.message || ""}`) &&
  /does not exist|could not find|42703|PGRST204/i.test(`${err?.message || ""} ${err?.data?.message || ""} ${err?.data?.code || ""}`);
