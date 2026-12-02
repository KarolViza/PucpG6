// Valida el ID token de Microsoft que envia la pagina (Authorization: Bearer ...) y asigna ROLES.
//  - cliente : cualquier cuenta Microsoft que inicie sesion (cotiza y solicita su credito).
//  - asesor  : correos en ASESOR_EMAILS (o WRITER_EMAILS, nombre anterior).
//  - gerente : correos en GERENTE_EMAILS (o ALLOWED_EMAILS / ALLOWED_DOMAINS, nombres anteriores).
// Una persona puede tener varios roles (la pagina deja elegir con cual trabajar).
const { createRemoteJWKSet, jwtVerify, decodeJwt } = require("jose");

const REMOTE_JWKS = createRemoteJWKSet(
  new URL("https://login.microsoftonline.com/common/discovery/v2.0/keys")
);

const list = (v) =>
  String(v || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

function rolesDe(email) {
  const asesores = [...list(process.env.ASESOR_EMAILS), ...list(process.env.WRITER_EMAILS)];
  const gerentes = [...list(process.env.GERENTE_EMAILS), ...list(process.env.ALLOWED_EMAILS)];
  const dominios = list(process.env.ALLOWED_DOMAINS).map((d) => d.replace(/^@/, ""));
  const roles = ["cliente"];
  if (asesores.includes(email)) roles.push("asesor");
  if (gerentes.includes(email) || dominios.includes(email.split("@")[1] || "")) roles.push("gerente");
  return roles;
}

// opts.jwks: claves locales (pruebas).
// opts.roles: lista de roles que pueden usar el endpoint (si se omite, basta con haber iniciado sesion).
async function authenticate(authHeader, opts = {}) {
  const clientId = process.env.AAD_CLIENT_ID;
  if (!clientId) return { ok: false, status: 500, error: "Falta configurar AAD_CLIENT_ID en el servidor." };

  const token = /^Bearer\s+(.+)$/i.exec(authHeader || "")?.[1];
  if (!token) return { ok: false, status: 401, error: "Debes iniciar sesion." };

  let claims;
  try {
    // El emisor del token debe ser Microsoft (login.microsoftonline.com/<id-de-directorio>/v2.0).
    // Se toma el directorio del propio emisor: algunos tokens (cuentas personales) no traen el campo "tid".
    const iss = String(decodeJwt(token).iss || "");
    const m = /^https:\/\/login\.microsoftonline\.com\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/v2\.0$/i.exec(iss);
    if (!m) throw new Error("emisor no reconocido: " + iss.slice(0, 70));
    const res = await jwtVerify(token, opts.jwks || REMOTE_JWKS, {
      audience: clientId,
      issuer: iss,
    });
    claims = res.payload;
  } catch (e) {
    // Se indica el motivo tecnico (solo el codigo, nunca el token) para poder diagnosticar la configuracion.
    const motivo = [e && e.code, e && e.claim, e && e.reason].filter(Boolean).join(" / ") || (e && e.message) || "desconocido";
    return { ok: false, status: 401, error: "Sesion no valida o vencida. Vuelve a iniciar sesion. (Motivo: " + String(motivo).slice(0, 120) + ")" };
  }

  const email = String(claims.preferred_username || claims.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
    return { ok: false, status: 403, error: "Tu cuenta Microsoft no trae un correo valido." };
  }
  const roles = rolesDe(email);
  if (opts.roles && !opts.roles.some((r) => roles.includes(r))) {
    return { ok: false, status: 403, error: "Tu cuenta (" + email + ") no tiene permiso para esta operacion." };
  }
  return { ok: true, email, name: claims.name || email, roles, canWrite: roles.includes("asesor") };
}

module.exports = { authenticate, rolesDe };
