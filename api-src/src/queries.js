// Consultas agregadas sobre el esquema G6. No se devuelven datos personales.
const { toISO } = require("./util");
const { puedeIrA } = require("./reglas");
const { HttpError } = require("./validate");
const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

const Q = {
  monthly: `
    SELECT f.FECHA_ID, f.MES, f.ANIO,
           ISNULL(ib.CREDITOS, 0)  AS IBK,
           ISNULL(ib.MONTO, 0)     AS MONTO_IBK,
           m.CANTIDAD_CREDITOS     AS MERCADO,
           m.MONTO_FINANCIADO_TOTAL AS MONTO_MERCADO
    FROM G6.FECHA f
    JOIN G6.MERCADO_MIVIVIENDA_LIMA_TICKET_250K_MENSUAL m ON m.FECHA_ID = f.FECHA_ID
    LEFT JOIN (SELECT o.FECHA_ID, COUNT(*) AS CREDITOS, SUM(o.MONTO_DESEMBOLSADO) AS MONTO
               FROM G6.OPERACIONES o
               JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
               WHERE e.NOMBRE = N'Desembolsado'
               GROUP BY o.FECHA_ID) ib ON ib.FECHA_ID = f.FECHA_ID
    ORDER BY f.ANIO, f.MES`,
  estados: `
    SELECT e.NOMBRE, COUNT(*) AS N
    FROM G6.OPERACIONES o
    JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
    GROUP BY e.NOMBRE
    ORDER BY COUNT(*) DESC`,
  tipos: `
    SELECT t.NOMBRE_CREDITO AS NOMBRE, COUNT(*) AS N
    FROM G6.OPERACIONES o
    JOIN G6.TIPOS_CREDITO t ON t.TIPO_CREDITO_ID = o.TIPO_CREDITO_ID
    JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
    WHERE e.NOMBRE = N'Desembolsado'
    GROUP BY t.NOMBRE_CREDITO
    ORDER BY COUNT(*) DESC`,
  distritos: `
    SELECT TOP 10 u.DISTRITO AS NOMBRE, COUNT(*) AS N
    FROM G6.OPERACIONES o
    JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
    JOIN G6.COTIZACIONES c ON c.COTIZACION_ID = o.COTIZACION_ID
    JOIN G6.TIPOS_VIVIENDA tv ON tv.TIPO_VIVIENDA_ID = c.TIPO_VIVIENDA_ID
    JOIN G6.UBICACION u ON u.UBICACION_ID = tv.UBICACION_ID
    WHERE e.NOMBRE = N'Desembolsado'
    GROUP BY u.DISTRITO
    ORDER BY COUNT(*) DESC, u.DISTRITO`,
  recientes: `
    SELECT TOP 15 o.OPERACION_ID, o.FECHA_OPERACION, u.DISTRITO, t.NOMBRE_CREDITO, e.NOMBRE AS ESTADO, o.MONTO_FINANCIADO
    FROM G6.OPERACIONES o
    JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
    JOIN G6.TIPOS_CREDITO t ON t.TIPO_CREDITO_ID = o.TIPO_CREDITO_ID
    JOIN G6.COTIZACIONES c ON c.COTIZACION_ID = o.COTIZACION_ID
    JOIN G6.TIPOS_VIVIENDA tv ON tv.TIPO_VIVIENDA_ID = c.TIPO_VIVIENDA_ID
    JOIN G6.UBICACION u ON u.UBICACION_ID = tv.UBICACION_ID
    ORDER BY o.OPERACION_ID DESC`,
  totales: `
    SELECT (SELECT COUNT(*) FROM G6.COTIZACIONES) AS COTIZACIONES,
           (SELECT COUNT(*) FROM G6.OPERACIONES)  AS OPERACIONES,
           COUNT(*) AS DESEMBOLSADAS,
           ISNULL(SUM(o.MONTO_DESEMBOLSADO), 0) AS MONTO_DESEMBOLSADO
    FROM G6.OPERACIONES o
    JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
    WHERE e.NOMBRE = N'Desembolsado'`,
};

const r2 = (n) => Math.round(Number(n) * 100) / 100;

// run(sqlText) -> Promise<array de filas>
async function getDashboard(run) {
  const [monthly, estados, tipos, distritos, totales, recientes] = await Promise.all(
    ["monthly", "estados", "tipos", "distritos", "totales", "recientes"].map((k) => run(Q[k]))
  );

  const t = totales[0];
  return {
    monthly: monthly.map((x) => {
      const pc = (100 * x.IBK) / x.MERCADO;
      const pm = (100 * x.MONTO_IBK) / x.MONTO_MERCADO;
      return {
        label: MESES[x.MES - 1] + " " + x.ANIO,
        anio: Number(x.ANIO),
        mes: Number(x.MES),
        ibk: Number(x.IBK),
        mercado: Number(x.MERCADO),
        monto_ibk: r2(x.MONTO_IBK),
        monto_mercado: r2(x.MONTO_MERCADO),
        pct_cant: r2(pc),
        pct_monto: r2(pm),
        semaforo: pc >= 15 ? "Verde" : pc >= 10 ? "Amarillo" : "Rojo",
      };
    }),
    estados: estados.map((x) => [x.NOMBRE, Number(x.N)]),
    tipos: tipos.map((x) => [x.NOMBRE, Number(x.N)]),
    distritos: distritos.map((x) => [x.NOMBRE, Number(x.N)]),
    recientes: recientes.map((x) => ({
      id: Number(x.OPERACION_ID), fecha: toISO(x.FECHA_OPERACION), distrito: x.DISTRITO,
      tipo: x.NOMBRE_CREDITO, estado: x.ESTADO, monto: r2(x.MONTO_FINANCIADO),
    })),
    totales: {
      cotizaciones: Number(t.COTIZACIONES),
      operaciones: Number(t.OPERACIONES),
      desembolsadas: Number(t.DESEMBOLSADAS),
      monto_desembolsado: r2(t.MONTO_DESEMBOLSADO),
      ticket_promedio: t.DESEMBOLSADAS ? r2(t.MONTO_DESEMBOLSADO / t.DESEMBOLSADAS) : 0,
    },
  };
}


// ---- Catalogos para los formularios ----
async function getCatalogos(run) {
  const [tipos, estados, ubic, mercado] = await Promise.all([
    run("SELECT TIPO_CREDITO_ID, NOMBRE_CREDITO FROM G6.TIPOS_CREDITO ORDER BY TIPO_CREDITO_ID"),
    run("SELECT ESTADO_CREDITO_ID, NOMBRE FROM G6.ESTADOS_CREDITO ORDER BY ESTADO_CREDITO_ID"),
    run("SELECT UBICACION_ID, DISTRITO FROM G6.UBICACION ORDER BY DISTRITO"),
    run(`SELECT f.ANIO, f.MES, m.CANTIDAD_CREDITOS, m.MONTO_FINANCIADO_TOTAL
         FROM G6.MERCADO_MIVIVIENDA_LIMA_TICKET_250K_MENSUAL m JOIN G6.FECHA f ON f.FECHA_ID = m.FECHA_ID
         ORDER BY f.ANIO, f.MES`),
  ]);
  return {
    tipos_credito: tipos.map((x) => ({ id: Number(x.TIPO_CREDITO_ID), nombre: x.NOMBRE_CREDITO })),
    estados: estados.map((x) => ({ id: Number(x.ESTADO_CREDITO_ID), nombre: x.NOMBRE })),
    distritos: ubic.map((x) => ({ id: Number(x.UBICACION_ID), nombre: x.DISTRITO })),
    mercado: mercado.map((x) => ({ anio: Number(x.ANIO), mes: Number(x.MES), cantidad: Number(x.CANTIDAD_CREDITOS), monto: r2(x.MONTO_FINANCIADO_TOTAL) })),
  };
}

// ---- Operaciones que aun pueden cambiar de estado (sin datos personales) ----
async function getPendientes(run, estados) {
  const rows = await run(`
    SELECT TOP 100 o.OPERACION_ID, o.FECHA_OPERACION, u.DISTRITO, t.NOMBRE_CREDITO, e.NOMBRE AS ESTADO, o.MONTO_FINANCIADO
    FROM G6.OPERACIONES o
    JOIN G6.ESTADOS_CREDITO e ON e.ESTADO_CREDITO_ID = o.ESTADO_CREDITO_ID
    JOIN G6.TIPOS_CREDITO t ON t.TIPO_CREDITO_ID = o.TIPO_CREDITO_ID
    JOIN G6.COTIZACIONES c ON c.COTIZACION_ID = o.COTIZACION_ID
    JOIN G6.TIPOS_VIVIENDA tv ON tv.TIPO_VIVIENDA_ID = c.TIPO_VIVIENDA_ID
    JOIN G6.UBICACION u ON u.UBICACION_ID = tv.UBICACION_ID
    WHERE e.NOMBRE IN (N'En evaluación', N'Aprobado')
    ORDER BY o.FECHA_OPERACION DESC, o.OPERACION_ID DESC`);
  return rows.map((x) => ({
    id: Number(x.OPERACION_ID), fecha: toISO(x.FECHA_OPERACION), distrito: x.DISTRITO, tipo: x.NOMBRE_CREDITO,
    estado: x.ESTADO, monto: r2(x.MONTO_FINANCIADO),
    siguientes: estados.filter((e) => puedeIrA(x.ESTADO, e.nombre)),
  }));
}

// ---- Busqueda de clientes (solo escritores). Devuelve el documento enmascarado. ----
async function buscarClientes(run, texto) {
  const t = String(texto || "").trim();
  const cols = "TOP 15 CLIENTE_ID, NOMBRE, APELLIDO_PATERNO, APELLIDO_MATERNO, TIPO_DOCUMENTO, DOC_IDENTIFICACION";
  let rows;
  if (/^\d{8}$/.test(t) || (/^[A-Za-z0-9]{9,12}$/.test(t) && /\d/.test(t))) {
    rows = await run(`SELECT ${cols} FROM G6.CLIENTE WHERE DOC_IDENTIFICACION = @d ORDER BY CLIENTE_ID`, { d: t.toUpperCase() });
  } else if (t.replace(/[%_\[\]]/g, "").length >= 3) {
    const p = t.replace(/[%_\[\]]/g, "") + "%";
    rows = await run(`SELECT ${cols} FROM G6.CLIENTE WHERE APELLIDO_PATERNO LIKE @p ORDER BY APELLIDO_PATERNO, NOMBRE`, { p });
  } else {
    throw new HttpError(400, "Escribe el documento completo o al menos 3 letras del apellido paterno.");
  }
  return rows.map((x) => ({
    cliente_id: Number(x.CLIENTE_ID),
    nombre: `${x.NOMBRE} ${x.APELLIDO_PATERNO} ${x.APELLIDO_MATERNO}`,
    tipo_documento: x.TIPO_DOCUMENTO,
    documento: "•••" + String(x.DOC_IDENTIFICACION).slice(-3),
  }));
}

module.exports = { getDashboard, getCatalogos, getPendientes, buscarClientes, Q };
