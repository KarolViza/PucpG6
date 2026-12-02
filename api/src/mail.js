// Envio de correos con Azure Communication Services (Email). NUNCA lanza error: si el correo falla,
// el credito/cotizacion ya quedo guardado y se informa a la pagina con { enviado: false }.
// Cada intento queda en G6.CORREO_LOG.
let transport; // undefined = aun no resuelto; null = sin configurar

function resolverTransporte() {
  const cs = process.env.ACS_CONNECTION_STRING, from = process.env.MAIL_FROM;
  if (!cs || !from) return null;
  const { EmailClient } = require("@azure/communication-email");
  const client = new EmailClient(cs);
  return async ({ to, subject, text, html }) => {
    await client.beginSend({
      senderAddress: from,
      content: { subject, plainText: text, html },
      recipients: { to: [{ address: to }] },
    });
  };
}

let logger = async (entry) => {
  const { logCorreo } = require("./db");
  await logCorreo(entry);
};

// Para pruebas: inyectar transporte y registro.
function configure(o = {}) {
  if ("transport" in o) transport = o.transport;
  if (o.logger) logger = o.logger;
}

const EMAIL_RE = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/;

async function send({ to, subject, text, html, tipo, cotizacionId }) {
  let estado = "ENVIADO", error = null;
  try {
    if (!EMAIL_RE.test(String(to || "")) || String(to).length > 200) throw new Error("Correo de destino no válido.");
    if (transport === undefined) transport = resolverTransporte();
    if (!transport) { estado = "SIN_CONFIGURAR"; error = "Falta configurar ACS_CONNECTION_STRING y MAIL_FROM."; }
    else await transport({ to, subject, text, html });
  } catch (e) {
    estado = "ERROR"; error = String((e && e.message) || e).slice(0, 480);
  }
  try {
    await logger({ para: String(to || "").slice(0, 200), asunto: String(subject || "").slice(0, 200), tipo, cotizacionId: cotizacionId || null, estado, error });
  } catch (_) { /* el registro no debe romper el flujo */ }
  return { enviado: estado === "ENVIADO", estado, motivo: error };
}

module.exports = { send, configure, EMAIL_RE };
