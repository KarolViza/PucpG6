// Utilidades pequenas compartidas por la API.
const todayLima = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Lima" });
const toISO = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const round2 = (n) => Math.round(Number(n) * 100) / 100;
// Marca un valor para enviarlo como DECIMAL(18,2) (evita imprecision de float)
const dec = (v) => ({ __dec: v });
module.exports = { todayLima, toISO, norm, round2, dec };
