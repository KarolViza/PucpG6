// Punto de entrada del empaquetado: registra todas las funciones.
for (const f of ["me", "dashboard", "catalogos", "clientes", "creditos", "estado", "mercado", "portal", "reportes", "gerente"]) {
  require("./src/functions/" + f + ".js");
}
