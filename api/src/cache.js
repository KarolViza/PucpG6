// Cache en memoria del dashboard (por instancia). Las escrituras la invalidan.
let entry = { ts: 0, data: null };
const TTL = () => (Number(process.env.CACHE_SECONDS) || 30) * 1000;
module.exports = {
  get() { return entry.data && Date.now() - entry.ts <= TTL() ? entry.data : null; },
  set(data) { entry = { ts: Date.now(), data }; },
  invalidate() { entry = { ts: 0, data: null }; },
};
