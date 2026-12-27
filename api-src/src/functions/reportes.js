const { app } = require("@azure/functions");
const { route } = require("../http");
const { readQuery } = require("../db");
const { getReportes, parseFiltros, conReintento } = require("../reportesQueries");

// GET /api/reportes?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&departamento=&distrito=&estado=&opciones=1
app.http("reportes", {
  methods: ["GET"],
  authLevel: "anonymous", // la autenticacion la hace route()/authenticate()
  route: "reportes",
  handler: route(async ({ query }) => {
    const f = parseFiltros(query);
    const conOpciones = !!(query && query.get && query.get("opciones"));
    return await conReintento(() => getReportes(readQuery, f, { conOpciones }));
  }, { roles: ["gerente"] }),
});
