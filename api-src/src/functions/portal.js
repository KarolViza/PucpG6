const { app } = require("@azure/functions");
const { route, created } = require("../http");
const { readQuery, withTx } = require("../db");
const P = require("../portal");
const PQ = require("../portalQueries");
const { notificar } = require("../notificar");
const cache = require("../cache");

const BODY_DOC = 5 * 1024 * 1024; // 3 MB de archivo en base64 + margen

// ---------- CLIENTE (cualquier cuenta con sesion; solo ve y toca lo suyo) ----------
app.http("misSolicitudes", {
  methods: ["GET"], authLevel: "anonymous", route: "mis-solicitudes",
  handler: route(async ({ user, today }) => PQ.misSolicitudes(readQuery, user.email, today)),
});

app.http("cotizar", {
  methods: ["POST"], authLevel: "anonymous", route: "cotizaciones",
  handler: route(async ({ body, user, today }) => {
    const { data, mail } = await withTx((q) => P.crearCotizacion(q, body, { user: user.email, email: user.email, today }));
    cache.invalidate();
    return created({ ...data, correo_enviado: await notificar("cotizacion", mail) });
  }),
});

app.http("subirDoc", {
  methods: ["POST"], authLevel: "anonymous", route: "solicitudes/{id}/documentos",
  handler: route(async ({ params, body, user, today }) =>
    created(await withTx((q) => P.subirDocumento(q, params.id, body, { user: user.email, email: user.email, today }))),
  { maxBody: BODY_DOC }),
});

app.http("borrarDoc", {
  methods: ["DELETE"], authLevel: "anonymous", route: "documentos/{id}",
  handler: route(async ({ params, user, today }) =>
    withTx((q) => P.borrarDocumento(q, params.id, { user: user.email, email: user.email, today }))),
});

app.http("enviarSolicitud", {
  methods: ["POST"], authLevel: "anonymous", route: "solicitudes/{id}/enviar",
  handler: route(async ({ params, user, today }) => {
    const { data, mail } = await withTx((q) => P.enviarSolicitud(q, params.id, { user: user.email, email: user.email, today }));
    cache.invalidate();
    return created({ ...data, correo_enviado: await notificar("solicitud", mail) });
  }),
});

// Descarga: el dueño o un asesor. El archivo viaja en base64 dentro del JSON.
app.http("verDoc", {
  methods: ["GET"], authLevel: "anonymous", route: "documentos/{id}",
  handler: route(async ({ params, user }) => PQ.documento(readQuery, params.id, user.email, user.roles.includes("asesor"))),
});

// ---------- ASESOR ----------
app.http("bandeja", {
  methods: ["GET"], authLevel: "anonymous", route: "solicitudes",
  handler: route(async ({ query, today }) => PQ.bandeja(readQuery, query.get("ver"), today), { roles: ["asesor"] }),
});

app.http("decidir", {
  methods: ["POST"], authLevel: "anonymous", route: "solicitudes/{id}/decision",
  handler: route(async ({ params, body, user, today }) => {
    const { data, mail } = await withTx((q) => P.decidir(q, params.id, body, { user: user.email, today }));
    cache.invalidate();
    return { ...data, correo_enviado: await notificar(mail.tipo, mail.datos) };
  }, { roles: ["asesor"] }),
});
