// One-off tidy of data/db.json. Stop the server first, run: node tools/tidy-data.js, then start the server again.
// 1. keeps only shipments relevant to TRITORC (torque, bolting and hand-tool lines), 2. gives Indian tenders a map position from their state,
// 3. adds known competitors and TRITORC's Pune base, 4. rebuilds market sizing from the shipments.
const fs = require("fs"), path = require("path"), csv = require("../import.js");
const DB_FILE = path.join(__dirname, "..", "data", "db.json");
const DB = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
fs.copyFileSync(DB_FILE, DB_FILE.replace("db.json", "db.backup-" + Date.now() + ".json"));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);

// 1. relevant shipments
const REL_TXT = /torque|wrench|tensioner|bolting|bolt tension|spanner|nut ?runner|socket set|hydraulic (jack|pump|cylinder)/i, REL_HS = /^(8204|8467|8203|8205)/;
const BAD_BUYER = /^(na|n\/a|-|to order|z to order and na|to the order.*)$/i;
const before = DB.shipments.length;
// a mixed-cargo description that merely mentions "wrench" is not a tool shipment: text matches count only for tool chapters and short descriptions
DB.shipments = DB.shipments.filter(s => (REL_HS.test(s.hsCode) || (REL_TXT.test(s.product) && /^(82|8412|8413|8467)/.test(s.hsCode) && String(s.product).length < 250)) && !BAD_BUYER.test(String(s.consignee).trim()));
for (const s of DB.shipments) s.product = String(s.product).replace(/\s+/g, " ").trim();
console.log("shipments", before, "->", DB.shipments.length);

// 1b. keep only tenders that are really for torque tools, calibration or testing (drops fasteners, motors, medical kits that only mention "torque")
const TOOL = /torque wrench|torque multiplier|torque tool|tensioner|torque screw|wrench|spanner|torque tester|torque calibr|torque driver|torque meter|nut ?runner|digital torque|torque analy|torque transducer|calibration serv.*torque|torque.*calibration|torque seal/i;
const BADT = /angioplasty|catheter|prevailing torque|torque convert|torque arm|torque motor|bldc|actuator|tractor|transmission|grease|coupling|plug valve|hex(agon)? (head|nut)|bolt/i;
const pb = DB.projects.length;
DB.projects = DB.projects.filter(p => TOOL.test(p.name) && !(BADT.test(p.name) && !/wrench|multiplier|tensioner/i.test(p.name)));
const used = new Set([...DB.projects.map(p => p.customerId), ...DB.signals.map(s => s.orgId), ...DB.locations.map(l => l.orgId), ...DB.watchlist.map(w => w.orgId)]);
const ob = DB.orgs.length; DB.orgs = DB.orgs.filter(o => o.type !== "prospect" || used.has(o.id) || o.owner || o.erpId);
console.log("tenders", pb, "->", DB.projects.length, "| accounts", ob, "->", DB.orgs.length);

// 2. map positions for Indian tenders (state centre points)
const ST = { "andhra pradesh": [15.9, 79.7], "arunachal pradesh": [28.2, 94.7], "assam": [26.2, 92.9], "bihar": [25.1, 85.3], "chandigarh": [30.7, 76.8], "chhattisgarh": [21.3, 81.7], "delhi": [28.6, 77.2], "goa": [15.3, 74.0], "gujarat": [22.3, 71.8], "haryana": [29.1, 76.1], "himachal pradesh": [31.9, 77.2], "jammu and kashmir": [33.8, 75.0], "jharkhand": [23.6, 85.3], "karnataka": [15.3, 75.7], "kerala": [10.5, 76.3], "ladakh": [34.2, 77.6], "madhya pradesh": [23.5, 78.6], "maharashtra": [19.7, 75.7], "manipur": [24.7, 93.9], "meghalaya": [25.5, 91.4], "mizoram": [23.2, 92.8], "nagaland": [26.2, 94.6], "odisha": [20.5, 84.4], "puducherry": [11.9, 79.8], "punjab": [31.0, 75.3], "rajasthan": [26.6, 73.8], "sikkim": [27.6, 88.5], "tamil nadu": [11.1, 78.4], "telangana": [17.9, 79.0], "tripura": [23.8, 91.7], "uttar pradesh": [26.9, 80.9], "uttarakhand": [30.1, 79.3], "west bengal": [23.0, 87.9], "andaman and nicobar islands": [11.7, 92.7], "dadra and nagar haveli and daman and diu": [20.4, 72.9], "lakshadweep": [10.6, 72.6] };
const stKey = s => { s = String(s || "").toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim(); return ST[s] ? s : Object.keys(ST).find(k => s.includes(k) || k.includes(s) && s.length > 4); };
const file = process.argv[2] || path.join(process.env.USERPROFILE || "", "Downloads", "Tenders_09-12-2026.csv");
if (fs.existsSync(file)) {
  const f = csv.readFile(path.basename(file), fs.readFileSync(file)), iT = f.headers.indexOf("Title"), iS = f.headers.indexOf("State"), iC = f.headers.indexOf("City");
  const state = new Map(); f.rows.forEach(r => state.set(String(r[iT]).toLowerCase().trim(), { s: r[iS], c: r[iC] }));
  let n = 0;
  for (const p of DB.projects) {
    const hit = state.get(String(p.name).toLowerCase().trim()); if (!hit) continue;
    const k = stKey(hit.s); if (k) { const j = (n % 7) * 0.04; p.lat = +(ST[k][0] + j).toFixed(3); p.lng = +(ST[k][1] + j).toFixed(3); p.state = k; n++; }
    if (hit.c && !p.city) p.city = hit.c;
  }
  console.log("tenders placed on map", n, "of", DB.projects.length);
}
// sector guess from the title
for (const p of DB.projects) if (!p.sector) p.sector = /railway|rail |loco|coach|metro/i.test(p.name + " " + (DB.orgs.find(o => o.id === p.customerId) || {}).name) ? "Railways" : /ongc|oil|gas|petro|refiner|ioc|bpcl|hpcl|gail/i.test(p.name + " " + (DB.orgs.find(o => o.id === p.customerId) || {}).name) ? "Oil & Gas" : /power|ntpc|hydro|thermal|nhpc|electric/i.test(p.name + " " + (DB.orgs.find(o => o.id === p.customerId) || {}).name) ? "Power" : /army|navy|air force|defence|ordnance/i.test((DB.orgs.find(o => o.id === p.customerId) || {}).name || "") ? "Defence" : "Industrial";

// 3. competitors and own base (public company facts; edit in the Accounts and Coverage tabs if any is wrong)
const have = n => DB.orgs.find(o => o.name.toLowerCase() === n.toLowerCase());
const comp = [["Hytorc", "hytorc.com", "Mahwah, New Jersey", "USA", 41.08, -74.15], ["Enerpac", "enerpac.com", "Menomonee Falls, Wisconsin", "USA", 43.17, -88.11], ["Norbar Torque Tools", "norbar.com", "Banbury", "UK", 52.06, -1.34]];
for (const [name, web, city, country, lat, lng] of comp) {
  let o = have(name); if (!o) { o = { id: uid(), type: "competitor", name, website: web, aliases: "", owner: "", lastOrder: "", spend12: 0, wallet: 0, openQuotes: 0, products: "", lostTo: "" }; DB.orgs.push(o); }
  if (!DB.locations.some(l => l.orgId === o.id)) DB.locations.push({ id: uid(), orgId: o.id, kind: "hq", name: city + " HQ", country, lat, lng });
}
if (!DB.locations.some(l => l.orgId === "me")) DB.locations.push({ id: uid(), orgId: "me", kind: "hq", name: "Pune HQ", country: "India", lat: 18.52, lng: 73.86 });

// 4. market sizing from the shipments we hold (period is the file's own range)
const dates = DB.shipments.map(s => s.date).sort(), span = dates.length ? dates[0] + " to " + dates[dates.length - 1] : "";
const mk = {};
for (const s of DB.shipments) { const k = s.destCountry || "Unknown"; const r = mk[k] = mk[k] || { hsCode: "8467/8204", country: k, importUsd: 0, ourUsd: 0 }; r.importUsd += s.valueUsd || 0; if (/tritorc/i.test(s.shipper)) r.ourUsd += s.valueUsd || 0; }
DB.market = Object.values(mk).filter(r => r.importUsd > 0 && r.country !== "Unknown").sort((a, b) => b.importUsd - a.importUsd).slice(0, 40).map(r => ({ id: uid(), hsCode: r.hsCode, country: r.country, importUsd: Math.round(r.importUsd), growth: 0, ourUsd: Math.round(r.ourUsd), served: r.ourUsd > 0 ? "yes" : "no" }));
DB.settings.marketNote = `Built from the ${DB.shipments.length} Volza shipments imported (${span}). Growth is not shown because the file covers under a year.`;
console.log("market rows", DB.market.length);
fs.writeFileSync(DB_FILE, JSON.stringify(DB, null, 1));
