// Lecturas del portal: lo que ve el CLIENTE (solo lo suyo) y la bandeja del ASESOR.
const { toISO, norm } = require("./util");
const { addDays, cfg, DOC_TIPOS, DOC_OBLIGATORIOS, docsEditables } = require("./portal");
const { HttpError } = require("./validate");
const r2 = (n) => Math.round(Number(n) * 100) / 100;

const docOut = (d) => ({ id: Number(d.DOCUMENTO_ID), tipo: d.TIPO, nombre: d.NOMBRE_ARCHIVO, tamanio: Number(d.TAMANIO) });

function estadoVisible(x, today, C) {
  if (x.ESTADO) return x.ESTADO;
  return today > addDays(toISO(x.FECHA_COTIZACION), C.vigenciaDias) ? "Cotización vencida" : "Cotizada";
}

const BASE = `
  SELECT s.COTIZACION_ID, s.CORREO_CONTACTO, s.PLAZO_MESES, s.TASA_ANUAL, s.CUOTA_ESTIMADA, s.FECHA_SOLICITUD,
         s.OPERACION_ID, s.MOTIVO_DECISION, s.FECHA_DECISION, s.EMAIL_CUENTA,
         c.FECHA_COTIZACION, c.MONTO_SOLICITADO, c.VALOR_VIVIENDA,
         tv.DIRECCION AS VIV_DIRECCION, u.DISTRITO, tc.NOMBRE_CREDITO, e.NOMBRE AS ESTADO,
         cl.NOMBRE, cl.APELLIDO_PATERNO, cl.APELLIDO_MATERNO, cl.TIPO_DOCUMENTO, cl.DOC_IDENTIFICACION, cl.INGRESO
  FROM G6.SOLICITUD_PORTAL s
  JOIN G6.COTIZACIONES c ON c.COTIZACION_ID = s.COTIZACION_ID
  JOIN G6.CLIENTE cl ON cl.CLIENTE_ID = c.CLIENTE_ID
  JOIN G6.TIPOS_VIVIENDA tv ON tv.TIPO_VIVIENDA_ID = c.TIPO_VIVIENDA_ID
  JOIN G6.UBICACION u ON u.UBICACION_ID = tv.UBICACION_ID
  JOIN G6.TIPOS_CREDITO tc ON tc.TIPO_CREDITO_ID = s.TIPO_CREDITO_ID
  LEFT JOIN G6.OPERACIONES o ON o.OPERACION_ID = s.OPERACION_ID
  LEFT JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID`;

function base(x, today, C, docs) {
  const estado = estadoVisible(x, today, C);
  const limite = x.FECHA_SOLICITUD ? addDays(toISO(x.FECHA_SOLICITUD), C.respuestaDias) : null;
  const tipos = docs.map((d) => d.tipo);
  return {
    cotizacion_id: Number(x.COTIZACION_ID), estado,
    fecha_cotizacion: toISO(x.FECHA_COTIZACION),
    vigencia_hasta: addDays(toISO(x.FECHA_COTIZACION), C.vigenciaDias),
    distrito: x.DISTRITO, direccion: x.VIV_DIRECCION, tipo_credito: x.NOMBRE_CREDITO,
    valor: r2(x.VALOR_VIVIENDA), monto: r2(x.MONTO_SOLICITADO), plazo: Number(x.PLAZO_MESES),
    tasa_anual: Number(x.TASA_ANUAL), cuota_estimada: r2(x.CUOTA_ESTIMADA), correo: x.CORREO_CONTACTO,
    fecha_solicitud: x.FECHA_SOLICITUD ? toISO(x.FECHA_SOLICITUD) : null, fecha_limite: limite,
    dias_restantes: limite ? Math.round((Date.parse(limite) - Date.parse(today)) / 86400000) : null,
    fecha_decision: x.FECHA_DECISION ? toISO(x.FECHA_DECISION) : null, motivo: x.MOTIVO_DECISION || null,
    documentos: docs,
    faltan_documentos: DOC_OBLIGATORIOS.filter((t) => !tipos.includes(t)),
  };
}

// ---- CLIENTE ----
async function misSolicitudes(run, email, today) {
  const C = cfg();
  const [perfil, rows, docs] = await Promise.all([
    run(`SELECT cl.NOMBRE, cl.APELLIDO_PATERNO, cl.APELLIDO_MATERNO, cl.INGRESO
         FROM G6.CLIENTE_CUENTA a JOIN G6.CLIENTE cl ON cl.CLIENTE_ID = a.CLIENTE_ID WHERE a.EMAIL_CUENTA = @e`, { e: email }),
    run(BASE + " WHERE s.EMAIL_CUENTA = @e ORDER BY s.COTIZACION_ID DESC", { e: email }),
    run(`SELECT d.DOCUMENTO_ID, d.COTIZACION_ID, d.TIPO, d.NOMBRE_ARCHIVO, d.TAMANIO
         FROM G6.DOCUMENTO d JOIN G6.SOLICITUD_PORTAL s ON s.COTIZACION_ID = d.COTIZACION_ID
         WHERE s.EMAIL_CUENTA = @e ORDER BY d.DOCUMENTO_ID`, { e: email }),
  ]);
  const p = perfil[0];
  return {
    perfil: p ? { nombre: `${p.NOMBRE} ${p.APELLIDO_PATERNO} ${p.APELLIDO_MATERNO}`, ingreso: r2(p.INGRESO) } : null,
    solicitudes: rows.map((x) => {
      const d = docs.filter((k) => Number(k.COTIZACION_ID) === Number(x.COTIZACION_ID)).map(docOut);
      const b = base(x, today, C, d);
      const editables = docsEditables({ OPERACION_ID: x.OPERACION_ID, estado: x.ESTADO });
      const vencida = b.estado === "Cotización vencida";
      return {
        ...b,
        puede_subir_docs: editables && !vencida,
        puede_solicitar: !x.OPERACION_ID && !vencida,
        relacion_cuota_ingreso: p && Number(p.INGRESO) > 0 ? r2(Number(x.CUOTA_ESTIMADA) / Number(p.INGRESO)) : null,
      };
    }),
    config: {
      tasa_anual: C.tasa, max_financiamiento: C.maxFin, plazo_min: C.plazoMin, plazo_max: C.plazoMax,
      vigencia_dias: C.vigenciaDias, respuesta_dias: C.respuestaDias, max_mb: Math.round(C.maxBytes / 1048576),
      doc_tipos: DOC_TIPOS, doc_obligatorios: DOC_OBLIGATORIOS,
    },
  };
}

// ---- ASESOR ----
async function bandeja(run, ver, today) {
  const C = cfg();
  const soloPend = ver !== "todas";
  const rows = await run(
    BASE.replace("SELECT s.", "SELECT TOP 100 s.") +
      ` WHERE s.OPERACION_ID IS NOT NULL ${soloPend ? "AND e.NOMBRE = N'En evaluación'" : ""}
        ORDER BY ${soloPend ? "s.FECHA_SOLICITUD ASC, s.COTIZACION_ID ASC" : "s.COTIZACION_ID DESC"}`
  );
  const ids = rows.map((x) => Number(x.COTIZACION_ID));
  const docs = ids.length
    ? await run(`SELECT DOCUMENTO_ID, COTIZACION_ID, TIPO, NOMBRE_ARCHIVO, TAMANIO FROM G6.DOCUMENTO
                 WHERE COTIZACION_ID IN (${ids.map((_, i) => "@i" + i).join(",")}) ORDER BY DOCUMENTO_ID`,
        Object.fromEntries(ids.map((v, i) => ["i" + i, v])))
    : [];
  return {
    solicitudes: rows.map((x) => {
      const d = docs.filter((k) => Number(k.COTIZACION_ID) === Number(x.COTIZACION_ID)).map(docOut);
      return {
        ...base(x, today, C, d),
        cliente: `${x.NOMBRE} ${x.APELLIDO_PATERNO} ${x.APELLIDO_MATERNO}`,
        documento: `${x.TIPO_DOCUMENTO} ${x.DOC_IDENTIFICACION}`,
        ingreso: r2(x.INGRESO),
        relacion_cuota_ingreso: Number(x.INGRESO) > 0 ? r2(Number(x.CUOTA_ESTIMADA) / Number(x.INGRESO)) : null,
        puede_decidir: norm(x.ESTADO) === "en evaluacion",
      };
    }),
  };
}

// ---- Descarga de un documento (dueño o asesor) ----
async function documento(run, id, email, esAsesor) {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(404, "No encontramos ese documento.");
  const r = await run(
    `SELECT d.NOMBRE_ARCHIVO, d.MIME, d.CONTENIDO, s.EMAIL_CUENTA FROM G6.DOCUMENTO d
     JOIN G6.SOLICITUD_PORTAL s ON s.COTIZACION_ID = d.COTIZACION_ID WHERE d.DOCUMENTO_ID = @id`, { id: n });
  const d = r[0];
  if (!d || (!esAsesor && d.EMAIL_CUENTA !== email)) throw new HttpError(404, "No encontramos ese documento.");
  return { nombre: d.NOMBRE_ARCHIVO, mime: d.MIME, contenido_base64: Buffer.from(d.CONTENIDO).toString("base64") };
}

// ---- Indicadores del portal para el gerente ----
async function indicadoresPortal(run, today) {
  const C = cfg();
  const r = await run(
    `SELECT COUNT(*) AS N, MIN(s.FECHA_SOLICITUD) AS MAS_ANTIGUA FROM G6.SOLICITUD_PORTAL s
     JOIN G6.OPERACIONES o ON o.OPERACION_ID = s.OPERACION_ID
     JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID WHERE e.NOMBRE = N'En evaluación'`);
  const lim = r[0].MAS_ANTIGUA ? addDays(toISO(r[0].MAS_ANTIGUA), C.respuestaDias) : null;
  const cot = await run("SELECT COUNT(*) AS N FROM G6.SOLICITUD_PORTAL");
  const sol = await run("SELECT COUNT(*) AS N FROM G6.SOLICITUD_PORTAL WHERE OPERACION_ID IS NOT NULL");
  return {
    cotizaciones: Number(cot[0].N), solicitudes: Number(sol[0].N), en_evaluacion: Number(r[0].N),
    mas_urgente_dias: lim ? Math.round((Date.parse(lim) - Date.parse(today)) / 86400000) : null,
  };
}

module.exports = { misSolicitudes, bandeja, documento, indicadoresPortal };
