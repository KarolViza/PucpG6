// Reglas de negocio del flujo de un credito (por nombre de estado, sin tildes ni mayusculas).
const { norm } = require("./util");

const TRANSICIONES = {
  "en evaluacion": ["aprobado", "rechazado", "desistido"],
  "aprobado": ["desembolsado", "desistido"],
  // Rechazado, Desistido y Desembolsado son estados finales.
};

const siguientes = (actual) => TRANSICIONES[norm(actual)] || [];
const puedeIrA = (actual, nuevo) => siguientes(actual).includes(norm(nuevo));
const esDesembolsado = (nombre) => norm(nombre) === "desembolsado";

module.exports = { siguientes, puedeIrA, esDesembolsado };
