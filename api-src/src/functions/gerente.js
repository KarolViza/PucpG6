const { app } = require("@azure/functions");
const { route } = require("../http");
const { readQuery } = require("../db");
const { parseFiltros, conReintento } = require("../reportesQueries");
const G = require("../gerenteQueries");

const def = (name, path, fn) =>
  app.http(name, {
    methods: ["GET"],
    authLevel: "anonymous", // la autenticacion la hace route()/authenticate()
    route: path,
    handler: route(async (ctx) => conReintento(() => fn(ctx)), { roles: ["gerente"] }),
  });

def("indicadores", "indicadores", ({ query, today }) => G.getIndicadores(readQuery, parseFiltros(query), today));
def("preguntas", "preguntas", ({ query }) => G.getPreguntas(readQuery, parseFiltros(query)));
def("proyecto", "proyecto", ({ today }) => G.getProyecto(readQuery, today));
def("correos", "correos", () => G.getCorreos(readQuery));
def("basedatos", "basedatos", () => G.getBaseDatos(readQuery));
def("operacionescsv", "reportes/operaciones", ({ query }) => G.getOperacionesCsv(readQuery, parseFiltros(query)));
