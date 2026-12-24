// Local backend for the TRITORC Market Research Engine. No dependencies. Run: node server.js  ->  http://localhost:5177
// Data lives in ./data/db.json. Secrets live in ./data/secrets.json (this machine only, never sent to the browser).
const http = require("http"), fs = require("fs"), path = require("path");
const IMP = require("./import.js"), PARSED = new Map();
const PORT = +process.env.PORT || 5177, ROOT = __dirname, DATA = process.env.DATA_DIR || path.join(ROOT, "data"), PUB = path.join(ROOT, "public");
const COLL = ["erpCache", "orgs", "locations", "projects", "signals", "hiring", "watchlist", "rules", "seo", "shipments", "awards", "market"];
fs.mkdirSync(DATA, { recursive: true });

const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch { return d; } };
const wr = (f, v) => { const p = path.join(DATA, f), t = p + ".tmp"; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, p); };
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);

let DB = rd("db.json", null);
if (!DB) {
  DB = { settings: {} }; COLL.forEach(c => DB[c] = []);
  DB.orgs.push({ id: "me", type: "own", name: "TRITORC", website: "tritorc.com", aliases: "", owner: "", lastOrder: "", spend12: 0, wallet: 0, openQuotes: 0, products: "", lostTo: "" });
  wr("db.json", DB);
}
COLL.forEach(c => DB[c] = DB[c] || []); DB.settings = DB.settings || {};
const save = () => wr("db.json", DB);

// ---------- secrets ----------
let SEC = rd("secrets.json", {});
const hint = v => "••••" + (String(v).length >= 8 ? String(v).slice(-4) : "");
const SECRET_KEYS = new Set(["key", "secret", "token", "clientSecret", "appSecret", "adsToken", "metaToken", "serpKey", "webhook", "shared"]);
const sec = id => SEC[id] || (SEC[id] = { vals: {}, secrets: {}, sites: [], test: null });
function publicConn() {
  const out = {};
  for (const [id, s] of Object.entries(SEC)) {
    const hints = {}; for (const [k, v] of Object.entries(s.secrets || {})) if (v) hints[k] = hint(v);
    out[id] = { vals: s.vals || {}, hints, sites: (s.sites || []).map(x => ({ id: x.id, name: x.name, url: x.url, keyHint: x.key ? hint(x.key) : "", secretHint: x.secret ? hint(x.secret) : "" })), test: s.test || null };
  }
  return out;
}

// ---------- http helpers ----------
const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY" }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
const body = req => new Promise(r => { let b = ""; req.on("data", c => b += c); req.on("end", () => { try { r(b ? JSON.parse(b) : {}); } catch { r({}); } }); });
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };

// ---------- connectors ----------
const dayStr = d => new Date(d).toISOString().slice(0, 10);
const decode = s => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<[^>]+>/g, "").trim();
async function rss(url) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (market-research-engine)" }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("Feed answered " + r.status);
  const x = await r.text(), items = [];
  for (const m of x.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const g = t => (m[1].match(new RegExp("<" + t + "[^>]*>([\\s\\S]*?)</" + t + ">")) || [])[1] || "";
    items.push({ title: decode(g("title")), link: decode(g("link")), date: g("pubDate") ? dayStr(g("pubDate")) : dayStr(Date.now()), source: decode(g("source")) });
  }
  return items;
}
const newsUrl = q => "https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=en-IN&gl=IN&ceid=IN:en";
function classify(t) {
  t = t.toLowerCase();
  if (/tender|rfq|bid\b/.test(t)) return ["Tender", "tender", 5];
  if (/award|wins|won |contract/.test(t)) return ["Project win", "news", 4];
  if (/shutdown|turnaround/.test(t)) return ["Shutdown", "news", 4];
  if (/hiring|recruit|vacanc/.test(t)) return ["Hiring", "news", 3];
  if (/new plant|facility|expan|opens|inaugurat|investment/.test(t)) return ["Expansion", "news", 4];
  return ["News mention", "news", 2];
}
function addSignals(orgId, items) {
  const have = new Set(DB.signals.map(s => s.source).filter(Boolean)), out = [];
  for (const it of items.slice(0, 15)) {
    if (!it.link || have.has(it.link)) continue;
    const [type, srcType, fit] = classify(it.title);
    const s = { id: uid(), orgId, date: it.date, type, title: it.title, source: it.link, srcType, confidence: "likely", valueUsd: 0, fit, status: "new", owner: "", routed: "", firstContact: "" };
    DB.signals.push(s); out.push(s); have.add(it.link);
  }
  if (out.length) save();
  return out;
}

async function erpFetch(site, p) {
  const r = await fetch(site.url.replace(/\/$/, "") + p, { headers: { Authorization: `token ${site.key}:${site.secret}` }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`ERP Next answered ${r.status} for ${p.split("?")[0]}`);
  return (await r.json()).data || [];
}
const q = o => encodeURIComponent(JSON.stringify(o));
async function erpCustomers(lookback) {
  const sites = (sec("erpnext").sites || []).filter(s => s.url && s.key && s.secret);
  if (!sites.length) throw new Error("ERP Next is not set up. Add the site in Connections.");
  const from = new Date(); from.setMonth(from.getMonth() - (lookback || 12)); const f = dayStr(from), byId = {};
  for (const site of sites) {
    const cust = await erpFetch(site, `/api/resource/Customer?fields=${q(["name", "customer_name", "owner", "customer_group"])}&limit_page_length=0`);
    const inv = await erpFetch(site, `/api/resource/Sales Invoice?fields=${q(["customer", "posting_date", "base_net_total", "base_grand_total"])}&filters=${q([["docstatus", "=", 1], ["posting_date", ">=", f]])}&limit_page_length=0`);
    const quo = await erpFetch(site, `/api/resource/Quotation?fields=${q(["party_name", "status"])}&filters=${q([["docstatus", "=", 1], ["status", "in", ["Open", "Draft"]]])}&limit_page_length=0`).catch(() => []);
    for (const c of cust) byId[c.name] = byId[c.name] || { erpId: c.name, name: c.customer_name || c.name, owner: "", lastOrder: "", spend12: 0, openQuotes: 0, products: "", lostTo: "" };
    for (const i of inv) { const r = byId[i.customer]; if (!r) continue; r.spend12 += +i.base_net_total || +i.base_grand_total || 0; if (i.posting_date > r.lastOrder) r.lastOrder = i.posting_date; }
    for (const x of quo) { const r = byId[x.party_name]; if (r) r.openQuotes++; }
  }
  return Object.values(byId).map(r => ({ ...r, spend12: Math.round(r.spend12) }));
}

const NEEDS = {
  volza: "Volza is not connected on this machine yet.",
  palladium: "Palladium has no API on this setup yet. Import its export instead.",
  projectstoday: "Projects Today has no API on this setup yet. Import its export instead.",
  semrush: "SEMrush key not set up.", ahrefs: "Ahrefs key not set up.", ai: "Claude key not set up."
};
// ---------- Ahrefs (API v3, bearer token). Results are cached for 12 hours so refreshing does not burn API units ----------
const AH_CACHE = new Map();
async function ahGet(p, params) {
  const key = sec("ahrefs").secrets.key; if (!key) throw new Error(NEEDS.ahrefs);
  const url = "https://api.ahrefs.com/v3/" + p + "?" + new URLSearchParams(params);
  const cacheable = !p.startsWith("subscription-info"), hit = cacheable && AH_CACHE.get(url + "|" + key.slice(-6)); if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.v;
  const r = await fetch(url, { headers: { Authorization: "Bearer " + key, Accept: "application/json" }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? "Ahrefs refused the token (" + r.status + "). Check it is an API v3 token on a plan with API access." : "Ahrefs answered " + r.status + (j.error ? ": " + (j.error.message || j.error) : ""));
  if (cacheable) AH_CACHE.set(url + "|" + key.slice(-6), { at: Date.now(), v: j }); return j;
}
async function ahrefsOverview(domain) {
  const target = String(domain || "").trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[\/?#].*$/, ""); if (!target) throw new Error("No domain given");
  const iso = d => d.toISOString().slice(0, 10), now = new Date(), ago = new Date(now - 30 * 864e5), base = { target, mode: "subdomains" };
  const [dr, bl, cur, prev] = await Promise.all([
    ahGet("site-explorer/domain-rating", { target, date: iso(now) }),
    ahGet("site-explorer/backlinks-stats", { ...base, date: iso(now) }),
    ahGet("site-explorer/metrics", { ...base, date: iso(now) }),
    ahGet("site-explorer/metrics", { ...base, date: iso(ago) }).catch(() => null)
  ]);
  const t = cur.metrics?.org_traffic || 0, t0 = prev?.metrics?.org_traffic || 0;
  return { dr: Math.round(dr.domain_rating?.domain_rating || 0), backlinks: bl.metrics?.live || 0, refDomains: bl.metrics?.live_refdomains || 0, traffic: t, kwCount: cur.metrics?.org_keywords || 0, change: t0 ? Math.round((t - t0) / t0 * 1000) / 10 : 0 };
}
// Ask Claude is limited to 10 questions per person per day (kept in memory, so a server restart resets it)
const ASK_LIMIT = 10, ASK_USE = new Map();
function askUse(me) { const day = dayStr(new Date()), key = (me && me.id || "anon") + "|" + day; if (!ASK_USE.has(key)) { for (const k of ASK_USE.keys()) if (!k.endsWith("|" + day)) ASK_USE.delete(k); ASK_USE.set(key, { n: 0 }); } return ASK_USE.get(key); }
// Tritorc Content Engine (read-only). Address and key come from Connections, or CE_BASE / CE_TERMINAL_KEY env vars.
async function ceGet(p) {
  const c = sec("content"), base = (c.vals.url || process.env.CE_BASE || "https://content.tritorc.com").replace(/\/+$/, ""), key = c.secrets.key || process.env.CE_TERMINAL_KEY;
  const h = { Accept: "application/json" }; if (key && p !== "health") h.Authorization = "Bearer " + key;
  const r = await fetch(base + "/api/terminal/" + p, { headers: h, signal: AbortSignal.timeout(30000) });
  if (r.status === 401 || r.status === 403) throw new Error("Content Engine refused the key (" + r.status + ")");
  if (!r.ok) throw new Error("Content Engine answered " + r.status);
  return r.json();
}
// Short digest of what the Content Engine knows (recent changes, customer questions, competitor moves, content ideas). Cached 15 minutes; never throws.
let CE_CACHE = { at: 0, d: null };
async function ceDigest() {
  if (CE_CACHE.d && Date.now() - CE_CACHE.at < 15 * 60e3) return CE_CACHE.d;
  try {
    const j = await ceGet("content-engine/full?sections=changes,collections"), S = j.sections || {}, col = (S.collections || {}).data || {}, ch = (S.changes || {}).data || [];
    const d = {
      at: new Date().toISOString(),
      changes: ch.slice(0, 20).map(x => ({ date: x.date, type: x.type, text: String(x.text || "").slice(0, 200) })),
      voc: (col.voc || []).slice().sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, 14).map(x => ({ topic: x.topic, type: x.type, count: x.count, chg: x.chg, region: x.region })),
      compAds: (col.compAds || []).slice(0, 6).map(x => ({ comp: x.comp, plat: x.plat, angle: String(x.angle || "").slice(0, 200), regions: x.regions })),
      compPosts: (col.compPosts || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 6).map(x => ({ comp: x.comp, channel: x.channel, title: x.title, date: x.date })),
      ideas: (col.ideas || []).slice(0, 8).map(x => ({ topic: x.topic, product: x.product, region: x.region, evidence: x.evidence })),
      counts: Object.fromEntries(Object.entries(col).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0]))
    };
    CE_CACHE = { at: Date.now(), d };
    return d;
  } catch (e) { return CE_CACHE.d; }
}
async function ceText() {
  const d = await ceDigest(); if (!d) return "";
  const L = ["", "", "FROM THE CONTENT ENGINE (Tritorc's own marketing data, refreshed " + d.at.slice(0, 16).replace("T", " ") + " UTC; use it alongside the data above)"];
  if (d.changes.length) { L.push("Recent changes:"); d.changes.forEach(x => L.push("- " + x.date + " [" + x.type + "] " + x.text)); }
  if (d.voc.length) { L.push("What customers ask about (support, calls):"); d.voc.forEach(x => L.push("- " + x.topic + " (" + x.type + ", " + x.count + " times" + (x.chg ? ", " + (x.chg > 0 ? "+" : "") + x.chg + "%" : "") + ", " + x.region + ")")); }
  if (d.compAds.length) { L.push("Competitor ads:"); d.compAds.forEach(x => L.push("- " + x.comp + " on " + x.plat + ": " + x.angle)); }
  if (d.compPosts.length) { L.push("Competitor posts:"); d.compPosts.forEach(x => L.push("- " + x.date + " " + x.comp + " (" + x.channel + "): " + x.title)); }
  if (d.ideas.length) { L.push("Content ideas the engine suggests:"); d.ideas.forEach(x => L.push("- " + x.topic + (x.evidence ? " (" + x.evidence + ")" : ""))); }
  return L.join("\n");
}
async function connector(name, action, b, me) {
  if (name === "content" && action === "digest") { const d = await ceDigest(); if (!d) throw new Error("Content Engine is not reachable or the key is missing. Check Connections."); return d; }
  if (name === "content" && ["health", "summary", "full"].includes(action)) return await ceGet(action === "health" ? "health" : action === "summary" ? "content-engine" : "content-engine/full");
  if (name === "ahrefs" && action === "domain-overview") return await ahrefsOverview(b.domain);
  if (name === "crawler" && action === "snapshot") {
    const o = DB.orgs.find(x => x.id === b.orgId); if (!o) throw new Error("Unknown account");
    const items = await rss(newsUrl(`"${o.name}"` + (o.website ? "" : "")));
    return { signals: addSignals(o.id, items) };
  }
  if (name === "erpnext" && action === "customers") return { customers: await erpCustomers(b.lookbackMonths) };
  if (name === "news" && action === "refresh") {
    let n = 0; for (const o of DB.orgs.filter(x => ["competitor", "customer", "prospect"].includes(x.type))) n += addSignals(o.id, await rss(newsUrl(`"${o.name}"`))).length;
    return { saved: n };
  }
  if (name === "ai" && action === "ask-status") { const u = askUse(me); return { used: u.n, limit: ASK_LIMIT, left: Math.max(0, ASK_LIMIT - u.n) }; }
  if (name === "ai" && action === "ask") {
    const k = sec("claude").secrets.key; if (!k) throw new Error(NEEDS.ai);
    const question = String(b.question || "").trim().slice(0, 2000); if (!question) throw new Error("Type a question first.");
    const u = askUse(me); if (u.n >= ASK_LIMIT) throw Object.assign(new Error("You have used your " + ASK_LIMIT + " questions for today. It resets tomorrow."), { code: 429 });
    const hist = (Array.isArray(b.history) ? b.history : []).filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim()).slice(-8).map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
    while (hist.length && hist[0].role !== "user") hist.shift();
    const msgs = []; for (const m of hist) { if (msgs.length && msgs[msgs.length - 1].role === m.role) msgs[msgs.length - 1].content += "\n" + m.content; else msgs.push(m); }
    if (msgs.length && msgs[msgs.length - 1].role === "user") msgs.pop();
    msgs.push({ role: "user", content: question });
    u.n++; // counted before the call so parallel clicks cannot skip the limit; given back if Claude fails
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": k, "anthropic-version": "2023-06-01", "content-type": "application/json" }, signal: AbortSignal.timeout(60000), body: JSON.stringify({ model: sec("claude").vals.model || "claude-sonnet-5-5", max_tokens: 1000, system: "You are the analyst inside Tritorc's Market Research Engine, chatting with a colleague. Answer using ONLY the data below, which is what they see on screen. Be concrete: name companies, figures and dates from the data. If the data does not contain the answer, say so plainly and say what data would. Keep it short and conversational: a few short paragraphs or simple '- ' bullet lists, no headings, bold only for key names or numbers. Money in the data is in US dollars.\n\nDATA\n" + String(b.context || "").slice(0, 30000) + await ceText(), messages: msgs }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error?.message || "Claude answered " + r.status);
      return { text: (j.content || []).map(c => c.text).join(""), used: u.n, limit: ASK_LIMIT, left: Math.max(0, ASK_LIMIT - u.n) };
    } catch (e) { u.n = Math.max(0, u.n - 1); throw e; }
  }
  if (name === "ai" && action === "weekly-brief") {
    const k = sec("claude").secrets.key; if (!k) throw new Error(NEEDS.ai);
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": k, "anthropic-version": "2023-06-01", "content-type": "application/json" }, signal: AbortSignal.timeout(90000), body: JSON.stringify({ model: sec("claude").vals.model || "claude-sonnet-5-5", max_tokens: 2500, messages: [{ role: "user", content: "Write a short weekly market brief for a sales team from this data. Plain language, no hype. Use short sections with plain headings and '- ' bullets. Do not use markdown symbols such as #, ** or *. Include a short section called From the Content Engine when that data is present. Finish every sentence.\n\n" + String(b.text || "").slice(0, 20000) + await ceText() }] }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || "Claude answered " + r.status);
    return { text: (j.content || []).map(c => c.text).join(""), cut: j.stop_reason === "max_tokens" };
  }
  throw Object.assign(new Error(NEEDS[name] || `${name}/${action} is not available locally yet.`), { code: 501 });
}

async function testConn(id) {
  const s = sec(id);
  try {
    if (id === "erpnext") { const site = s.sites.find(x => x.url && x.key && x.secret); if (!site) return { ok: false, message: "No complete site" }; const r = await erpFetch(site, "/api/resource/Customer?limit_page_length=1"); return { ok: true, message: "Connected. Customers readable." }; }
    if (id === "content") { const h = await ceGet("health"); await ceGet("content-engine"); return { ok: true, message: "Connected. " + (h.collections ?? "?") + " collections, key accepted." }; }
    if (id === "news") { const f = (s.vals.feeds || "").split(",")[0].trim(); const items = await rss(f || newsUrl("torque wrench")); return { ok: true, message: `Feed readable, ${items.length} items.` }; }
    if (id === "ahrefs") { const j = await ahGet("subscription-info/limits-and-usage", {}); const u = j.limits_and_usage || j; return { ok: true, message: "Token accepted." + (u.subscription ? " Plan: " + u.subscription + "." : "") + (u.units_limit_workspace != null ? " Units used " + (u.units_usage_workspace ?? 0) + " of " + u.units_limit_workspace + "." : "") }; }
    if (id === "claude") { const k = s.secrets.key; const r = await fetch("https://api.anthropic.com/v1/models", { headers: { "x-api-key": k, "anthropic-version": "2023-06-01" } }); return { ok: r.ok, message: r.ok ? "Key accepted." : "Key refused (" + r.status + ")" }; }
  } catch (e) { return { ok: false, message: e.message }; }
  return { ok: null, message: "Saved. A live test for this service is not built into the local server yet." };
}

// ---------- reports from real data ----------
const monday = d => { const x = new Date(d); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return dayStr(x); };
const bKey = (d, g) => g === "day" ? dayStr(d) : g === "week" ? monday(d) : dayStr(d).slice(0, 7) + "-01";
function reports(m, from, to, g) {
  const inR = d => d && d >= from && d <= to, map = new Map(), add = (d, v) => { if (inR(d)) map.set(bKey(d, g), (map.get(bKey(d, g)) || 0) + v); };
  const sg = DB.signals;
  if (m === "sig") sg.forEach(s => add(s.date, 1));
  else if (m === "ver") sg.filter(s => ["verified", "sent"].includes(s.status)).forEach(s => add(s.date, 1));
  else if (m === "sent") sg.filter(s => s.status === "sent").forEach(s => add(s.date, 1));
  else if (m === "ship") DB.shipments.forEach(s => add(s.date, 1));
  else if (m === "imp") DB.shipments.forEach(s => add(s.date, +s.valueUsd || 0));
  else if (m === "cmp") sg.filter(s => (DB.orgs.find(o => o.id === s.orgId) || {}).type === "competitor").forEach(s => add(s.date, 1));
  else { // snapshot-style measures: one current value
    const v = m === "proj" ? DB.projects.length : m === "cust" ? DB.orgs.filter(o => o.type === "customer").length : m === "gap" ? DB.orgs.reduce((a, o) => a + Math.max(0, (+o.wallet || 0) - (+o.spend12 || 0)), 0) : 0;
    return v ? [{ t: bKey(to, g), v }] : [];
  }
  return [...map].sort().map(([t, v]) => ({ t, v }));
}

// ---------- users, sessions, access ----------
const crypto = require("crypto");
const TABS = ["overview", "accounts", "signals", "projects", "coverage", "competitors", "trade", "sizing", "waterfall", "watchlist", "brief", "reports", "sources", "import"];
const policyErr = p => (typeof p !== "string" || p.length < 8) ? "Password must be at least 8 characters." : !/[a-z]/.test(p) ? "Password needs a lowercase letter." : !/[A-Z]/.test(p) ? "Password needs an uppercase letter." : null;
const hashPw = (pw, salt = crypto.randomBytes(16).toString("hex")) => ({ salt, hash: crypto.scryptSync(pw, salt, 64).toString("hex") });
const checkPw = (u, pw) => { const h = crypto.scryptSync(String(pw), u.salt, 64), b = Buffer.from(u.hash, "hex"); return b.length === h.length && crypto.timingSafeEqual(b, h); };
function tempPw() {
  const U = "ABCDEFGHJKLMNPQRSTUVWXYZ", L = "abcdefghijkmnpqrstuvwxyz", D = "23456789", pick = s => s[crypto.randomInt(s.length)];
  const a = [pick(U), pick(U), pick(L), pick(L), pick(L), pick(L), pick(D), pick(D), ...Array.from({ length: 2 }, () => pick(U + L + D))];
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a.join("");
}
let USERS = rd("users.json", null);
const saveUsers = () => wr("users.json", USERS);
if (!USERS || !USERS.users || !USERS.users.length) {
  const t = tempPw(); USERS = { users: [{ id: uid(), username: "admin", name: "Administrator", role: "admin", ...hashPw(t), mustChange: true, tabs: TABS, canEdit: true, active: true, created: new Date().toISOString(), lastLogin: "" }] };
  saveUsers();
  try { fs.writeFileSync(path.join(DATA, "ADMIN-TEMP-PASSWORD.txt"), `username: admin\ntemporary password: ${t}\nYou must change it at first sign-in. Delete this file after.\n`, { mode: 0o600 }); } catch {}
  console.log("First run: admin account created. Temporary password is in " + path.join(DATA, "ADMIN-TEMP-PASSWORD.txt"));
}
const pubUser = u => ({ id: u.id, username: u.username, name: u.name, email: u.email || "", role: u.role, mustChange: !!u.mustChange, tabs: u.role === "admin" ? TABS : (u.tabs || []), canEdit: u.role === "admin" || !!u.canEdit, active: u.active !== false, lastLogin: u.lastLogin || "", created: u.created || "" });
const SESS = new Map(), FAILS = new Map(), TTL = 12 * 3600e3;
const cookies = req => Object.fromEntries((req.headers.cookie || "").split(";").map(c => c.trim().split(/=(.*)/s).slice(0, 2)).filter(x => x[0]));
function sessionUser(req) {
  const t = cookies(req).mre_sid, s = t && SESS.get(t); if (!s) return null;
  if (s.exp < Date.now()) { SESS.delete(t); return null; }
  const u = USERS.users.find(x => x.id === s.uid); if (!u || u.active === false) { SESS.delete(t); return null; }
  s.exp = Date.now() + TTL; return u;
}
const killSessions = (id, keep) => { for (const [t, s] of SESS) if (s.uid === id && t !== keep) SESS.delete(t); };
const clientIp = req => req.headers["cf-connecting-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress;
const isHttps = req => req.headers["x-forwarded-proto"] === "https" || /"https"/.test(req.headers["cf-visitor"] || "");
const setCookie = (res, req, val, maxAge) => res.setHeader("Set-Cookie", `mre_sid=${val}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}` + (isHttps(req) ? "; Secure" : ""));
const sendJ = (res, code, b) => send(res, code, b);
const cleanTabs = t => Array.isArray(t) ? t.filter(x => TABS.includes(x)) : [];
const admins = () => USERS.users.filter(u => u.role === "admin" && u.active !== false);

// Email sign-in codes (otp.js), sent through Brevo. Needs BREVO_API_KEY and AUTH_SENDER_EMAIL (several separated by commas are tried in order);
// without them the sign-in page shows only the password. A code from the person's own inbox stands in for a temporary password.
const SENDERS = String(process.env.AUTH_SENDER_EMAIL || "").split(",").map(x => x.trim()).filter(Boolean);
async function codeMail(to, m) {
  let err;
  for (const email of SENDERS) try {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": process.env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ sender: { name: "TRITORC", email }, to: [{ email: to }], subject: m.subject, htmlContent: m.html, textContent: m.text, tags: ["tritorc-sign-in"] }) });
    if (r.ok) return; err = new Error("Brevo HTTP " + r.status);
  } catch (e) { err = e; }
  throw err;
}
const OTP = require("./otp.js")({ app: "TRITORC Market Research Engine", users: () => USERS.users, active: u => u.active !== false, ready: () => !!process.env.BREVO_API_KEY && SENDERS.length > 0, mail: codeMail });
const viaCode = req => (SESS.get(cookies(req).mre_sid) || {}).via === "otp";
const asUser = (u, byCode) => byCode ? { ...pubUser(u), mustChange: false } : pubUser(u);

async function authRoute(req, res, seg, m, me) {
  const a = seg[1];
  if (a === "otp") {
    if (!seg[2] && m === "GET") return sendJ(res, 200, { on: OTP.on() });
    if (seg[2] === "send" && m === "POST") { const b = await body(req), r = OTP.send(b.email, clientIp(req)); return sendJ(res, r.status, r.body); }
    if (seg[2] === "verify" && m === "POST") {
      const b = await body(req), r = OTP.verify(b.email, b.code, clientIp(req)); if (!r.user) return sendJ(res, r.status, { error: r.error });
      const t = crypto.randomBytes(32).toString("hex"); SESS.set(t, { uid: r.user.id, exp: Date.now() + TTL, via: "otp" });
      r.user.lastLogin = new Date().toISOString(); saveUsers(); setCookie(res, req, t, TTL / 1000); return sendJ(res, 200, { user: asUser(r.user, true) });
    }
    return sendJ(res, 404, { error: "not found" });
  }
  if (a === "login" && m === "POST") {
    const b = await body(req), name = String(b.username || "").trim().toLowerCase(), key = clientIp(req) + "|" + name, f = FAILS.get(key);
    if (f && f.until > Date.now()) return sendJ(res, 429, { error: "Too many attempts. Try again in a few minutes." });
    const u = USERS.users.find(x => x.username === name);
    if (!u || u.active === false || !checkPw(u, b.password || "")) { const n = ((f && f.n) || 0) + 1; FAILS.set(key, { n, until: n >= 5 ? Date.now() + 10 * 60e3 : 0 }); return sendJ(res, 401, { error: "Wrong username or password." }); }
    FAILS.delete(key); const t = crypto.randomBytes(32).toString("hex"); SESS.set(t, { uid: u.id, exp: Date.now() + TTL });
    u.lastLogin = new Date().toISOString(); saveUsers(); setCookie(res, req, t, TTL / 1000); return sendJ(res, 200, { user: pubUser(u) });
  }
  if (a === "logout" && m === "POST") { const t = cookies(req).mre_sid; if (t) SESS.delete(t); setCookie(res, req, "", 0); return sendJ(res, 200, { ok: true }); }
  if (a === "me" && m === "GET") return me ? sendJ(res, 200, { user: asUser(me, viaCode(req)) }) : sendJ(res, 401, { error: "auth" });
  if (a === "password" && m === "POST") {
    if (!me) return sendJ(res, 401, { error: "auth" });
    const b = await body(req); if (!checkPw(me, b.current || "")) return sendJ(res, 400, { error: "Current password is wrong." });
    const e = policyErr(b.next); if (e) return sendJ(res, 400, { error: e });
    if (b.next === b.current) return sendJ(res, 400, { error: "Choose a different password from the current one." });
    Object.assign(me, hashPw(b.next), { mustChange: false }); saveUsers(); killSessions(me.id, cookies(req).mre_sid); return sendJ(res, 200, { user: pubUser(me) });
  }
  return sendJ(res, 404, { error: "not found" });
}

async function usersRoute(req, res, seg, m, me) {
  const id = seg[1], u = id && USERS.users.find(x => x.id === id);
  if (!id && m === "GET") return sendJ(res, 200, { users: USERS.users.map(pubUser), tabs: TABS });
  if (!id && m === "POST") {
    const b = await body(req), name = String(b.username || "").trim().toLowerCase();
    if (!/^[a-z0-9._@-]{3,40}$/.test(name)) return sendJ(res, 400, { error: "Username: 3 to 40 letters, numbers or . _ @ -" });
    if (USERS.users.some(x => x.username === name)) return sendJ(res, 400, { error: "That username already exists." });
    const em = OTP.check(b.email); if (em.error) return sendJ(res, 400, { error: em.error });
    let pw = b.password ? String(b.password) : tempPw(); const e = policyErr(pw); if (e) return sendJ(res, 400, { error: e });
    const n = { id: uid(), username: name, name: String(b.name || name).trim().slice(0, 80), email: em.email, role: b.role === "admin" ? "admin" : "user", ...hashPw(pw), mustChange: true, tabs: cleanTabs(b.tabs), canEdit: !!b.canEdit, active: true, created: new Date().toISOString(), lastLogin: "" };
    USERS.users.push(n); saveUsers(); return sendJ(res, 200, { user: pubUser(n), tempPassword: pw });
  }
  if (!u) return sendJ(res, 404, { error: "User not found." });
  if (!seg[2] && m === "PUT") {
    const b = await body(req), role = b.role === "admin" ? "admin" : "user", active = b.active !== false;
    if (u.id === me.id && (role !== "admin" || !active)) return sendJ(res, 400, { error: "You cannot remove your own admin access or deactivate yourself." });
    if (u.role === "admin" && (role !== "admin" || !active) && admins().filter(x => x.id !== u.id).length === 0) return sendJ(res, 400, { error: "At least one active admin is required." });
    if (b.email != null) { const em = OTP.check(b.email, u.id); if (em.error) return sendJ(res, 400, { error: em.error }); u.email = em.email; }
    u.name = String(b.name || u.name).trim().slice(0, 80); u.role = role; u.tabs = cleanTabs(b.tabs); u.canEdit = !!b.canEdit; u.active = active; if (!active) killSessions(u.id); saveUsers(); return sendJ(res, 200, { user: pubUser(u) });
  }
  if (seg[2] === "reset" && m === "POST") {
    const b = await body(req); let pw = b.password ? String(b.password) : tempPw(); const e = policyErr(pw); if (e) return sendJ(res, 400, { error: e });
    Object.assign(u, hashPw(pw), { mustChange: true }); killSessions(u.id); saveUsers(); return sendJ(res, 200, { user: pubUser(u), tempPassword: pw });
  }
  if (!seg[2] && m === "DELETE") {
    if (u.id === me.id) return sendJ(res, 400, { error: "You cannot delete yourself." });
    if (u.role === "admin" && admins().filter(x => x.id !== u.id).length === 0) return sendJ(res, 400, { error: "At least one active admin is required." });
    USERS.users = USERS.users.filter(x => x.id !== u.id); killSessions(u.id); saveUsers(); return sendJ(res, 200, { ok: true });
  }
  return sendJ(res, 404, { error: "not found" });
}

// ---------- router ----------
async function route(req, res) {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  if (!p.startsWith("/api/")) {
    let f = path.join(PUB, p === "/" ? "index.html" : p); if (!f.startsWith(PUB)) return send(res, 403, "no", "text/plain");
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, "index.html");
    return send(res, 200, fs.readFileSync(f), MIME[path.extname(f)] || "application/octet-stream");
  }
  const seg = p.slice(5).split("/").filter(Boolean), m = req.method, me = sessionUser(req);
  try {
    if (seg[0] === "auth") return await authRoute(req, res, seg, m, me);
    if (!me) return send(res, 401, { error: "auth" });
    if (me.mustChange && !viaCode(req)) return send(res, 403, { error: "change-password" });
    const admin = me.role === "admin";
    if (seg[0] === "users") return admin ? await usersRoute(req, res, seg, m, me) : send(res, 403, { error: "Admins only." });
    if (seg[0] === "connections" && !admin) return send(res, 403, { error: "Admins only." });
    if (m !== "GET" && !admin && !me.canEdit) return send(res, 403, { error: "Your account is view-only." });
    if (seg[0] === "import") {
      if (m === "GET") return send(res, 200, { targets: Object.fromEntries(Object.entries(IMP.T).map(([k, t]) => [k, { label: t.label, need: t.need, fields: Object.keys(t.fields) }])), log: DB.settings.importLog || [] });
      if (seg[1] === "parse") { const b = await body(req); const f = IMP.readFile(b.name || "file.csv", Buffer.from(b.b64 || "", "base64")); const token = uid(); PARSED.set(token, { ...f, name: b.name }); if (PARSED.size > 5) PARSED.delete(PARSED.keys().next().value);
        const target = IMP.guessTarget(f.headers); return send(res, 200, { token, name: b.name, headers: f.headers, total: f.rows.length, preview: f.rows.slice(0, 5), target, map: IMP.suggest(target, f.headers) }); }
      if (seg[1] === "suggest") { const b = await body(req), f = PARSED.get(b.token); if (!f) throw new Error("File expired. Choose it again."); return send(res, 200, { map: IMP.suggest(b.target, f.headers) }); }
      if (seg[1] === "commit") { const b = await body(req), f = PARSED.get(b.token); if (!f) throw new Error("File expired. Choose it again."); const r = IMP.commit(DB, uid, b.target, f.headers, f.rows, b.map || {}, f.name, b.defaults); save(); return send(res, 200, r); }
    }
    if (seg[0] === "bootstrap") return send(res, 200, DB);
    if (seg[0] === "reports") return send(res, 200, reports(u.searchParams.get("metric"), u.searchParams.get("from"), u.searchParams.get("to"), u.searchParams.get("gran") || "day"));
    if (seg[0] === "changes") { const a = u.searchParams.get("from"), z = u.searchParams.get("to"); return send(res, 200, DB.signals.filter(s => s.date >= a && s.date <= z).map(s => ({ date: s.date, type: s.type, text: s.title, link: s.source }))); }
    if (seg[0] === "settings" && m === "PUT") { Object.assign(DB.settings, await body(req)); save(); return send(res, 200, DB.settings); }
    if (seg[0] === "connectors" && m === "POST") return send(res, 200, await connector(seg[1], seg[2], await body(req), me));
    if (seg[0] === "connections") {
      if (m === "GET" && !seg[1]) return send(res, 200, publicConn());
      const id = seg[1], s = sec(id);
      if (m === "POST" && seg[2] === "test") { s.test = { at: new Date().toISOString(), ...await testConn(id) }; s.test.msg = s.test.message; SEC[id] = s; wr("secrets.json", SEC); return send(res, 200, s.test); }
      if (m === "PUT") {
        const b = await body(req);
        if (b.removeSite) s.sites = s.sites.filter(x => x.id !== b.removeSite);
        else if (b.fields) {
          const f = b.fields;
          if (id === "erpnext") { let x = b.site ? s.sites.find(y => y.id === b.site) : null; if (!x) s.sites.push(x = { id: uid() }); ["name", "url"].forEach(k => f[k] && (x[k] = f[k])); ["key", "secret"].forEach(k => f[k] && (x[k] = f[k])); }
          else for (const [k, v] of Object.entries(f)) { if (SECRET_KEYS.has(k)) { if (v) s.secrets[k] = v; } else s.vals[k] = v; }
        }
        s.test = null; wr("secrets.json", SEC); return send(res, 200, publicConn()[id]);
      }
      if (m === "DELETE") { delete SEC[id]; wr("secrets.json", SEC); return send(res, 200, { ok: true }); }
    }
    const c = seg[0];
    if (COLL.includes(c)) {
      if (m === "POST") { const r = { ...(await body(req)), id: uid() }; DB[c].push(r); save(); return send(res, 200, r); }
      if (m === "PUT") { const r = { ...(await body(req)), id: seg[1] }, i = DB[c].findIndex(x => x.id === seg[1]); i < 0 ? DB[c].push(r) : DB[c][i] = r; save(); return send(res, 200, r); }
      if (m === "DELETE") { DB[c] = DB[c].filter(x => x.id !== seg[1]); save(); return send(res, 200, { ok: true }); }
    }
    send(res, 404, { error: "not found" });
  } catch (e) { send(res, e.code === 501 ? 501 : 500, { error: e.message }); }
}

http.createServer((q, s) => { route(q, s).catch(e => send(s, 500, { error: e.message })); }).listen(PORT, process.env.HOST || "127.0.0.1", () => console.log(`Market Research Engine live at http://localhost:${PORT}`));
