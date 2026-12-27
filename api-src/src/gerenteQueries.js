// Consultas del GERENTE: fichas de indicadores, preguntas de negocio, caso de negocio y hallazgos,
// correos enviados, base de datos y descarga de operaciones. Solo lectura. Sin datos personales:
// los correos se muestran enmascarados y no se expone el detalle de auditoria.
const { toISO, round2 } = require("./util");
const { opsWhere, OPS_FROM, mercadoMeses, semaforo } = require("./reportesQueries");

// Metas de gestion. La de participacion viene del caso de negocio (15 %). Las demas son metas
// propuestas para el taller: se ajustan aqui, en un solo lugar.
const META = {
  participacion: 15,
  conversion: { verde: 80, amarillo: 70 },   // % de cotizaciones que pasan a solicitud (operacion)
  fuga: { verde: 5, amarillo: 8 },            // % de operaciones desistidas o rechazadas (menor es mejor)
  plazo: { verde: 95, amarillo: 80 },         // % de solicitudes del portal respondidas en <= 7 dias
};
const DIAS_RESPUESTA = 7;
const COSTO_UNICO = 3000000; // S/ 3 M, costo unico del caso de negocio
const TICKET = 250000;       // ticket del mercado analizado (S/ 250,000)

const pct = (a, b) => (Number(b) ? round2((100 * Number(a)) / Number(b)) : 0);
const num = (x) => Number(x || 0);
const fmtInt = (n) => Math.round(n).toLocaleString("en-US");
const fmtSoles = (n) => "S/ " + Math.round(n).toLocaleString("en-US");

function semMayor(v, m) { return v >= m.verde ? "Verde" : v >= m.amarillo ? "Amarillo" : "Rojo"; }
function semMenor(v, m) { return v <= m.verde ? "Verde" : v <= m.amarillo ? "Amarillo" : "Rojo"; }

function soloPeriodo(f) { return { desde: f.desde || "", hasta: f.hasta || "", departamento: "", distrito: "", estado: "" }; }

// Fecha-hora de la base (UTC) -> "YYYY-MM-DD HH:MM" hora de Lima
function toStamp(v) {
  if (!v) return "";
  let d;
  if (v instanceof Date) d = v;
  else {
    const s = String(v).replace(" ", "T");
    d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z");
  }
  if (isNaN(d)) return String(v).slice(0, 16);
  const p = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Lima", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(d);
  return p; // "2026-09-30 14:05"
}

function maskEmail(e) {
  const s = String(e || "");
  const i = s.indexOf("@");
  if (i < 1) return s ? s.slice(0, 2) + "***" : "";
  return s.slice(0, Math.min(2, i)) + "***" + s.slice(i);
}
function maskUser(u) { return maskEmail(u); }

function diasEntre(a, b) { // fechas ISO "YYYY-MM-DD"
  const f = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((f(b) - f(a)) / 86400000);
}

async function whereDesembolsado(f) {
  const w = opsWhere(f);
  return { where: (w.where ? w.where + " AND " : "WHERE ") + "e.NOMBRE = N'Desembolsado'", p: w.p };
}

async function contarPorEstado(run, f) {
  const w = opsWhere(f);
  const rows = await run(`SELECT e.NOMBRE, COUNT(*) AS N, ISNULL(SUM(o.MONTO_FINANCIADO), 0) AS M ${OPS_FROM} ${w.where} GROUP BY e.NOMBRE`, w.p);
  const out = {};
  for (const r of rows) out[r.NOMBRE] = { n: num(r.N), monto: num(r.M) };
  return out;
}

async function cotizacionesCount(run, f) {
  const w = [], p = {};
  if (f.desde) { w.push("c.FECHA_COTIZACION >= @desde"); p.desde = f.desde; }
  if (f.hasta) { w.push("c.FECHA_COTIZACION <= @hasta"); p.hasta = f.hasta; }
  const r = await run(`SELECT COUNT(*) AS N FROM G6.COTIZACIONES c ${w.length ? "WHERE " + w.join(" AND ") : ""}`, p);
  return num(r[0].N);
}

// Cumplimiento del plazo de respuesta del portal (7 dias)
async function plazoPortal(run, hoy) {
  let rows;
  try {
    rows = await run("SELECT s.FECHA_SOLICITUD, s.FECHA_DECISION FROM G6.SOLICITUD_PORTAL s WHERE s.FECHA_SOLICITUD IS NOT NULL");
  } catch (e) {
    return { total: 0, cumplidas: 0, pendientes: 0, vencidas: 0, recibidas: 0, disponible: false };
  }
  let cumplidas = 0, evaluadas = 0, pendientes = 0, vencidas = 0;
  for (const r of rows) {
    const fs = toISO(r.FECHA_SOLICITUD);
    if (r.FECHA_DECISION) {
      evaluadas++;
      if (diasEntre(fs, toISO(r.FECHA_DECISION)) <= DIAS_RESPUESTA) cumplidas++;
    } else {
      pendientes++;
      if (diasEntre(fs, hoy) > DIAS_RESPUESTA) { vencidas++; evaluadas++; }
    }
  }
  return { total: evaluadas, cumplidas, pendientes, vencidas, recibidas: rows.length, disponible: true };
}

// ---------------------------------------------------------------- Fichas de indicadores
async function getIndicadores(run, f0, hoy) {
  const f = soloPeriodo(f0);
  const [meses, estados, cotiz, plazo] = await Promise.all([
    mercadoMeses(run, f), contarPorEstado(run, f), cotizacionesCount(run, f), plazoPortal(run, hoy),
  ]);
  const ult = meses.length ? meses[meses.length - 1] : null;
  const ops = Object.values(estados).reduce((s, x) => s + x.n, 0);
  const perdidas = (estados["Desistido"] ? estados["Desistido"].n : 0) + (estados["Rechazado"] ? estados["Rechazado"].n : 0);

  const fichas = [];
  fichas.push({
    id: "participacion", nombre: "Participación de Interbank",
    valor: ult ? ult.pct_cant : null, unidad: "%", meta: META.participacion, metaTexto: "≥ 15 %",
    semaforo: ult ? semaforo(ult.pct_cant) : "Sin datos", mayorEsMejor: true,
    detalle: ult ? `${ult.label}: ${fmtInt(ult.ibk)} de ${fmtInt(ult.mercado)} créditos MIVIVIENDA en Lima` : "Sin datos de mercado en el periodo",
    formula: "Créditos desembolsados por Interbank ÷ créditos MIVIVIENDA del mercado en Lima, del último mes del periodo.",
    responsable: "Gerente comercial", impacto: "Es el indicador del proyecto: cada punto porcentual equivale a unos 20 créditos al mes.",
    accion: "Si está por debajo de la meta, reducir la fuga entre cotización y desembolso (palancas del caso de negocio).",
    reglas: "Verde ≥ 15 %; Amarillo ≥ 10 % y < 15 %; Rojo < 10 %.",
    numerador: ult ? ult.ibk : 0, denominador: ult ? ult.mercado : 0,
  });
  const conv = pct(ops, cotiz);
  fichas.push({
    id: "conversion", nombre: "Conversión de cotización a solicitud",
    valor: cotiz ? conv : null, unidad: "%", meta: META.conversion.verde, metaTexto: "≥ 80 %",
    semaforo: cotiz ? semMayor(conv, META.conversion) : "Sin datos", mayorEsMejor: true,
    detalle: `${fmtInt(ops)} operaciones de ${fmtInt(cotiz)} cotizaciones`,
    formula: "Operaciones creadas ÷ cotizaciones realizadas en el periodo.",
    responsable: "Asesor comercial", impacto: "Una cotización que no se vuelve solicitud nunca llega a ser crédito.",
    accion: "Dar seguimiento por correo y llamada a las cotizaciones vigentes sin solicitud (vigencia de 30 días).",
    reglas: "Verde ≥ 80 %; Amarillo ≥ 70 % y < 80 %; Rojo < 70 %. Meta propuesta para el taller.",
    numerador: ops, denominador: cotiz,
  });
  const fuga = pct(perdidas, ops);
  fichas.push({
    id: "fuga", nombre: "Tasa de fuga de operaciones",
    valor: ops ? fuga : null, unidad: "%", meta: META.fuga.verde, metaTexto: "≤ 5 %",
    semaforo: ops ? semMenor(fuga, META.fuga) : "Sin datos", mayorEsMejor: false,
    detalle: `${fmtInt(perdidas)} operaciones desistidas o rechazadas de ${fmtInt(ops)}`,
    formula: "(Operaciones Desistidas + Rechazadas) ÷ operaciones creadas. Menor es mejor.",
    responsable: "Jefe de operaciones", impacto: "Cada operación perdida es un crédito que el mercado le entrega a otro banco.",
    accion: "Revisar los motivos de rechazo y contactar a los clientes que desisten dentro de las 48 horas.",
    reglas: "Verde ≤ 5 %; Amarillo ≤ 8 %; Rojo > 8 %. Meta propuesta para el taller.",
    numerador: perdidas, denominador: ops,
  });
  const cum = pct(plazo.cumplidas, plazo.total);
  fichas.push({
    id: "plazo", nombre: "Respuesta en 7 días (portal)",
    valor: plazo.total ? cum : null, unidad: "%", meta: META.plazo.verde, metaTexto: "≥ 95 %",
    semaforo: plazo.total ? semMayor(cum, META.plazo) : "Sin datos", mayorEsMejor: true,
    detalle: plazo.total
      ? `${fmtInt(plazo.cumplidas)} de ${fmtInt(plazo.total)} solicitudes respondidas a tiempo` + (plazo.vencidas ? `; ${plazo.vencidas} pendientes vencidas` : "")
      : (plazo.disponible ? "Aún no hay solicitudes del portal para medir" : "El portal aún no está habilitado en la base"),
    formula: "Solicitudes del portal con decisión en ≤ 7 días (o aún pendientes dentro del plazo) ÷ solicitudes evaluadas. Las pendientes vencidas cuentan como incumplidas.",
    responsable: "Asesor comercial", impacto: "El correo de confirmación promete respuesta en 7 días; incumplirlo daña la confianza del cliente.",
    accion: "Atender primero las solicitudes más antiguas de la bandeja del asesor.",
    reglas: "Verde ≥ 95 %; Amarillo ≥ 80 % y < 95 %; Rojo < 80 %. Meta propuesta para el taller.",
    numerador: plazo.cumplidas, denominador: plazo.total,
  });
  return { periodo: { desde: f.desde || null, hasta: f.hasta || null }, fichas };
}

// ---------------------------------------------------------------- Preguntas de negocio
async function getPreguntas(run, f0) {
  const f = soloPeriodo(f0);
  const wD = await whereDesembolsado(f);
  const wAll = opsWhere(f);
  const [meses, estados, cotiz, porDist, porTipo, ticket] = await Promise.all([
    mercadoMeses(run, f), contarPorEstado(run, f), cotizacionesCount(run, f),
    run(`SELECT TOP 5 u.DISTRITO AS NOMBRE, COUNT(*) AS N ${OPS_FROM} ${wD.where} GROUP BY u.DISTRITO ORDER BY COUNT(*) DESC, u.DISTRITO`, wD.p),
    run(`SELECT t.NOMBRE_CREDITO AS NOMBRE, COUNT(*) AS N, ISNULL(SUM(o.MONTO_DESEMBOLSADO), 0) AS M ${OPS_FROM} ${wD.where} GROUP BY t.NOMBRE_CREDITO ORDER BY COUNT(*) DESC`, wD.p),
    run(`SELECT t.NOMBRE_CREDITO AS NOMBRE, COUNT(*) AS N, ISNULL(SUM(o.MONTO_FINANCIADO), 0) AS M ${OPS_FROM} ${wAll.where} GROUP BY t.NOMBRE_CREDITO ORDER BY t.NOMBRE_CREDITO`, wAll.p),
  ]);
  const ult = meses.length ? meses[meses.length - 1] : null;
  const ops = Object.values(estados).reduce((s, x) => s + x.n, 0);
  const desem = estados["Desembolsado"] ? estados["Desembolsado"].n : 0;
  const preguntas = [];

  // 1
  preguntas.push({
    id: "q1", pregunta: "¿Cuál es la participación de Interbank y cuánto falta para la meta?",
    respuesta: ult
      ? `En ${ult.label} Interbank tuvo ${ult.pct_cant.toFixed(2)} % del mercado (${fmtInt(ult.ibk)} de ${fmtInt(ult.mercado)} créditos); ` +
        (ult.pct_cant >= META.participacion ? "ya cumple la meta de 15 %." : `faltan ${(META.participacion - ult.pct_cant).toFixed(2)} puntos para la meta de 15 %.`)
      : "No hay datos de mercado en el periodo.",
    columnas: ["Mes", "Interbank", "Mercado", "Participación", "Semáforo"],
    filas: meses.map((m) => [m.label, fmtInt(m.ibk), fmtInt(m.mercado), m.pct_cant.toFixed(2) + " %", m.semaforo]),
  });
  // 2
  if (meses.length) {
    const orden = [...meses].sort((a, b) => b.pct_cant - a.pct_cant);
    const mejor = orden[0], peor = orden[orden.length - 1];
    preguntas.push({
      id: "q2", pregunta: "¿En qué meses estuvimos más cerca y más lejos de la meta?",
      respuesta: `El mejor mes fue ${mejor.label} (${mejor.pct_cant.toFixed(2)} %) y el más bajo ${peor.label} (${peor.pct_cant.toFixed(2)} %): una diferencia de ${(mejor.pct_cant - peor.pct_cant).toFixed(2)} puntos.`,
      columnas: ["Mes", "Participación", "Distancia a la meta"],
      filas: orden.map((m) => [m.label, m.pct_cant.toFixed(2) + " %", (m.pct_cant - META.participacion >= 0 ? "+" : "") + (m.pct_cant - META.participacion).toFixed(2) + " pp"]),
    });
  } else preguntas.push({ id: "q2", pregunta: "¿En qué meses estuvimos más cerca y más lejos de la meta?", respuesta: "No hay datos en el periodo.", columnas: [], filas: [] });
  // 3
  const totDist = porDist.reduce((s, x) => s + num(x.N), 0);
  preguntas.push({
    id: "q3", pregunta: "¿Qué distritos concentran más créditos desembolsados?",
    respuesta: porDist.length
      ? `${porDist[0].NOMBRE} lidera con ${fmtInt(num(porDist[0].N))} créditos; los 5 primeros distritos suman ${pct(totDist, desem).toFixed(1)} % de los desembolsos.`
      : "No hay desembolsos en el periodo.",
    columnas: ["Distrito", "Créditos desembolsados", "% del total"],
    filas: porDist.map((x) => [x.NOMBRE, fmtInt(num(x.N)), pct(x.N, desem).toFixed(1) + " %"]),
  });
  // 4
  preguntas.push({
    id: "q4", pregunta: "¿Qué tipo de crédito aporta más desembolsos?",
    respuesta: porTipo.length
      ? `${porTipo[0].NOMBRE} aporta ${pct(porTipo[0].N, desem).toFixed(1)} % de los créditos desembolsados (${fmtInt(num(porTipo[0].N))}).`
      : "No hay desembolsos en el periodo.",
    columnas: ["Tipo de crédito", "Desembolsados", "% del total", "Monto desembolsado"],
    filas: porTipo.map((x) => [x.NOMBRE, fmtInt(num(x.N)), pct(x.N, desem).toFixed(1) + " %", fmtSoles(num(x.M))]),
  });
  // 5
  const orden5 = Object.entries(estados).sort((a, b) => b[1].n - a[1].n);
  const perdidas = (estados["Desistido"] ? estados["Desistido"].n : 0) + (estados["Rechazado"] ? estados["Rechazado"].n : 0);
  preguntas.push({
    id: "q5", pregunta: "¿Dónde se pierden las operaciones?",
    respuesta: ops
      ? `${fmtInt(perdidas)} operaciones (${pct(perdidas, ops).toFixed(1)} %) terminan desistidas o rechazadas: es la fuga que se puede recuperar.`
      : "No hay operaciones en el periodo.",
    columnas: ["Estado", "Operaciones", "% del total", "Monto financiado"],
    filas: orden5.map(([k, v]) => [k, fmtInt(v.n), pct(v.n, ops).toFixed(1) + " %", fmtSoles(v.monto)]),
  });
  // 6
  preguntas.push({
    id: "q6", pregunta: "¿Cuántas cotizaciones llegan a operación y a desembolso?",
    respuesta: cotiz
      ? `De ${fmtInt(cotiz)} cotizaciones, ${pct(ops, cotiz).toFixed(1)} % se vuelven operación y ${pct(desem, ops).toFixed(1)} % de las operaciones se desembolsan.`
      : "No hay cotizaciones en el periodo.",
    columnas: ["Etapa", "Cantidad", "% de la etapa anterior"],
    filas: [["Cotizaciones", fmtInt(cotiz), "—"], ["Operaciones", fmtInt(ops), pct(ops, cotiz).toFixed(1) + " %"], ["Desembolsadas", fmtInt(desem), pct(desem, ops).toFixed(1) + " %"]],
  });
  // 7
  preguntas.push({
    id: "q7", pregunta: "¿Cuál es el monto promedio financiado por tipo de crédito?",
    respuesta: ticket.length
      ? "El monto promedio por operación es " + ticket.map((x) => `${fmtSoles(num(x.N) ? num(x.M) / num(x.N) : 0)} en ${x.NOMBRE}`).join(" y ") + "."
      : "No hay operaciones en el periodo.",
    columnas: ["Tipo de crédito", "Operaciones", "Monto promedio financiado"],
    filas: ticket.map((x) => [x.NOMBRE, fmtInt(num(x.N)), fmtSoles(num(x.N) ? num(x.M) / num(x.N) : 0)]),
  });
  // 8
  if (meses.length > 1) {
    const a = meses[0], b = meses[meses.length - 1];
    const cm = a.mercado ? (100 * (b.mercado - a.mercado)) / a.mercado : 0;
    const ci = a.ibk ? (100 * (b.ibk - a.ibk)) / a.ibk : 0;
    preguntas.push({
      id: "q8", pregunta: "¿Crece Interbank al mismo ritmo que el mercado?",
      respuesta: `Entre ${a.label} y ${b.label} el mercado ${cm >= 0 ? "creció" : "cayó"} ${Math.abs(cm).toFixed(1)} % y Interbank ${ci >= 0 ? "creció" : "cayó"} ${Math.abs(ci).toFixed(1)} %.`,
      columnas: ["Mes", "Mercado", "Interbank"],
      filas: meses.map((m) => [m.label, fmtInt(m.mercado), fmtInt(m.ibk)]),
    });
  } else {
    preguntas.push({ id: "q8", pregunta: "¿Crece Interbank al mismo ritmo que el mercado?", respuesta: "Se necesitan al menos dos meses para comparar.", columnas: [], filas: [] });
  }
  return { periodo: { desde: f.desde || null, hasta: f.hasta || null }, preguntas };
}

// ---------------------------------------------------------------- Caso de negocio + hallazgos
async function getProyecto(run, hoy) {
  const f = soloPeriodo({});
  const wD = await whereDesembolsado(f);
  const [meses, estados, cotiz, plazo, porDist, porTipoMes] = await Promise.all([
    mercadoMeses(run, f), contarPorEstado(run, f), cotizacionesCount(run, f), plazoPortal(run, hoy),
    run(`SELECT u.DISTRITO AS NOMBRE, COUNT(*) AS N ${OPS_FROM} ${wD.where} GROUP BY u.DISTRITO ORDER BY COUNT(*) DESC, u.DISTRITO`, wD.p),
    run(`SELECT t.NOMBRE_CREDITO AS NOMBRE, o.FECHA_ID AS FECHA_ID, COUNT(*) AS N ${OPS_FROM} ${wD.where} GROUP BY t.NOMBRE_CREDITO, o.FECHA_ID`, wD.p),
  ]);
  const ult = meses.length ? meses[meses.length - 1] : null;
  const ops = Object.values(estados).reduce((s, x) => s + x.n, 0);
  const desem = estados["Desembolsado"] ? estados["Desembolsado"].n : 0;
  const desist = estados["Desistido"] || { n: 0, monto: 0 };
  const rech = estados["Rechazado"] || { n: 0, monto: 0 };

  // Caso de negocio (formulas del caso: 1 pp = 1 % del mercado mensual)
  let caso = null;
  if (ult) {
    const ticket = TICKET; // la tabla del mercado es de creditos con ticket de S/ 250,000
    const brechaPP = Math.max(0, round2(META.participacion - ult.pct_cant));
    const creditos = Math.round((brechaPP / 100) * ult.mercado);
    const mensual = creditos * ticket;
    caso = {
      gauge: ult, mes: ult.label, participacion: ult.pct_cant, meta: META.participacion, semaforo: ult.semaforo,
      ibk: ult.ibk, mercado: ult.mercado, ticket: round2(ticket),
      punto_creditos: Math.round(ult.mercado / 100), punto_monto: round2((ult.mercado / 100) * ticket),
      brecha_pp: brechaPP, brecha_creditos: creditos, brecha_mensual: round2(mensual), brecha_anual: round2(mensual * 12),
      costo_unico: COSTO_UNICO, razon: mensual ? round2((mensual * 12) / COSTO_UNICO) : 0,
      actual_creditos: ult.ibk, meta_creditos: ult.ibk + creditos,
      actual_monto: round2(ult.ibk * ticket), meta_monto: round2((ult.ibk + creditos) * ticket),
    };
  }

  const hallazgos = [];
  if (ult) {
    hallazgos.push({
      id: "h1", titulo: "La brecha con la meta es medible",
      evidencia: caso.brecha_pp > 0
        ? `${ult.label}: ${ult.pct_cant.toFixed(2)} % frente a la meta de 15 %. Faltan ${caso.brecha_pp.toFixed(2)} puntos, unos ${fmtInt(caso.brecha_creditos)} créditos al mes (${fmtSoles(caso.brecha_mensual)}).`
        : `${ult.label}: ${ult.pct_cant.toFixed(2)} %, la meta de 15 % ya se cumple.`,
      accion: caso.brecha_pp > 0 ? "Priorizar las palancas que recuperan operaciones perdidas antes de buscar más cotizaciones." : "Mantener el nivel y vigilar que no baje de 15 %.",
      responsable: "Gerente comercial", semaforo: ult.semaforo,
    });
  }
  if (meses.length > 1) {
    const ps = meses.map((m) => m.pct_cant);
    const mx = Math.max(...ps), mn = Math.min(...ps);
    const mxm = meses[ps.indexOf(mx)].label, mnm = meses[ps.indexOf(mn)].label;
    hallazgos.push({
      id: "h2", titulo: "La participación oscila poco entre meses",
      evidencia: `Entre ${meses[0].label} y ${meses[meses.length - 1].label} se movió ${(mx - mn).toFixed(2)} puntos (máximo ${mx.toFixed(2)} % en ${mxm}; mínimo ${mn.toFixed(2)} % en ${mnm}). Ningún mes llegó a la meta.`.replace("Ningún mes llegó a la meta.", mx >= META.participacion ? "Al menos un mes llegó a la meta." : "Ningún mes llegó a la meta."),
      accion: "Tratarlo como un problema estructural del proceso, no de un mes malo.",
      responsable: "Gerente comercial", semaforo: mx - mn > 2 ? "Amarillo" : "Verde",
    });
  }
  if (ops) {
    const fuga = desist.n + rech.n;
    hallazgos.push({
      id: "h3", titulo: "Hay una fuga recuperable de operaciones",
      evidencia: `${fmtInt(fuga)} operaciones (${pct(fuga, ops).toFixed(1)} %) terminaron desistidas (${fmtInt(desist.n)}) o rechazadas (${fmtInt(rech.n)}), por ${fmtSoles(desist.monto + rech.monto)} financiados.`,
      accion: "Contactar a los clientes que desisten y revisar los motivos de rechazo para corregir lo que se pueda corregir.",
      responsable: "Jefe de operaciones", semaforo: pct(fuga, ops) <= META.fuga.verde ? "Verde" : pct(fuga, ops) <= META.fuga.amarillo ? "Amarillo" : "Rojo",
    });
  }
  if (ult && porTipoMes.length) {
    const verde = porTipoMes.filter((x) => /verde/i.test(x.NOMBRE) && num(x.FECHA_ID) === ult.fecha_id).reduce((s, x) => s + num(x.N), 0);
    hallazgos.push({
      id: "h4", titulo: "El crédito MIVIVIENDA Verde ya suma a la participación",
      evidencia: `En ${ult.label} el crédito Verde aportó ${fmtInt(verde)} desembolsos, equivalentes a ${pct(verde, ult.mercado).toFixed(2)} puntos de participación.`,
      accion: "Reforzar la oferta del crédito Verde en la cotización y en la atención del asesor.",
      responsable: "Gerente comercial", semaforo: "Verde",
    });
  }
  if (desem && porDist.length) {
    const top3 = porDist.slice(0, 3);
    const s3 = top3.reduce((s, x) => s + num(x.N), 0);
    hallazgos.push({
      id: "h5", titulo: "Los desembolsos se concentran en pocos distritos",
      evidencia: `${top3.map((x) => x.NOMBRE).join(", ")} suman ${pct(s3, desem).toFixed(1)} % de los créditos desembolsados.`,
      accion: "Reforzar la presencia comercial en los distritos con menor participación en lugar de repetir lo que ya funciona.",
      responsable: "Asesor comercial", semaforo: "Amarillo",
    });
  }
  hallazgos.push({
    id: "h6", titulo: "El portal ya permite medir la respuesta en 7 días",
    evidencia: plazo.recibidas
      ? `${fmtInt(plazo.recibidas)} solicitudes recibidas por el portal; ${fmtInt(plazo.pendientes)} siguen pendientes` + (plazo.vencidas ? `, ${fmtInt(plazo.vencidas)} fuera de plazo.` : ", ninguna fuera de plazo.")
      : "Aún no hay solicitudes recibidas por el portal.",
    accion: "Atender las solicitudes pendientes de la más antigua a la más reciente.",
    responsable: "Asesor comercial", semaforo: !plazo.recibidas ? "Sin datos" : plazo.vencidas ? "Rojo" : "Verde",
  });

  return {
    caso,
    embudo: { cotizaciones: cotiz, operaciones: ops, desembolsadas: desem },
    meses: meses.map((m) => ({ label: m.label, pct: m.pct_cant, ibk: m.ibk, mercado: m.mercado })),
    hallazgos,
  };
}

// ---------------------------------------------------------------- Correos enviados
async function getCorreos(run) {
  let rows = [], conteo = [], tipos = [];
  try {
    [rows, conteo, tipos] = await Promise.all([
      run("SELECT TOP 50 CORREO_ID, FECHA_HORA, PARA, ASUNTO, TIPO, COTIZACION_ID, ESTADO, ERROR FROM G6.CORREO_LOG ORDER BY CORREO_ID DESC"),
      run("SELECT ESTADO, COUNT(*) AS N FROM G6.CORREO_LOG GROUP BY ESTADO"),
      run("SELECT TIPO, COUNT(*) AS N FROM G6.CORREO_LOG GROUP BY TIPO"),
    ]);
  } catch (e) { /* tabla aun no creada */ }
  const c = {};
  for (const x of conteo) c[x.ESTADO] = num(x.N);
  return {
    total: Object.values(c).reduce((s, n) => s + n, 0),
    por_estado: c,
    por_tipo: Object.fromEntries(tipos.map((x) => [x.TIPO || "", num(x.N)])),
    correos: rows.map((x) => ({
      id: num(x.CORREO_ID), fecha: toStamp(x.FECHA_HORA), para: maskEmail(x.PARA), asunto: x.ASUNTO, tipo: x.TIPO || "",
      cotizacion: x.COTIZACION_ID == null ? null : num(x.COTIZACION_ID), estado: x.ESTADO,
      error: x.ERROR ? String(x.ERROR).slice(0, 140) : "",
    })),
  };
}

// ---------------------------------------------------------------- Base de datos
const TABLAS = [
  ["CLIENTE", "Origen", "Personas que cotizan"],
  ["COTIZACIONES", "Origen", "Cotizaciones hechas en la web o la oficina"],
  ["OPERACIONES", "Origen", "Operaciones de crédito y su estado"],
  ["TIPOS_VIVIENDA", "Origen", "Vivienda y ubicación de cada cotización"],
  ["ESTADOS_CREDITO", "Maestra", "En evaluación, Aprobado, Desembolsado, Rechazado, Desistido"],
  ["TIPOS_CREDITO", "Maestra", "Nuevo Crédito MIVIVIENDA y Crédito MIVIVIENDA Verde"],
  ["UBICACION", "Maestra", "Departamento, provincia y distrito"],
  ["FECHA", "Maestra", "Calendario mensual"],
  ["MERCADO_MIVIVIENDA_LIMA_TICKET_250K_MENSUAL", "Mercado", "Créditos MIVIVIENDA del mercado en Lima por mes"],
  ["CLIENTE_CUENTA", "Portal", "Cuenta Microsoft enlazada a un cliente"],
  ["SOLICITUD_PORTAL", "Portal", "Solicitudes enviadas desde la web"],
  ["DOCUMENTO", "Portal", "DNI y sustento de ingresos de cada solicitud"],
  ["CORREO_LOG", "Portal", "Registro de correos enviados"],
  ["AUDITORIA", "Portal", "Quién hizo qué y cuándo"],
];

async function getBaseDatos(run) {
  const tablas = await Promise.all(TABLAS.map(async ([t, grupo, desc]) => {
    let n = null;
    try { n = num((await run(`SELECT COUNT(*) AS N FROM G6.${t}`))[0].N); } catch (e) { n = null; }
    return { tabla: t, grupo, descripcion: desc, filas: n };
  }));
  let aud = [];
  try {
    aud = await run("SELECT TOP 15 AUDITORIA_ID, FECHA_HORA, USUARIO, ACCION, ENTIDAD, ENTIDAD_ID FROM G6.AUDITORIA ORDER BY AUDITORIA_ID DESC");
  } catch (e) { /* tabla aun no creada */ }
  return {
    esquema: "G6",
    tablas,
    ultimos: aud.map((x) => ({
      id: num(x.AUDITORIA_ID), fecha: toStamp(x.FECHA_HORA), usuario: maskUser(x.USUARIO), accion: x.ACCION, entidad: x.ENTIDAD,
      entidad_id: x.ENTIDAD_ID == null ? null : num(x.ENTIDAD_ID),
    })),
  };
}

// ---------------------------------------------------------------- Descarga de operaciones (CSV lo arma el navegador)
const LIMITE_CSV = 5000;
async function getOperacionesCsv(run, f) {
  const w = opsWhere(f);
  const rows = await run(
    `SELECT TOP ${LIMITE_CSV + 1} o.OPERACION_ID, o.FECHA_OPERACION, u.DEPARTAMENTO, u.DISTRITO, t.NOMBRE_CREDITO, e.NOMBRE AS ESTADO,
            o.MONTO_FINANCIADO, o.CUOTA_INICIAL, o.NUMERO_CUOTAS, o.MONTO_DESEMBOLSADO
     ${OPS_FROM} ${w.where} ORDER BY o.FECHA_OPERACION, o.OPERACION_ID`, w.p);
  const truncado = rows.length > LIMITE_CSV;
  return {
    truncado, limite: LIMITE_CSV,
    columnas: ["Operación", "Fecha", "Departamento", "Distrito", "Tipo de crédito", "Estado", "Monto financiado", "Cuota inicial", "Cuotas", "Monto desembolsado"],
    filas: rows.slice(0, LIMITE_CSV).map((x) => [
      num(x.OPERACION_ID), toISO(x.FECHA_OPERACION), x.DEPARTAMENTO, x.DISTRITO, x.NOMBRE_CREDITO, x.ESTADO,
      round2(x.MONTO_FINANCIADO), round2(x.CUOTA_INICIAL), num(x.NUMERO_CUOTAS), round2(x.MONTO_DESEMBOLSADO),
    ]),
  };
}

module.exports = { getIndicadores, getPreguntas, getProyecto, getCorreos, getBaseDatos, getOperacionesCsv, toStamp, maskEmail, META };
