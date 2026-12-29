// Read-only address for the Marketing Terminal. Gives counts and connection status only: no company, contact or key values.
//   GET /api/terminal/health            no key: is the engine up
//   GET /api/terminal/market-research   key: what is held, imports and connections
// Key: MRE_TERMINAL_KEY (at least 32 characters), sent as "Authorization: Bearer <key>" or "x-api-key".
const crypto = require("crypto");

const hash = v => crypto.createHash("sha256").update(String(v)).digest();

function allowed(req, key) {
  if (!key || key.length < 32) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "");
  const given = m ? m[1] : req.headers["x-api-key"] || "";
  return crypto.timingSafeEqual(hash(given), hash(key));
}

/** Returns [status code, body] for a request under /api/terminal/. */
function terminal(req, p, { DB, SEC, COLL, key }) {
  if (req.method !== "GET") return [405, { error: "Read only." }];
  if (p === "/api/terminal/health") return [200, { ok: true, service: "market-research-engine" }];
  if (p !== "/api/terminal/market-research") return [404, { error: "not found" }];
  if (!allowed(req, key)) return [401, { error: "unauthorized" }];

  const lastImport = target => (DB.settings.importLog || []).find(x => x.target === target)?.at ?? null;
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const signalsByStatus = {};
  for (const s of DB.signals) signalsByStatus[s.status || "new"] = (signalsByStatus[s.status || "new"] || 0) + 1;

  return [200, {
    service: "market-research-engine",
    generatedAt: new Date().toISOString(),
    counts: Object.fromEntries(COLL.map(c => [c, (DB[c] || []).length])),
    signals: { last30Days: DB.signals.filter(s => s.date >= since).length, byStatus: signalsByStatus },
    imports: Object.fromEntries(["shipments", "awards", "projects"].map(t => [t, { records: (DB[t] || []).length, lastImport: lastImport(t) }])),
    connections: Object.fromEntries(Object.entries(SEC).map(([id, s]) => [id, {
      configured: !!(Object.values(s.vals || {}).some(Boolean) || Object.values(s.secrets || {}).some(Boolean) || (s.sites || []).length),
      lastTest: s.test ? { ok: !!s.test.ok, at: s.test.at ?? null } : null,
    }])),
  }];
}

module.exports = { terminal };
