const { app } = require("@azure/functions");
const { route, created } = require("../http");
const { withTx } = require("../db");
const { crearCredito } = require("../repo");
const cache = require("../cache");

app.http("creditos", {
  methods: ["POST"], authLevel: "anonymous", route: "creditos",
  handler: route(async ({ body, user, today }) => {
    const out = await withTx((q) => crearCredito(q, body, { user: user.email, today }));
    cache.invalidate();
    return created(out);
  }, { roles: ["asesor"] }),
});
