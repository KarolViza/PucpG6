// Escrituras sobre el esquema G6. Todo recibe q(sql, params) -> { rows, count } dentro de UNA transaccion.
// Los ids no son IDENTITY en tu esquema: se calcula MAX+1 con bloqueo (UPDLOCK, HOLDLOCK) para evitar duplicados.
// Todas las consultas usan parametros (@x): nunca se concatenan datos del usuario en el SQL.
const { V, HttpError, assertValid } = require("./validate");
const { toISO, round2, dec } = require("./util");
const { puedeIrA, esDesembolsado } = require("./reglas");

const MERCADO = "G6.MERCADO_MIVIVIENDA_LIMA_TICKET_250K_MENSUAL";
const NOMBRE_RE = /^[\p{L}][\p{L}\s'.-]*$/u;
const NOMBRE_MSG = "Solo letras, espacios, punto, apóstrofe y guion.";
const MAX_MONTO = 100_000_000;

const one = async (q, text, params) => (await q(text, params)).rows[0] || null;

async function nextId(q, table, col) {
  const r = await one(q, `SELECT ISNULL(MAX(${col}), 0) + 1 AS ID FROM ${table} WITH (UPDLOCK, HOLDLOCK)`);
  return Number(r.ID);
}

async function audit(q, ctx, accion, entidad, entidadId, detalle) {
  await q(
    "INSERT INTO G6.AUDITORIA (USUARIO, ACCION, ENTIDAD, ENTIDAD_ID, DETALLE) VALUES (@u, @a, @e, @id, @d)",
    { u: ctx.user, a: accion, e: entidad, id: entidadId, d: detalle || null }
  );
}

// ---- FECHA (un registro por mes) ----------------------------------------------------------
async function findFecha(q, iso) {
  const [y, m] = iso.split("-").map(Number);
  const r = await one(q, "SELECT FECHA_ID FROM G6.FECHA WITH (UPDLOCK, HOLDLOCK) WHERE ANIO = @y AND MES = @m", { y, m });
  return r ? Number(r.FECHA_ID) : null;
}
async function ensureFecha(q, iso) {
  const found = await findFecha(q, iso);
  if (found) return found;
  const [y, m] = iso.split("-").map(Number);
  const id = await nextId(q, "G6.FECHA", "FECHA_ID");
  await q("INSERT INTO G6.FECHA (FECHA_ID, FECHA_INICIO, MES, ANIO) VALUES (@id, @ini, @m, @y)", {
    id, ini: `${y}-${String(m).padStart(2, "0")}-01`, m, y,
  });
  return id;
}

// ---- Mercado del mes: Interbank no puede superar al mercado ---------------------------------
async function resumenMes(q, fechaId) {
  const mer = await one(q, `SELECT CANTIDAD_CREDITOS, MONTO_FINANCIADO_TOTAL FROM ${MERCADO} WHERE FECHA_ID = @f`, { f: fechaId });
  const ibk = await one(
    q,
    `SELECT COUNT(*) AS N, ISNULL(SUM(o.MONTO_DESEMBOLSADO), 0) AS MONTO
     FROM G6.OPERACIONES o JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
     WHERE o.FECHA_ID = @f AND e.NOMBRE = N'Desembolsado'`,
    { f: fechaId }
  );
  return {
    mercado: mer ? { cantidad: Number(mer.CANTIDAD_CREDITOS), monto: Number(mer.MONTO_FINANCIADO_TOTAL) } : null,
    ibkN: Number(ibk.N), ibkMonto: Number(ibk.MONTO),
  };
}

// Si el mes ya tiene mercado, un desembolso nuevo no puede dejar a Interbank por encima.
async function chequearDesembolso(q, fechaId, monto, campo) {
  if (!fechaId) return { sinMercado: true };
  const r = await resumenMes(q, fechaId);
  if (!r.mercado) return { sinMercado: true };
  if (r.ibkN + 1 > r.mercado.cantidad || r.ibkMonto + monto > r.mercado.monto) {
    throw new HttpError(409, "Este desembolso dejaría a Interbank por encima del mercado registrado para ese mes. Actualiza primero el dato de mercado.", { [campo]: "Supera el mercado del mes." });
  }
  return { sinMercado: false };
}

// ---- Cliente ------------------------------------------------------------------------------
function leerCliente(v, today) {
  const tipo = v.oneOf("tipo_documento", ["DNI", "CE"]);
  let doc = null;
  if (tipo === "DNI") doc = v.str("numero_documento", { min: 8, max: 8, re: /^\d{8}$/, reMsg: "El DNI tiene 8 dígitos." });
  else if (tipo === "CE") doc = v.str("numero_documento", { min: 9, max: 12, re: /^[A-Za-z0-9]{9,12}$/, reMsg: "El CE tiene entre 9 y 12 letras o números.", upper: true });
  else v.str("numero_documento", { max: 20 });
  const nombre = v.str("nombre", { re: NOMBRE_RE, reMsg: NOMBRE_MSG });
  const ap = v.str("apellido_paterno", { re: NOMBRE_RE, reMsg: NOMBRE_MSG });
  const am = v.str("apellido_materno", { re: NOMBRE_RE, reMsg: NOMBRE_MSG });
  const yearsAgo = (n) => `${Number(today.slice(0, 4)) - n}${today.slice(4)}`;
  const fnac = v.date("fecha_nacimiento", {
    min: yearsAgo(100), max: yearsAgo(18),
    minMsg: "Fecha de nacimiento no válida.", maxMsg: "El cliente debe ser mayor de edad (18 años).",
  });
  const direccion = v.str("direccion", { max: 250 });
  const ingreso = v.money("ingreso", { min: 0, max: 10_000_000 });
  return { tipo, doc, nombre, ap, am, fnac, direccion, ingreso };
}

async function insertCliente(q, c, ctx, prefix) {
  const dup = await one(
    q,
    "SELECT CLIENTE_ID FROM G6.CLIENTE WITH (UPDLOCK, HOLDLOCK) WHERE TIPO_DOCUMENTO = @t AND DOC_IDENTIFICACION = @d",
    { t: c.tipo, d: c.doc }
  );
  if (dup) {
    throw new HttpError(409, "Ya existe un cliente con ese documento. Búscalo en «Cliente existente».", { [prefix + "numero_documento"]: "Ya está registrado." });
  }
  const id = await nextId(q, "G6.CLIENTE", "CLIENTE_ID");
  await q(
    `INSERT INTO G6.CLIENTE (CLIENTE_ID, NOMBRE, APELLIDO_PATERNO, APELLIDO_MATERNO, FECHA_NACIMIENTO, DIRECCION, INGRESO, TIPO_DOCUMENTO, DOC_IDENTIFICACION)
     VALUES (@id, @n, @ap, @am, @fn, @dir, @ing, @t, @d)`,
    { id, n: c.nombre, ap: c.ap, am: c.am, fn: c.fnac, dir: c.direccion, ing: dec(c.ingreso), t: c.tipo, d: c.doc }
  );
  return id;
}

async function crearCliente(q, body, ctx) {
  const v = new V(body);
  const c = leerCliente(v, ctx.today);
  assertValid(v);
  const id = await insertCliente(q, c, ctx, "");
  await audit(q, ctx, "CREAR", "CLIENTE", id, null);
  return { cliente_id: id };
}

// ---- Credito completo: cliente (nuevo o existente) + vivienda + cotizacion + operacion ----------
async function crearCredito(q, body, ctx) {
  const campos = {};
  const root = new V(body, "", campos);
  const b = body && typeof body === "object" ? body : {};

  let clienteId = null, cliente = null;
  if (b.cliente_id !== undefined && b.cliente_id !== null) {
    clienteId = root.int("cliente_id", { min: 1 });
  } else if (b.cliente && typeof b.cliente === "object") {
    cliente = leerCliente(new V(b.cliente, "cliente.", campos), ctx.today);
  } else {
    campos["cliente"] = "Elige un cliente existente o registra uno nuevo.";
  }

  const vv = new V(b.vivienda, "vivienda.", campos);
  const ubicacionId = vv.int("ubicacion_id", { min: 1 });
  const vDireccion = vv.str("direccion", { max: 250 });
  const vRef = vv.str("referencia", { max: 250, required: false });
  const valor = vv.money("valor_inmueble", { gt0: true, max: MAX_MONTO });

  const cz = new V(b.cotizacion, "cotizacion.", campos);
  const fCot = cz.date("fecha_cotizacion", { max: ctx.today, maxMsg: "No puede ser una fecha futura." });
  const monto = cz.money("monto_solicitado", { gt0: true, max: MAX_MONTO });
  if (monto !== null && valor !== null && monto > valor) cz.err("monto_solicitado", "No puede ser mayor al valor de la vivienda.");

  const op = new V(b.operacion, "operacion.", campos);
  const tipoId = op.int("tipo_credito_id", { min: 1 });
  const estadoId = op.int("estado_credito_id", { min: 1 });
  const fOp = op.date("fecha_operacion", {
    min: fCot || undefined, max: ctx.today,
    minMsg: "No puede ser anterior a la fecha de cotización.", maxMsg: "No puede ser una fecha futura.",
  });
  const cuotas = op.int("numero_cuotas", { min: 12, max: 360 });
  assertValid(root);

  // Referencias que deben existir
  const falta = {};
  const estado = await one(q, "SELECT NOMBRE FROM G6.ESTADOS_CREDITO WHERE ESTADO_CREDITO_ID = @id", { id: estadoId });
  if (!estado) falta["operacion.estado_credito_id"] = "El estado no existe.";
  if (!(await one(q, "SELECT 1 AS X FROM G6.TIPOS_CREDITO WHERE TIPO_CREDITO_ID = @id", { id: tipoId }))) falta["operacion.tipo_credito_id"] = "El tipo de crédito no existe.";
  if (!(await one(q, "SELECT 1 AS X FROM G6.UBICACION WHERE UBICACION_ID = @id", { id: ubicacionId }))) falta["vivienda.ubicacion_id"] = "El distrito no existe.";
  if (clienteId && !(await one(q, "SELECT 1 AS X FROM G6.CLIENTE WHERE CLIENTE_ID = @id", { id: clienteId }))) falta["cliente_id"] = "El cliente no existe.";
  if (Object.keys(falta).length) throw new HttpError(400, "Revisa los campos marcados.", falta);

  const desembolsado = esDesembolsado(estado.NOMBRE);
  const advertencias = [];
  if (desembolsado) {
    const chk = await chequearDesembolso(q, await findFecha(q, fOp), monto, "operacion.estado_credito_id");
    if (chk.sinMercado) advertencias.push(`El mes ${fOp.slice(5, 7)}/${fOp.slice(0, 4)} no tiene dato de mercado: este crédito no aparecerá en el gráfico de participación hasta que lo registres en «Mercado del mes».`);
  }

  // Inserciones (todo o nada)
  if (!clienteId) clienteId = await insertCliente(q, cliente, ctx, "cliente.");
  const tvId = await nextId(q, "G6.TIPOS_VIVIENDA", "TIPO_VIVIENDA_ID");
  await q(
    "INSERT INTO G6.TIPOS_VIVIENDA (TIPO_VIVIENDA_ID, UBICACION_ID, REFERENCIA, DIRECCION, VALOR_INMUEBLE) VALUES (@id, @u, @r, @d, @v)",
    { id: tvId, u: ubicacionId, r: vRef, d: vDireccion, v: dec(valor) }
  );
  const cotId = await nextId(q, "G6.COTIZACIONES", "COTIZACION_ID");
  await q(
    "INSERT INTO G6.COTIZACIONES (COTIZACION_ID, CLIENTE_ID, TIPO_VIVIENDA_ID, FECHA_COTIZACION, MONTO_SOLICITADO, VALOR_VIVIENDA) VALUES (@id, @c, @tv, @f, @m, @v)",
    { id: cotId, c: clienteId, tv: tvId, f: fCot, m: dec(monto), v: dec(valor) }
  );
  const fechaId = await ensureFecha(q, fOp);
  const opId = await nextId(q, "G6.OPERACIONES", "OPERACION_ID");
  await q(
    `INSERT INTO G6.OPERACIONES (OPERACION_ID, COTIZACION_ID, TIPO_CREDITO_ID, ESTADO_CREDITO_ID, FECHA_ID, FECHA_OPERACION, MONTO_FINANCIADO, CUOTA_INICIAL, NUMERO_CUOTAS, MONTO_DESEMBOLSADO)
     VALUES (@id, @cot, @t, @e, @f, @fo, @mf, @ci, @nc, @md)`,
    {
      id: opId, cot: cotId, t: tipoId, e: estadoId, f: fechaId, fo: fOp,
      mf: dec(monto), ci: dec(round2(valor - monto)), nc: cuotas, md: dec(desembolsado ? monto : 0),
    }
  );
  await audit(q, ctx, "CREAR", "OPERACION", opId, `cliente=${clienteId}; vivienda=${tvId}; cotizacion=${cotId}`);
  return { operacion_id: opId, cotizacion_id: cotId, tipo_vivienda_id: tvId, cliente_id: clienteId, advertencias };
}

// ---- Cambiar estado de una operacion ------------------------------------------------------------
async function cambiarEstado(q, operacionId, body, ctx) {
  const id = Number(operacionId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "Operación no válida.");
  const v = new V(body);
  const nuevoId = v.int("estado_credito_id", { min: 1 });
  assertValid(v);

  const op = await one(
    q,
    `SELECT o.ESTADO_CREDITO_ID, e.NOMBRE AS ESTADO, o.FECHA_OPERACION, o.MONTO_FINANCIADO
     FROM G6.OPERACIONES o WITH (UPDLOCK, ROWLOCK)
     JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
     WHERE o.OPERACION_ID = @id`,
    { id }
  );
  if (!op) throw new HttpError(404, "La operación no existe.");
  const nuevo = await one(q, "SELECT NOMBRE FROM G6.ESTADOS_CREDITO WHERE ESTADO_CREDITO_ID = @id", { id: nuevoId });
  if (!nuevo) throw new HttpError(400, "El estado no existe.", { estado_credito_id: "No existe." });
  if (!puedeIrA(op.ESTADO, nuevo.NOMBRE)) {
    throw new HttpError(409, `No se puede pasar de «${op.ESTADO}» a «${nuevo.NOMBRE}».`, { estado_credito_id: "Cambio no permitido." });
  }

  const actual = Number(op.ESTADO_CREDITO_ID);
  const monto = Number(op.MONTO_FINANCIADO);
  let res;
  const advertencias = [];
  if (esDesembolsado(nuevo.NOMBRE)) {
    // El desembolso se cuenta en el mes de la fecha de desembolso.
    const fd = new V(body);
    const fecha = fd.date("fecha_desembolso", {
      min: toISO(op.FECHA_OPERACION), max: ctx.today,
      minMsg: "No puede ser anterior a la fecha de la operación.", maxMsg: "No puede ser una fecha futura.",
    });
    assertValid(fd);
    const chk = await chequearDesembolso(q, await findFecha(q, fecha), monto, "fecha_desembolso");
    if (chk.sinMercado) advertencias.push(`El mes ${fecha.slice(5, 7)}/${fecha.slice(0, 4)} no tiene dato de mercado: no aparecerá en el gráfico de participación hasta registrarlo en «Mercado del mes».`);
    const fechaId = await ensureFecha(q, fecha);
    res = await q(
      `UPDATE G6.OPERACIONES SET ESTADO_CREDITO_ID = @n, FECHA_ID = @f, FECHA_OPERACION = @fo, MONTO_DESEMBOLSADO = @md
       WHERE OPERACION_ID = @id AND ESTADO_CREDITO_ID = @a`,
      { n: nuevoId, f: fechaId, fo: fecha, md: dec(monto), id, a: actual }
    );
  } else {
    res = await q(
      "UPDATE G6.OPERACIONES SET ESTADO_CREDITO_ID = @n, MONTO_DESEMBOLSADO = 0 WHERE OPERACION_ID = @id AND ESTADO_CREDITO_ID = @a",
      { n: nuevoId, id, a: actual }
    );
  }
  if (res.count !== 1) throw new HttpError(409, "Otro usuario cambió esta operación. Actualiza la lista e intenta de nuevo.");
  await audit(q, ctx, "CAMBIAR_ESTADO", "OPERACION", id, `${op.ESTADO} -> ${nuevo.NOMBRE}`);
  return { operacion_id: id, estado: nuevo.NOMBRE, advertencias };
}

// ---- Mercado mensual (denominador del indicador) -----------------------------------------------
async function guardarMercado(q, body, ctx) {
  const v = new V(body);
  const anio = v.int("anio", { min: 2000, max: 2100 });
  const mes = v.int("mes", { min: 1, max: 12 });
  const cantidad = v.int("cantidad_creditos", { min: 1, max: 10_000_000 });
  const monto = v.money("monto_financiado_total", { gt0: true, max: 1e12 });
  assertValid(v);
  const ym = `${anio}-${String(mes).padStart(2, "0")}`;
  if (ym > ctx.today.slice(0, 7)) throw new HttpError(400, "No se puede registrar el mercado de un mes futuro.", { mes: "Mes futuro." });

  const fechaId = await ensureFecha(q, ym + "-01");
  const r = await resumenMes(q, fechaId);
  if (cantidad < r.ibkN || monto < r.ibkMonto) {
    throw new HttpError(409, `El mercado no puede ser menor a lo desembolsado por Interbank ese mes (${r.ibkN} créditos, S/ ${r.ibkMonto.toLocaleString("en-US")}).`, { cantidad_creditos: "Menor a lo de Interbank." });
  }
  let accion;
  if (r.mercado) {
    await q(`UPDATE ${MERCADO} SET CANTIDAD_CREDITOS = @c, MONTO_FINANCIADO_TOTAL = @m WHERE FECHA_ID = @f`, { c: cantidad, m: dec(monto), f: fechaId });
    accion = "actualizado";
  } else {
    const id = await nextId(q, MERCADO, "MERCADO_ID");
    await q(`INSERT INTO ${MERCADO} (MERCADO_ID, FECHA_ID, CANTIDAD_CREDITOS, MONTO_FINANCIADO_TOTAL) VALUES (@id, @f, @c, @m)`, { id, f: fechaId, c: cantidad, m: dec(monto) });
    accion = "creado";
  }
  await audit(q, ctx, accion === "creado" ? "CREAR" : "ACTUALIZAR", "MERCADO", fechaId, ym);
  return { fecha_id: fechaId, accion };
}

module.exports = {
  crearCliente, crearCredito, cambiarEstado, guardarMercado,
  h: { one, nextId, audit, ensureFecha, findFecha, leerCliente, insertCliente, MAX_MONTO },
};
