// Empaqueta la API + sus dependencias en UN archivo (api/dist/functions.js).
// Asi Azure no tiene que instalar ~10 000 archivos y el despliegue es pequeno y rapido.
const esbuild = require("esbuild");
esbuild.build({
  entryPoints: [__dirname + "/entry.js"],
  outfile: __dirname + "/../api/dist/functions.js",
  bundle: true, platform: "node", target: "node20", format: "cjs",
  external: ["@azure/functions", "msnodesqlv8", "msnodesqlv8/*"],
  logLevel: "info",
}).catch(() => process.exit(1));
