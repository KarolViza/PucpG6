const { app } = require("@azure/functions");
const { route } = require("../http");

// La pagina lo llama al iniciar sesion para saber que roles tiene la cuenta.
app.http("me", {
  methods: ["GET"], authLevel: "anonymous", route: "me",
  handler: route(async ({ user }) => ({ email: user.email, name: user.name, roles: user.roles })),
});
