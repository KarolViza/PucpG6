const { app } = require("@azure/functions");
const { route } = require("../http");
const { readQuery } = require("../db");
const { getDashboard } = require("../queries");
const { indicadoresPortal } = require("../portalQueries");
const { todayLima } = require("../util");
const cache = require("../cache");

async function fetchWithRetry() {
  try {
    return await getDashboard(readQuery);
  } catch (e) {
    // Una base serverless pausada puede fallar la primera vez mientras despierta.
    await new Promise((r) => setTimeout(r, 3000));
    return await getDashboard(readQuery);
  }
}

app.http("dashboard", {
  methods: ["GET"],
  authLevel: "anonymous", // la autenticacion la hace route()/authenticate()
  route: "dashboard",
  handler: route(async ({ user }) => {
    let data = cache.get();
    if (!data) {
      data = await fetchWithRetry();
      // Indicadores del portal: si la tabla aun no existe, el resto del dashboard sigue funcionando.
      data.portal = await indicadoresPortal(readQuery, todayLima()).catch(() => null);
      cache.set(data);
    }
    return { ...data, me: { email: user.email, name: user.name, roles: user.roles } };
  }, { roles: ["gerente"] }),
});
