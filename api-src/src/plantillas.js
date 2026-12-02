// Textos de los correos (todo dato del usuario se escapa para HTML).
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const soles = (n) => "S/ " + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fechaES = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}/${y}`; };
const pct = (x) => (Number(x) * 100).toFixed(2).replace(/\.00$/, "") + " %";

function layout(titulo, intro, filas, cierre, color) {
  const tabla = filas.length
    ? `<table style="border-collapse:collapse;width:100%;margin:14px 0;font-size:14px">${filas.map(([k, v]) =>
        `<tr><td style="padding:7px 10px;border-bottom:1px solid #e3e7ee;color:#6b7390">${esc(k)}</td><td style="padding:7px 10px;border-bottom:1px solid #e3e7ee;text-align:right"><b>${esc(v)}</b></td></tr>`).join("")}</table>`
    : "";
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1d2340">
  <div style="background:${color || "#2b2f6b"};color:#fff;padding:16px 22px;border-radius:10px 10px 0 0"><b style="font-size:18px">PUCP · Grupo 6</b><div style="opacity:.85;font-size:13px">Créditos hipotecarios MIVIVIENDA</div></div>
  <div style="border:1px solid #e3e7ee;border-top:none;padding:20px 22px;border-radius:0 0 10px 10px">
    <h2 style="margin:0 0 10px;font-size:19px;color:${color || "#2b2f6b"}">${esc(titulo)}</h2>
    <p style="font-size:14px;line-height:1.5">${intro}</p>${tabla}
    <p style="font-size:13px;line-height:1.5;color:#4a5170">${cierre}</p>
  </div>
  <p style="font-size:11px;color:#8a91a8;text-align:center">Mensaje automático de una web de prueba académica. No respondas a este correo.</p></div>`;
}
const plano = (titulo, intro, filas, cierre) =>
  [titulo, "", intro, "", ...filas.map(([k, v]) => `${k}: ${v}`), "", cierre, "", "— PUCP · Grupo 6 (web de prueba académica)"].join("\n");

function build(titulo, introTxt, filas, cierreTxt, color) {
  // introTxt / cierreTxt llegan como texto plano: se escapan para el HTML.
  return {
    subject: titulo,
    text: plano(titulo, introTxt, filas, cierreTxt),
    html: layout(titulo, esc(introTxt), filas, esc(cierreTxt), color),
  };
}

function cotizacion(d) {
  return build(
    `Tu cotización estimada n.º ${d.cotizacion_id}`,
    `Hola ${d.nombre}, esta es la estimación de tu crédito hipotecario según los datos que ingresaste.`,
    [
      ["Cotización", `N.º ${d.cotizacion_id}`],
      ["Distrito de la vivienda", d.distrito],
      ["Valor de la vivienda", soles(d.valor)],
      ["Cuota inicial estimada", soles(d.cuota_inicial)],
      ["Monto a financiar", soles(d.monto)],
      ["Plazo", `${d.plazo} meses (${Math.round(d.plazo / 12)} años)`],
      ["Tasa efectiva anual referencial", pct(d.tasa_anual)],
      ["Cuota mensual estimada", soles(d.cuota_estimada)],
      ["Vigencia hasta", fechaES(d.vigencia_hasta)],
    ],
    "Es una estimación referencial: no constituye una oferta ni una aprobación. Para continuar, ingresa a la web, confirma que deseas solicitar el crédito y sube tu documentación."
  );
}

function solicitudRecibida(d) {
  return build(
    "Recibimos tu solicitud de crédito",
    `Hola ${d.nombre}, tu solicitud de crédito hipotecario se registró con éxito y ya está en evaluación.`,
    [
      ["Solicitud (cotización)", `N.º ${d.cotizacion_id}`],
      ["Monto solicitado", soles(d.monto)],
      ["Cuota mensual estimada", soles(d.cuota_estimada)],
      ["Fecha de solicitud", fechaES(d.fecha_solicitud)],
      ["Respuesta a más tardar el", fechaES(d.fecha_limite)],
    ],
    "Obtendrás una respuesta en hasta 7 días. Te avisaremos por este mismo correo si tu crédito fue aprobado o rechazado.",
    "#257de0"
  );
}

function aprobado(d) {
  return build(
    "¡Tu crédito fue APROBADO!",
    `Hola ${d.nombre}, tenemos buenas noticias: tu solicitud de crédito hipotecario fue aprobada.`,
    [
      ["Solicitud (cotización)", `N.º ${d.cotizacion_id}`],
      ["Monto aprobado", soles(d.monto)],
      ["Cuota mensual estimada", soles(d.cuota_estimada)],
      ["Plazo", `${d.plazo} meses`],
    ],
    "Un asesor se comunicará contigo para coordinar la formalización y el desembolso." + (d.motivo ? ` Observación del asesor: ${d.motivo}` : ""),
    "#14802f"
  );
}

function rechazado(d) {
  return build(
    "Tu solicitud de crédito fue RECHAZADA",
    `Hola ${d.nombre}, lamentamos informarte que tu solicitud de crédito hipotecario no fue aprobada.`,
    [
      ["Solicitud (cotización)", `N.º ${d.cotizacion_id}`],
      ["Monto solicitado", soles(d.monto)],
      ...(d.motivo ? [["Motivo", d.motivo]] : []),
    ],
    "Puedes revisar tus datos y generar una nueva cotización cuando quieras.",
    "#a12a2a"
  );
}

module.exports = { cotizacion, solicitudRecibida, aprobado, rechazado, esc, soles, fechaES };
