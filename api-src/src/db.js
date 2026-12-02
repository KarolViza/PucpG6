// Conexiones a Azure SQL. Credenciales SOLO desde variables de entorno.
//  - Por defecto un solo usuario (SQL_USER / SQL_PASSWORD) con SELECT + INSERT/UPDATE acotados, sin DELETE.
//  - Opcional: separar lectura y escritura definiendo SQL_WRITE_USER / SQL_WRITE_PASSWORD.
const sql = require("mssql");

const pools = {};

function cfg(user, password) {
  return {
    server: process.env.SQL_SERVER,
    database: process.env.SQL_DATABASE,
    user,
    password,
    options: { encrypt: true, trustServerCertificate: false },
    connectionTimeout: 30000,
    requestTimeout: 30000,
    pool: { max: 4, min: 0, idleTimeoutMillis: 30000 },
  };
}

function connect(name, user, password) {
  if (!pools[name]) {
    pools[name] = new sql.ConnectionPool(cfg(user, password)).connect().catch((e) => {
      pools[name] = null; // permite reintentar
      throw e;
    });
  }
  return pools[name];
}

const getPool = () => connect("read", process.env.SQL_USER, process.env.SQL_PASSWORD);
// Si no defines SQL_WRITE_USER/SQL_WRITE_PASSWORD, la escritura usa el mismo usuario (SQL_USER).
const getWritePool = () =>
  process.env.SQL_WRITE_USER
    ? connect("write", process.env.SQL_WRITE_USER, process.env.SQL_WRITE_PASSWORD)
    : connect("write", process.env.SQL_USER, process.env.SQL_PASSWORD);

function bind(req, params) {
  for (const [k, v] of Object.entries(params || {})) {
    if (v && typeof v === "object" && "__dec" in v) req.input(k, sql.Decimal(18, 2), v.__dec);
    else req.input(k, v);
  }
}

// Consulta de solo lectura -> array de filas
async function readQuery(text, params) {
  const pool = await getPool();
  const req = pool.request();
  bind(req, params);
  const r = await req.query(text);
  return r.recordset;
}

// Transaccion de escritura: fn(q) donde q(text, params) -> { rows, count }.
// Si algo falla, se revierte TODO (no quedan registros a medias).
async function withTx(fn) {
  const pool = await getWritePool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  const q = async (text, params) => {
    const req = new sql.Request(tx);
    bind(req, params);
    const r = await req.query(text);
    return { rows: r.recordset || [], count: (r.rowsAffected || []).reduce((a, b) => a + b, 0) };
  };
  try {
    const out = await fn(q);
    await tx.commit();
    return out;
  } catch (e) {
    try { await tx.rollback(); } catch (_) { /* ya revertida */ }
    throw e;
  }
}

// Registro de correos enviados (fuera de la transaccion del negocio: un fallo aqui no revierte nada).
async function logCorreo(e) {
  const pool = await getWritePool();
  const req = pool.request();
  bind(req, { p: e.para, a: e.asunto, t: e.tipo, c: e.cotizacionId, s: e.estado, e: e.error });
  await req.query("INSERT INTO G6.CORREO_LOG (PARA, ASUNTO, TIPO, COTIZACION_ID, ESTADO, ERROR) VALUES (@p, @a, @t, @c, @s, @e)");
}

module.exports = { getPool, getWritePool, readQuery, withTx, logCorreo, sql };
