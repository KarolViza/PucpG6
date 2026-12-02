const { app } = require("@azure/functions");
const { route, created } = require("../http");
const { readQuery, withTx } = require("../db");
const { buscarClientes } = require("../queries");
const { crearCliente } = require("../repo");
const cache = require("../cache");

app.http("clientes", {
  methods: ["GET", "POST"], authLevel: "anonymous", route: "clientes",
  handler: route(async ({ request, query, body, user, today }) => {
    if (request.method === "GET") return { clientes: await buscarClientes(readQuery, query.get("q")) };
    const out = await withTx((q) => crearCliente(q, body, { user: user.email, today }));
    cache.invalidate();
    return created(out);
  }, { roles: ["asesor"] }),
});
