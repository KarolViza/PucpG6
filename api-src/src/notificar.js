// Arma y envia el correo de cada hito. Nunca lanza error (ver mail.js).
const mail = require("./mail");
const T = require("./plantillas");

const PLANTILLA = {
  cotizacion: T.cotizacion,
  solicitud: T.solicitudRecibida,
  aprobado: T.aprobado,
  rechazado: T.rechazado,
};

async function notificar(tipo, d) {
  if (!d) return { enviado: false, estado: "OMITIDO", motivo: null };
  try {
    const m = PLANTILLA[tipo](d);
    return await mail.send({ to: d.correo, ...m, tipo, cotizacionId: d.cotizacion_id });
  } catch (e) {
    return { enviado: false, estado: "ERROR", motivo: String(e && e.message) };
  }
}
module.exports = { notificar };
