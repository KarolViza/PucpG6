// Validacion de entradas (el servidor es la autoridad; la pagina solo ayuda al usuario).
class HttpError extends Error {
  constructor(status, message, campos) {
    super(message);
    this.status = status;
    this.campos = campos || null;
  }
}

class V {
  constructor(obj, prefix = "", campos = {}) {
    this.o = obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
    this.p = prefix;
    this.campos = campos;
  }
  err(k, m) {
    const key = this.p + k;
    if (!this.campos[key]) this.campos[key] = m;
  }
  str(k, { min = 1, max = 100, required = true, re, reMsg, upper = false } = {}) {
    let v = this.o[k];
    if (typeof v === "string") v = v.replace(/\s+/g, " ").trim();
    if (v === undefined || v === null || v === "") {
      if (required) this.err(k, "Es obligatorio.");
      return null;
    }
    if (typeof v !== "string") { this.err(k, "Texto no válido."); return null; }
    if (/[\u0000-\u001F\u007F]/.test(v)) { this.err(k, "Contiene caracteres no permitidos."); return null; }
    if (v.length < min || v.length > max) { this.err(k, `Debe tener entre ${min} y ${max} caracteres.`); return null; }
    if (re && !re.test(v)) { this.err(k, reMsg || "Formato no válido."); return null; }
    return upper ? v.toUpperCase() : v;
  }
  int(k, { min = -Infinity, max = Infinity, required = true } = {}) {
    let v = this.o[k];
    if (v === undefined || v === null || v === "") {
      if (required) this.err(k, "Es obligatorio.");
      return null;
    }
    if (typeof v === "string" && /^-?\d+$/.test(v.trim())) v = Number(v);
    if (!Number.isInteger(v)) { this.err(k, "Debe ser un número entero."); return null; }
    if (v < min || v > max) { this.err(k, `Debe estar entre ${min} y ${max}.`); return null; }
    return v;
  }
  money(k, { min = 0, max = 1e9, gt0 = false, required = true } = {}) {
    let v = this.o[k];
    if (v === undefined || v === null || v === "") {
      if (required) this.err(k, "Es obligatorio.");
      return null;
    }
    if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) v = Number(v);
    if (typeof v !== "number" || !Number.isFinite(v)) { this.err(k, "Debe ser un número."); return null; }
    v = Math.round(v * 100) / 100;
    if (gt0 && v <= 0) { this.err(k, "Debe ser mayor que 0."); return null; }
    if (v < min) { this.err(k, `No puede ser menor que ${min}.`); return null; }
    if (v > max) { this.err(k, "El monto es demasiado grande."); return null; }
    return v;
  }
  date(k, { required = true, min, max, minMsg, maxMsg } = {}) {
    const v = this.o[k];
    if (v === undefined || v === null || v === "") {
      if (required) this.err(k, "Es obligatoria.");
      return null;
    }
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) { this.err(k, "Fecha no válida (AAAA-MM-DD)."); return null; }
    const d = new Date(v + "T00:00:00Z");
    if (isNaN(d) || d.toISOString().slice(0, 10) !== v) { this.err(k, "Fecha no válida."); return null; }
    if (min && v < min) { this.err(k, minMsg || `No puede ser anterior a ${min}.`); return null; }
    if (max && v > max) { this.err(k, maxMsg || `No puede ser posterior a ${max}.`); return null; }
    return v;
  }
  oneOf(k, list, { required = true } = {}) {
    let v = this.o[k];
    if (typeof v === "string") v = v.trim();
    if (v === undefined || v === null || v === "") {
      if (required) this.err(k, "Es obligatorio.");
      return null;
    }
    if (!list.includes(v)) { this.err(k, "Valor no permitido."); return null; }
    return v;
  }
  ok() { return Object.keys(this.campos).length === 0; }
}

function assertValid(v) {
  if (!v.ok()) throw new HttpError(400, "Revisa los campos marcados.", v.campos);
}

module.exports = { V, HttpError, assertValid };
