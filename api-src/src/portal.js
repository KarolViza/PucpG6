// Flujo del portal: CLIENTE cotiza -> sube documentos -> solicita; ASESOR aprueba o rechaza.
// Todo recibe q(sql, params) dentro de UNA transaccion (igual que repo.js). Los correos se envian
// DESPUES de confirmar la transaccion (ver notificar.js): aqui solo se devuelve que mensaje corresponde.
const { V, HttpError, assertValid } = require("./validate");
const { toISO, round2, dec, norm } = require("./util");
const { cambiarEstado, h } = require("./repo");
const { EMAIL_RE } = require("./mail");
const { one, nextId, audit, ensureFecha, leerCliente, insertCliente, MAX_MONTO } = h;

const DOC_TIPOS = ["DNI", "Sustento de ingresos", "Sustento de la vivienda", "Otro"];
const DOC_OBLIGATORIOS = ["DNI", "Sustento de ingresos"];

// Parametros del negocio (editables con variables de entorno).
const cfg = () => ({
  tasa: Number(process.env.TASA_ANUAL) > 0 ? Number(process.env.TASA_ANUAL) : 0.095, // TEA referencial
  maxFin: Number(process.env.MAX_FINANCIAMIENTO) > 0 ? Number(process.env.MAX_FINANCIAMIENTO) : 0.9,
  plazoMin: 60, plazoMax: 240,
  vigenciaDias: 30, respuestaDias: 7, maxCotDia: 10,
  maxDocs: 8, maxBytes: 3 * 1024 * 1024,
});

const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// Cuota mensual del sistema frances. tea = tasa efectiva anual (0.095 = 9.5 %).
function cuotaFrancesa(monto, tea, meses) {
  const r = Math.pow(1 + tea, 1 / 12) - 1;
  return round2((monto * r) / (1 - Math.pow(1 + r, -meses)));
}

async function estadoId(q, nombre) {
  const r = await q("SELECT ESTADO_CREDITO_ID, NOMBRE FROM G6.ESTADOS_CREDITO");
  const f = r.rows.find((x) => norm(x.NOMBRE) === norm(nombre));
  if (!f) throw new HttpError(500, `Falta el estado «${nombre}» en G6.ESTADOS_CREDITO.`);
  return Number(f.ESTADO_CREDITO_ID);
}

// Solicitud del portal (opcionalmente solo si es de ese correo).
async function cargar(q, cotId, email) {
  const id = Number(cotId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "No encontramos esa solicitud.");
  const s = await one(
    q,
    `SELECT s.COTIZACION_ID, s.EMAIL_CUENTA, s.CORREO_CONTACTO, s.TIPO_CREDITO_ID, s.PLAZO_MESES, s.TASA_ANUAL,
            s.CUOTA_ESTIMADA, s.FECHA_SOLICITUD, s.OPERACION_ID,
            c.FECHA_COTIZACION, c.MONTO_SOLICITADO, c.VALOR_VIVIENDA, cl.NOMBRE
     FROM G6.SOLICITUD_PORTAL s
     JOIN G6.COTIZACIONES c ON c.COTIZACION_ID = s.COTIZACION_ID
     JOIN G6.CLIENTE cl ON cl.CLIENTE_ID = c.CLIENTE_ID
     WHERE s.COTIZACION_ID = @id`,
    { id }
  );
  if (!s || (email && s.EMAIL_CUENTA !== email)) throw new HttpError(404, "No encontramos esa solicitud.");
  let estado = null;
  if (s.OPERACION_ID) {
    estado = (await one(q, "SELECT e.NOMBRE FROM G6.OPERACIONES o JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID WHERE o.OPERACION_ID = @o", { o: s.OPERACION_ID })).NOMBRE;
  }
  return { ...s, estado };
}
const docsEditables = (s) => !s.OPERACION_ID || norm(s.estado) === "en evaluacion";

function datosCorreo(s, extra) {
  return {
    correo: s.CORREO_CONTACTO, nombre: String(s.NOMBRE).split(" ")[0], cotizacion_id: Number(s.COTIZACION_ID),
    monto: Number(s.MONTO_SOLICITADO), valor: Number(s.VALOR_VIVIENDA), plazo: Number(s.PLAZO_MESES),
    tasa_anual: Number(s.TASA_ANUAL), cuota_estimada: Number(s.CUOTA_ESTIMADA), ...extra,
  };
}

// ---------------------------------------------------------------------------------------------
// 1) CLIENTE pide una cotizacion
// ---------------------------------------------------------------------------------------------
async function crearCotizacion(q, body, ctx) {
  const C = cfg();
  const campos = {};
  const root = new V(body, "", campos);
  const b = body && typeof body === "object" ? body : {};

  const correo = root.str("correo", { max: 200, re: EMAIL_RE, reMsg: "Escribe un correo válido." });
  const vv = new V(b.vivienda, "vivienda.", campos);
  const ubicacionId = vv.int("ubicacion_id", { min: 1 });
  const direccion = vv.str("direccion", { max: 250 });
  const referencia = vv.str("referencia", { max: 250, required: false });
  const valor = vv.money("valor_inmueble", { gt0: true, max: MAX_MONTO });
  const monto = root.money("monto_solicitado", { gt0: true, max: MAX_MONTO });
  const plazo = root.int("numero_cuotas", { min: C.plazoMin, max: C.plazoMax });
  const tipoId = root.int("tipo_credito_id", { min: 1 });
  if (monto !== null && valor !== null && monto > round2(valor * C.maxFin)) {
    root.err("monto_solicitado", `Se financia hasta el ${Math.round(C.maxFin * 100)} % del valor de la vivienda (máx. S/ ${round2(valor * C.maxFin).toLocaleString("en-US")}).`);
  }

  const cuenta = await one(q, "SELECT CLIENTE_ID FROM G6.CLIENTE_CUENTA WHERE EMAIL_CUENTA = @e", { e: ctx.email });
  let cliente = null;
  if (!cuenta) {
    if (b.cliente && typeof b.cliente === "object") cliente = leerCliente(new V(b.cliente, "cliente.", campos), ctx.today);
    else campos["cliente"] = "Completa tus datos personales.";
  }
  assertValid(root);

  const falta = {};
  if (!(await one(q, "SELECT 1 AS X FROM G6.TIPOS_CREDITO WHERE TIPO_CREDITO_ID = @id", { id: tipoId }))) falta["tipo_credito_id"] = "El tipo de crédito no existe.";
  if (!(await one(q, "SELECT 1 AS X FROM G6.UBICACION WHERE UBICACION_ID = @id", { id: ubicacionId }))) falta["vivienda.ubicacion_id"] = "El distrito no existe.";
  if (Object.keys(falta).length) throw new HttpError(400, "Revisa los campos marcados.", falta);

  const hoy = await one(
    q,
    `SELECT COUNT(*) AS N FROM G6.SOLICITUD_PORTAL s JOIN G6.COTIZACIONES c ON c.COTIZACION_ID = s.COTIZACION_ID
     WHERE s.EMAIL_CUENTA = @e AND c.FECHA_COTIZACION = @f`,
    { e: ctx.email, f: ctx.today }
  );
  if (Number(hoy.N) >= C.maxCotDia) throw new HttpError(429, `Llegaste al máximo de ${C.maxCotDia} cotizaciones por día. Intenta mañana.`);

  let clienteId, nombre, ingreso;
  if (cuenta) {
    clienteId = Number(cuenta.CLIENTE_ID);
    const c = await one(q, "SELECT NOMBRE, INGRESO FROM G6.CLIENTE WHERE CLIENTE_ID = @id", { id: clienteId });
    nombre = c.NOMBRE; ingreso = Number(c.INGRESO);
  } else {
    const dup = await one(q, "SELECT 1 AS X FROM G6.CLIENTE WITH (UPDLOCK, HOLDLOCK) WHERE TIPO_DOCUMENTO = @t AND DOC_IDENTIFICACION = @d", { t: cliente.tipo, d: cliente.doc });
    if (dup) throw new HttpError(409, "Ese documento ya está registrado con otra cuenta. Si es tuyo, comunícate con un asesor.", { "cliente.numero_documento": "Ya está registrado." });
    clienteId = await insertCliente(q, cliente, ctx, "cliente.");
    await q("INSERT INTO G6.CLIENTE_CUENTA (EMAIL_CUENTA, CLIENTE_ID) VALUES (@e, @c)", { e: ctx.email, c: clienteId });
    nombre = cliente.nombre; ingreso = cliente.ingreso;
  }

  const tvId = await nextId(q, "G6.TIPOS_VIVIENDA", "TIPO_VIVIENDA_ID");
  await q("INSERT INTO G6.TIPOS_VIVIENDA (TIPO_VIVIENDA_ID, UBICACION_ID, REFERENCIA, DIRECCION, VALOR_INMUEBLE) VALUES (@id, @u, @r, @d, @v)",
    { id: tvId, u: ubicacionId, r: referencia, d: direccion, v: dec(valor) });
  const cotId = await nextId(q, "G6.COTIZACIONES", "COTIZACION_ID");
  await q("INSERT INTO G6.COTIZACIONES (COTIZACION_ID, CLIENTE_ID, TIPO_VIVIENDA_ID, FECHA_COTIZACION, MONTO_SOLICITADO, VALOR_VIVIENDA) VALUES (@id, @c, @tv, @f, @m, @v)",
    { id: cotId, c: clienteId, tv: tvId, f: ctx.today, m: dec(monto), v: dec(valor) });

  const cuota = cuotaFrancesa(monto, C.tasa, plazo);
  await q(
    `INSERT INTO G6.SOLICITUD_PORTAL (COTIZACION_ID, EMAIL_CUENTA, CORREO_CONTACTO, TIPO_CREDITO_ID, PLAZO_MESES, TASA_ANUAL, CUOTA_ESTIMADA)
     VALUES (@id, @e, @co, @t, @p, @ta, @cu)`,
    { id: cotId, e: ctx.email, co: correo, t: tipoId, p: plazo, ta: C.tasa, cu: dec(cuota) }
  );
  await audit(q, ctx, "COTIZAR", "COTIZACION", cotId, `cliente=${clienteId}`);

  const distrito = (await one(q, "SELECT DISTRITO FROM G6.UBICACION WHERE UBICACION_ID = @id", { id: ubicacionId })).DISTRITO;
  const data = {
    cotizacion_id: cotId, valor, monto, cuota_inicial: round2(valor - monto), plazo, tasa_anual: C.tasa,
    cuota_estimada: cuota, relacion_cuota_ingreso: ingreso > 0 ? round2(cuota / ingreso) : null,
    vigencia_hasta: addDays(ctx.today, C.vigenciaDias), correo,
  };
  return { data, mail: { correo, nombre: String(nombre).split(" ")[0], distrito, ...data } };
}

// ---------------------------------------------------------------------------------------------
// 2) CLIENTE sube / quita documentos
// ---------------------------------------------------------------------------------------------
function detectar(buf) {
  if (buf.length > 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  return null;
}

async function subirDocumento(q, cotId, body, ctx) {
  const C = cfg();
  const s = await cargar(q, cotId, ctx.email);
  if (!docsEditables(s)) throw new HttpError(409, "Esta solicitud ya fue resuelta: no se pueden cambiar documentos.");
  const v = new V(body);
  const tipo = v.oneOf("tipo", DOC_TIPOS);
  const nombre0 = v.str("nombre_archivo", { max: 150 });
  const b64 = typeof (body && body.contenido_base64) === "string" ? body.contenido_base64 : null;
  if (!b64) v.err("contenido_base64", "Falta el archivo.");
  assertValid(v);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new HttpError(400, "El archivo no es válido.", { contenido_base64: "Archivo no válido." });
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0) throw new HttpError(400, "El archivo está vacío.", { contenido_base64: "Archivo vacío." });
  if (buf.length > C.maxBytes) throw new HttpError(413, `El archivo supera ${Math.round(C.maxBytes / 1048576)} MB.`, { contenido_base64: "Demasiado grande." });
  const tipoArchivo = detectar(buf); // se decide por el contenido real, no por lo que diga el navegador
  if (!tipoArchivo) throw new HttpError(400, "Solo se aceptan archivos PDF, JPG o PNG.", { contenido_base64: "Formato no permitido." });
  const cant = await one(q, "SELECT COUNT(*) AS N FROM G6.DOCUMENTO WHERE COTIZACION_ID = @c", { c: s.COTIZACION_ID });
  if (Number(cant.N) >= C.maxDocs) throw new HttpError(409, `Máximo ${C.maxDocs} documentos por solicitud.`);

  let nombre = nombre0.replace(/[\\/:*?"<>|]/g, "_");
  if (!/\.(pdf|jpe?g|png)$/i.test(nombre)) nombre += "." + tipoArchivo.ext;
  const id = await nextId(q, "G6.DOCUMENTO", "DOCUMENTO_ID");
  await q(
    `INSERT INTO G6.DOCUMENTO (DOCUMENTO_ID, COTIZACION_ID, TIPO, NOMBRE_ARCHIVO, MIME, TAMANIO, CONTENIDO)
     VALUES (@id, @c, @t, @n, @m, @z, @b)`,
    { id, c: s.COTIZACION_ID, t: tipo, n: nombre, m: tipoArchivo.mime, z: buf.length, b: buf }
  );
  await audit(q, ctx, "SUBIR_DOC", "DOCUMENTO", id, `cotizacion=${s.COTIZACION_ID}; ${tipo}`);
  return { documento_id: id, tipo, nombre_archivo: nombre, tamanio: buf.length };
}

async function borrarDocumento(q, docId, ctx) {
  const id = Number(docId);
  const d = Number.isInteger(id) && id > 0 ? await one(q, "SELECT COTIZACION_ID FROM G6.DOCUMENTO WHERE DOCUMENTO_ID = @id", { id }) : null;
  if (!d) throw new HttpError(404, "No encontramos ese documento.");
  const s = await cargar(q, d.COTIZACION_ID, ctx.email); // 404 si no es suyo
  if (!docsEditables(s)) throw new HttpError(409, "Esta solicitud ya fue resuelta: no se pueden cambiar documentos.");
  await q("DELETE FROM G6.DOCUMENTO WHERE DOCUMENTO_ID = @id", { id });
  await audit(q, ctx, "QUITAR_DOC", "DOCUMENTO", id, `cotizacion=${s.COTIZACION_ID}`);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// 3) CLIENTE confirma: "si deseo solicitar el credito" -> nace la OPERACION (En evaluacion)
// ---------------------------------------------------------------------------------------------
async function enviarSolicitud(q, cotId, ctx) {
  const C = cfg();
  const s = await cargar(q, cotId, ctx.email);
  if (s.OPERACION_ID) throw new HttpError(409, "Esta cotización ya fue solicitada.");
  if (ctx.today > addDays(toISO(s.FECHA_COTIZACION), C.vigenciaDias)) {
    throw new HttpError(409, `La cotización venció (vigencia de ${C.vigenciaDias} días). Genera una nueva.`);
  }
  const tipos = (await q("SELECT DISTINCT TIPO FROM G6.DOCUMENTO WHERE COTIZACION_ID = @c", { c: s.COTIZACION_ID })).rows.map((r) => r.TIPO);
  const faltan = DOC_OBLIGATORIOS.filter((t) => !tipos.includes(t));
  if (faltan.length) throw new HttpError(400, "Sube primero los documentos obligatorios: " + faltan.join(" y ") + ".", { documentos: "Faltan: " + faltan.join(", ") });

  const estId = await estadoId(q, "En evaluación");
  const monto = Number(s.MONTO_SOLICITADO), valor = Number(s.VALOR_VIVIENDA);
  const fechaId = await ensureFecha(q, ctx.today);
  const opId = await nextId(q, "G6.OPERACIONES", "OPERACION_ID");
  await q(
    `INSERT INTO G6.OPERACIONES (OPERACION_ID, COTIZACION_ID, TIPO_CREDITO_ID, ESTADO_CREDITO_ID, FECHA_ID, FECHA_OPERACION, MONTO_FINANCIADO, CUOTA_INICIAL, NUMERO_CUOTAS, MONTO_DESEMBOLSADO)
     VALUES (@id, @cot, @t, @e, @f, @fo, @mf, @ci, @nc, @md)`,
    { id: opId, cot: s.COTIZACION_ID, t: s.TIPO_CREDITO_ID, e: estId, f: fechaId, fo: ctx.today, mf: dec(monto), ci: dec(round2(valor - monto)), nc: s.PLAZO_MESES, md: dec(0) }
  );
  const r = await q("UPDATE G6.SOLICITUD_PORTAL SET FECHA_SOLICITUD = @f, OPERACION_ID = @o WHERE COTIZACION_ID = @c AND OPERACION_ID IS NULL",
    { f: ctx.today, o: opId, c: s.COTIZACION_ID });
  if (r.count !== 1) throw new HttpError(409, "Esta cotización ya fue solicitada.");
  await audit(q, ctx, "SOLICITAR", "OPERACION", opId, `cotizacion=${s.COTIZACION_ID}`);

  const limite = addDays(ctx.today, C.respuestaDias);
  const out = { operacion_id: opId, cotizacion_id: Number(s.COTIZACION_ID), fecha_solicitud: ctx.today, fecha_limite: limite };
  return { data: out, mail: datosCorreo(s, { fecha_solicitud: ctx.today, fecha_limite: limite }) };
}

// ---------------------------------------------------------------------------------------------
// 4) ASESOR aprueba o rechaza
// ---------------------------------------------------------------------------------------------
// Si la operacion nacio en el portal, guarda quien/cuando/por que y devuelve el correo a enviar.
async function registrarDecisionSiPortal(q, operacionId, estadoNuevo, motivo, ctx) {
  const e = norm(estadoNuevo);
  if (e !== "aprobado" && e !== "rechazado") return null;
  const f = await one(q, "SELECT COTIZACION_ID FROM G6.SOLICITUD_PORTAL WHERE OPERACION_ID = @o", { o: operacionId });
  if (!f) return null;
  await q("UPDATE G6.SOLICITUD_PORTAL SET MOTIVO_DECISION = @m, DECIDIDO_POR = @u, FECHA_DECISION = @f WHERE COTIZACION_ID = @c",
    { m: motivo || null, u: ctx.user, f: ctx.today, c: f.COTIZACION_ID });
  const s = await cargar(q, f.COTIZACION_ID, null);
  return { tipo: e, datos: datosCorreo(s, { motivo: motivo || null }) };
}

async function decidir(q, cotId, body, ctx) {
  const s = await cargar(q, cotId, null);
  if (!s.OPERACION_ID) throw new HttpError(409, "El cliente aún no confirma esta solicitud.");
  if (norm(s.estado) !== "en evaluacion") throw new HttpError(409, `La solicitud ya está en estado «${s.estado}».`);
  if (process.env.BLOQUEAR_AUTOAPROBACION === "true" && s.EMAIL_CUENTA === ctx.user) {
    throw new HttpError(403, "No puedes resolver una solicitud hecha con tu propia cuenta.");
  }
  const v = new V(body);
  const decision = v.oneOf("decision", ["Aprobado", "Rechazado"]);
  const motivo = v.str("motivo", { min: 5, max: 500, required: decision === "Rechazado" });
  assertValid(v);

  const nuevoId = await estadoId(q, decision);
  const r = await cambiarEstado(q, s.OPERACION_ID, { estado_credito_id: nuevoId }, ctx);
  const mail = await registrarDecisionSiPortal(q, s.OPERACION_ID, decision, motivo, ctx);
  if (motivo) await audit(q, ctx, "MOTIVO", "OPERACION", Number(s.OPERACION_ID), motivo.slice(0, 480));
  return { data: { cotizacion_id: Number(s.COTIZACION_ID), operacion_id: Number(s.OPERACION_ID), estado: r.estado }, mail };
}

module.exports = {
  crearCotizacion, subirDocumento, borrarDocumento, enviarSolicitud, decidir, registrarDecisionSiPortal,
  cargar, docsEditables, cuotaFrancesa, addDays, cfg, DOC_TIPOS, DOC_OBLIGATORIOS,
};
