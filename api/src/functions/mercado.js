const { app } = require("@azure/functions");
const { route } = require("../http");
const { withTx } = require("../db");
const { guardarMercado } = require("../repo");
const cache = require("../cache");

app.http("mercado", {
  methods: ["POST"], authLevel: "anonymous", route: "mercado",
  handler: route(async ({ body, user, today }) => {
    const out = await withTx((q) => guardarMercado(q, body, { user: user.email, today }));
    cache.invalidate();
    return out;
  }, { roles: ["asesor"] }),
});
