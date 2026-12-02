const { app } = require("@azure/functions");
const { route } = require("../http");
const { readQuery } = require("../db");
const { getCatalogos, getPendientes } = require("../queries");

// Cualquier cuenta con sesion puede ver distritos y tipos de credito (los usa el formulario de cotizacion).
// El detalle de mercado y los estados internos solo se entregan al personal.
app.http("catalogos", {
  methods: ["GET"], authLevel: "anonymous", route: "catalogos",
  handler: route(async ({ user }) => {
    const cat = await getCatalogos(readQuery);
    if (user.roles.includes("asesor") || user.roles.includes("gerente")) return cat;
    return { tipos_credito: cat.tipos_credito, distritos: cat.distritos };
  }),
});

app.http("pendientes", {
  methods: ["GET"], authLevel: "anonymous", route: "operaciones/pendientes",
  handler: route(async () => {
    const cat = await getCatalogos(readQuery);
    return { operaciones: await getPendientes(readQuery, cat.estados) };
  }, { roles: ["asesor"] }),
});
