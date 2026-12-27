// Reportes del GERENTE con filtros (periodo, departamento, distrito, estado). Solo lectura, sin datos personales.
// Todos los filtros viajan como PARAMETROS (nunca se concatenan en el SQL).
const { toISO, round2 } = require("./util");
const { HttpError } = require("./validate");

const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const MERCADO = "G6.MERCADO_MIVIVIENDA_LIMA_TICKET_250K_MENSUAL";
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function fechaValida(s) {
  const m = ISO.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// query: URLSearchParams (Azure) -> filtros validados
function parseFiltros(query) {
  const get = (k) => {
    const v = query && typeof query.get === "function" ? query.get(k) : null;
    return v ? String(v).trim() : "";
  };
  const f = {
    desde: get("desde"), hasta: get("hasta"),
    departamento: get("departamento"), distrito: get("distrito"), estado: get("estado"),
  };
  const campos = {};
  for (const k of ["desde", "hasta"]) if (f[k] && !fechaValida(f[k])) campos[k] = "Fecha no válida.";
  for (const k of ["departamento", "distrito", "estado"]) {
    if (f[k].length > 80 || /[\u0000-\u001F\u007F]/.test(f[k])) campos[k] = "Valor no válido.";
  }
  if (!campos.desde && !campos.hasta && f.desde && f.hasta && f.desde > f.hasta) {
    campos.hasta = "La fecha final no puede ser anterior a la inicial.";
  }
  if (Object.keys(campos).length) throw new HttpError(400, "Revisa los filtros.", campos);
  return f;
}

// Operaciones que cumplen los filtros. sinEstado: ignora el filtro de estado (para ver el reparto por estado).
function opsWhere(f, { sinEstado = false } = {}) {
  const w = [], p = {};
  if (f.desde) { w.push("o.FECHA_OPERACION >= @desde"); p.desde = f.desde; }
  if (f.hasta) { w.push("o.FECHA_OPERACION <= @hasta"); p.hasta = f.hasta; }
  if (f.departamento) { w.push("u.DEPARTAMENTO = @dep"); p.dep = f.departamento; }
  if (f.distrito) { w.push("u.DISTRITO = @dis"); p.dis = f.distrito; }
  if (f.estado && !sinEstado) { w.push("e.NOMBRE = @est"); p.est = f.estado; }
  return { where: w.length ? "WHERE " + w.join(" AND ") : "", p };
}

const OPS_FROM = `
    FROM G6.OPERACIONES o
    JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
    JOIN G6.TIPOS_CREDITO t ON t.TIPO_CREDITO_ID = o.TIPO_CREDITO_ID
    JOIN G6.COTIZACIONES c ON c.COTIZACION_ID = o.COTIZACION_ID
    JOIN G6.TIPOS_VIVIENDA tv ON tv.TIPO_VIVIENDA_ID = c.TIPO_VIVIENDA_ID
    JOIN G6.UBICACION u ON u.UBICACION_ID = tv.UBICACION_ID`;

function semaforo(pct) {
  return pct >= 15 ? "Verde" : pct >= 10 ? "Amarillo" : "Rojo";
}

// Mercado + Interbank por mes. Solo depende del PERIODO: el mercado se publica por mes para todo Lima
// (no por distrito ni por estado), asi que dividir Interbank por distrito contra ese total no tendria sentido.
async function mercadoMeses(run, f) {
  const w = [], p = {};
  if (f.desde) { w.push("f.FECHA_INICIO >= @mdesde"); p.mdesde = f.desde.slice(0, 7) + "-01"; }
  if (f.hasta) { w.push("f.FECHA_INICIO <= @hasta"); p.hasta = f.hasta; }
  const rows = await run(`
    SELECT f.FECHA_ID, f.MES, f.ANIO,
           ISNULL(ib.CREDITOS, 0)   AS IBK,
           ISNULL(ib.MONTO, 0)      AS MONTO_IBK,
           m.CANTIDAD_CREDITOS      AS MERCADO,
           m.MONTO_FINANCIADO_TOTAL AS MONTO_MERCADO
    FROM G6.FECHA f
    JOIN ${MERCADO} m ON m.FECHA_ID = f.FECHA_ID
    LEFT JOIN (SELECT o.FECHA_ID, COUNT(*) AS CREDITOS, SUM(o.MONTO_DESEMBOLSADO) AS MONTO
               FROM G6.OPERACIONES o
               JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
               WHERE e.NOMBRE = N'Desembolsado'
               GROUP BY o.FECHA_ID) ib ON ib.FECHA_ID = f.FECHA_ID
    ${w.length ? "WHERE " + w.join(" AND ") : ""}
    ORDER BY f.ANIO, f.MES`, p);
  return rows.map((x) => {
    const pc = Number(x.MERCADO) ? (100 * Number(x.IBK)) / Number(x.MERCADO) : 0;
    const pm = Number(x.MONTO_MERCADO) ? (100 * Number(x.MONTO_IBK)) / Number(x.MONTO_MERCADO) : 0;
    return {
      fecha_id: Number(x.FECHA_ID), label: MESES[x.MES - 1] + " " + x.ANIO, anio: Number(x.ANIO), mes: Number(x.MES),
      ibk: Number(x.IBK), mercado: Number(x.MERCADO),
      monto_ibk: round2(x.MONTO_IBK), monto_mercado: round2(x.MONTO_MERCADO),
      pct_cant: round2(pc), pct_monto: round2(pm), semaforo: semaforo(pc),
    };
  });
}

async function opciones(run) {
  const [deps, dist, estados, rango] = await Promise.all([
    run("SELECT DISTINCT DEPARTAMENTO FROM G6.UBICACION ORDER BY DEPARTAMENTO"),
    run("SELECT DEPARTAMENTO, DISTRITO FROM G6.UBICACION ORDER BY DISTRITO"),
    run("SELECT NOMBRE FROM G6.ESTADOS_CREDITO ORDER BY ESTADO_CREDITO_ID"),
    run("SELECT MIN(FECHA_OPERACION) AS MINF, MAX(FECHA_OPERACION) AS MAXF FROM G6.OPERACIONES"),
  ]);
  const r = rango[0] || {};
  return {
    departamentos: deps.map((x) => x.DEPARTAMENTO),
    distritos: dist.map((x) => ({ departamento: x.DEPARTAMENTO, nombre: x.DISTRITO })),
    estados: estados.map((x) => x.NOMBRE),
    fecha_min: r.MINF ? toISO(r.MINF) : null,
    fecha_max: r.MAXF ? toISO(r.MAXF) : null,
  };
}

async function getReportes(run, f, { conOpciones = false } = {}) {
  const all = opsWhere(f);                       // todos los filtros
  const sinEst = opsWhere(f, { sinEstado: true }); // sin el filtro de estado

  // Cotizaciones del embudo: periodo + departamento + distrito (no tienen estado)
  const cw = [], cp = {};
  if (f.desde) { cw.push("c.FECHA_COTIZACION >= @desde"); cp.desde = f.desde; }
  if (f.hasta) { cw.push("c.FECHA_COTIZACION <= @hasta"); cp.hasta = f.hasta; }
  if (f.departamento) { cw.push("u.DEPARTAMENTO = @dep"); cp.dep = f.departamento; }
  if (f.distrito) { cw.push("u.DISTRITO = @dis"); cp.dis = f.distrito; }

  const [estados, tipos, distritos, totales, embudoOps, cotiz, recientes, meses, opc] = await Promise.all([
    run(`SELECT e.NOMBRE, COUNT(*) AS N ${OPS_FROM} ${sinEst.where} GROUP BY e.NOMBRE ORDER BY COUNT(*) DESC`, sinEst.p),
    run(`SELECT t.NOMBRE_CREDITO AS NOMBRE, COUNT(*) AS N ${OPS_FROM} ${all.where} GROUP BY t.NOMBRE_CREDITO ORDER BY COUNT(*) DESC`, all.p),
    run(`SELECT TOP 10 u.DISTRITO AS NOMBRE, COUNT(*) AS N ${OPS_FROM} ${all.where} GROUP BY u.DISTRITO ORDER BY COUNT(*) DESC, u.DISTRITO`, all.p),
    run(`SELECT COUNT(*) AS OPS,
                ISNULL(SUM(CASE WHEN e.NOMBRE = N'Desembolsado' THEN 1 ELSE 0 END), 0) AS DESEMBOLSADAS,
                ISNULL(SUM(CASE WHEN e.NOMBRE = N'Desembolsado' THEN o.MONTO_DESEMBOLSADO ELSE 0 END), 0) AS MONTO
         ${OPS_FROM} ${all.where}`, all.p),
    run(`SELECT COUNT(*) AS OPS,
                ISNULL(SUM(CASE WHEN e.NOMBRE = N'Desembolsado' THEN 1 ELSE 0 END), 0) AS DESEMBOLSADAS
         ${OPS_FROM} ${sinEst.where}`, sinEst.p),
    run(`SELECT COUNT(*) AS N
         FROM G6.COTIZACIONES c
         JOIN G6.TIPOS_VIVIENDA tv ON tv.TIPO_VIVIENDA_ID = c.TIPO_VIVIENDA_ID
         JOIN G6.UBICACION u ON u.UBICACION_ID = tv.UBICACION_ID
         ${cw.length ? "WHERE " + cw.join(" AND ") : ""}`, cp),
    run(`SELECT TOP 15 o.OPERACION_ID, o.FECHA_OPERACION, u.DISTRITO, t.NOMBRE_CREDITO, e.NOMBRE AS ESTADO, o.MONTO_FINANCIADO
         ${OPS_FROM} ${all.where} ORDER BY o.FECHA_OPERACION DESC, o.OPERACION_ID DESC`, all.p),
    mercadoMeses(run, f),
    conOpciones ? opciones(run) : Promise.resolve(null),
  ]);

  const t = totales[0], eo = embudoOps[0];
  const desem = Number(t.DESEMBOLSADAS);
  const out = {
    filtros: f,
    mercado: { meses, ultimo: meses.length ? meses[meses.length - 1] : null },
    estados: estados.map((x) => [x.NOMBRE, Number(x.N)]),
    tipos: tipos.map((x) => [x.NOMBRE, Number(x.N)]),
    distritos: distritos.map((x) => [x.NOMBRE, Number(x.N)]),
    embudo: { cotizaciones: Number(cotiz[0].N), operaciones: Number(eo.OPS), desembolsadas: Number(eo.DESEMBOLSADAS) },
    totales: {
      operaciones: Number(t.OPS),
      desembolsadas: desem,
      monto_desembolsado: round2(t.MONTO),
      ticket_promedio: desem ? round2(Number(t.MONTO) / desem) : 0,
    },
    recientes: recientes.map((x) => ({
      id: Number(x.OPERACION_ID), fecha: toISO(x.FECHA_OPERACION), distrito: x.DISTRITO,
      tipo: x.NOMBRE_CREDITO, estado: x.ESTADO, monto: round2(x.MONTO_FINANCIADO),
    })),
  };
  if (opc) out.opciones = opc;
  return out;
}

async function conReintento(fn) {
  try {
    return await fn();
  } catch (e) {
    // Una base serverless pausada puede fallar la primera vez mientras despierta.
    if (e && e.status) throw e;
    await new Promise((r) => setTimeout(r, 3000));
    return await fn();
  }
}

module.exports = { getReportes, parseFiltros, fechaValida, opsWhere, OPS_FROM, mercadoMeses, semaforo, conReintento, MESES };
