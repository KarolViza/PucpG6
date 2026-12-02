// Envoltorio comun de endpoints: autenticacion, JSON, errores uniformes.
const { authenticate } = require("./auth");
const { HttpError } = require("./validate");
const { todayLima } = require("./util");

const HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (status, obj) => ({ status, headers: HEADERS, body: JSON.stringify(obj) });
const created = (data) => ({ __status: 201, data });

function mapError(e) {
  if (e instanceof HttpError) {
    return { status: e.status, body: { error: e.message, ...(e.campos ? { campos: e.campos } : {}) } };
  }
  const n = e && (e.number || (e.originalError && e.originalError.info && e.originalError.info.number));
  if (n === 2627 || n === 2601) return { status: 409, body: { error: "Ya existe un registro con esos datos." } };
  if (n === 547) return { status: 400, body: { error: "Los datos no cumplen las reglas de la base de datos (revisa montos y referencias)." } };
  if (n === 1205) return { status: 503, body: { error: "Hubo un conflicto temporal. Intenta de nuevo." } };
  if ([229, 230, 262, 297].includes(n)) return { status: 500, body: { error: "La API no tiene permisos en la base de datos. Revisa el script de configuración." } };
  // Errores de conexion / configuracion de la base: se explica la causa (solo codigos, nunca claves).
  const oe = (e && e.originalError) || {};
  const code = (e && e.code) || oe.code || "";
  const num = n || (oe.info && oe.info.number) || null;
  const msg = String((e && e.message) || (oe.message) || "").replace(/\s+/g, " ").slice(0, 220); // el texto de SQL no trae claves
  const det = [code, num].filter(Boolean).join(" ");
  // El firewall se revisa ANTES que el login: Azure SQL tambien lo reporta como ELOGIN.
  if (num === 40615 || num === 40914 || /not allowed to access the server|IP address/i.test(msg)) return { status: 500, body: { error: `El firewall del servidor SQL bloquea la conexión de la API. En el servidor SQL → Redes, activa «Permitir que los servicios y recursos de Azure accedan a este servidor». [${det}] ${msg}` } };
  if (num === 4060 || /Cannot open database/i.test(msg)) return { status: 500, body: { error: `La base indicada en SQL_DATABASE no existe o el usuario no tiene acceso. [${det}] ${msg}` } };
  if (code === "ELOGIN" || num === 18456) return { status: 500, body: { error: `La base rechazó el usuario o la clave (SQL_USER / SQL_PASSWORD). [${det}] ${msg}` } };
  if (num === 40613 || num === 40197 || num === 40501) return { status: 503, body: { error: `La base de datos no está disponible (puede estar despertando). Reintenta en un minuto. [${det}]` } };
  if (["ESOCKET", "ETIMEOUT", "ECONNCLOSED", "ENOTFOUND", "ECONNREFUSED"].includes(code)) return { status: 500, body: { error: `No se pudo llegar al servidor SQL: revisa SQL_SERVER y el firewall. [${det}] ${msg}` } };
  if (num === 208) return { status: 500, body: { error: `Faltan tablas en la base: ejecuta el script 1_configurar_base_de_datos.sql completo. [${det}]` } };
  if (det) return { status: 500, body: { error: `Error de base de datos. [${det}] ${msg}` } };
  return null;
}

// roles: lista de roles autorizados (omitida = cualquier cuenta con sesion).  maxBody: bytes maximos del cuerpo.
function route(fn, { roles, maxBody = 20000 } = {}) {
  return async (request, context) => {
    // Azure Static Web Apps reemplaza la cabecera "Authorization" al reenviar a la API:
    // por eso la pagina manda el token de Microsoft en "X-Id-Token".
    const idToken = request.headers.get("x-id-token");
    const auth = await authenticate(idToken ? "Bearer " + idToken : request.headers.get("authorization"), { roles });
    if (!auth.ok) return reply(auth.status, { error: auth.error });
    try {
      let body = null;
      if (request.method !== "GET") {
        if (Number(request.headers.get("content-length") || 0) > maxBody) throw new HttpError(413, "La solicitud es demasiado grande.");
        const raw = await request.text();
        if (raw.length > maxBody) throw new HttpError(413, "La solicitud es demasiado grande.");
        if (!raw.trim()) body = {};
        else { try { body = JSON.parse(raw); } catch (_) { throw new HttpError(400, "Cuerpo JSON no válido."); } }
      }
      const out = await fn({
        request, context, body,
        user: auth,
        params: request.params || {},
        query: request.query,
        today: todayLima(),
      });
      if (out && out.__status) return reply(out.__status, out.data);
      return reply(200, out);
    } catch (e) {
      const m = mapError(e);
      if (m) return reply(m.status, m.body);
      context.error("Error no controlado:", e && e.message);
      return reply(500, { error: "Ocurrió un error inesperado. Intenta de nuevo." });
    }
  };
}

module.exports = { route, created, mapError, reply };
