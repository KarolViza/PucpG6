const { app } = require("@azure/functions");
const { route } = require("../http");
const { withTx } = require("../db");
const { cambiarEstado } = require("../repo");
const { registrarDecisionSiPortal } = require("../portal");
const { notificar } = require("../notificar");
const { norm } = require("../util");
const cache = require("../cache");

app.http("estado", {
  methods: ["POST"], authLevel: "anonymous", route: "operaciones/{id}/estado",
  handler: route(async ({ params, body, user, today }) => {
    const ctx = { user: user.email, today };
    const { out, mail } = await withTx(async (q) => {
      const out = await cambiarEstado(q, params.id, body, ctx);
      return { out, mail: await registrarDecisionSiPortal(q, out.operacion_id, out.estado, null, ctx) };
    });
    cache.invalidate();
    // Si la operacion nacio en el portal y se aprobo/rechazo desde esta pantalla, tambien se avisa al cliente.
    return mail ? { ...out, correo: await notificar(mail.tipo, mail.datos) } : out;
  }, { roles: ["asesor"] }),
});
