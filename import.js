// File import for the engine: CSV, Excel (.xlsx) and JSON. Reads a file, suggests which column feeds which field, then saves rows.
const zlib = require("zlib");

// ---------- readers ----------
function parseCsv(t) {
  t = t.replace(/^﻿/, "");
  const first = t.split(/\r?\n/, 1)[0] || "", d = [",", ";", "\t", "|"].map(c => [c, first.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let r = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === d) { r.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; r.push(f); f = ""; if (r.some(x => x !== "")) rows.push(r); r = []; }
    else f += c;
  }
  r.push(f); if (r.some(x => x !== "")) rows.push(r);
  return rows;
}

function unzip(buf) { // minimal zip reader (central directory), enough for .xlsx
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("Not a valid Excel file");
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const files = {};
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csz = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nl).replace(/\\/g, "/"), ls = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), data = buf.subarray(ls, ls + csz);
    files[name] = () => method === 0 ? data : zlib.inflateRawSync(data);
    p += 46 + nl + xl + cl;
  }
  return files;
}
const xe = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, "&");
function colIdx(ref) { let n = 0; for (const c of ref.replace(/\d/g, "")) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; }
function parseXlsx(buf) {
  const z = unzip(buf), txt = n => z[n] ? z[n]().toString("utf8") : "";
  const ss = [...txt("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => xe([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join("")));
  const wb = txt("xl/workbook.xml"), rels = txt("xl/_rels/workbook.xml.rels");
  const sheets = [...wb.matchAll(/<sheet [^>]*?name="([^"]*)"[^>]*?r:id="([^"]*)"/g)].map(m => {
    const t = (rels.match(new RegExp('<Relationship[^>]*Id="' + m[2] + '"[^>]*Target="([^"]*)"')) || rels.match(new RegExp('<Relationship[^>]*Target="([^"]*)"[^>]*Id="' + m[2] + '"')) || [])[1] || "";
    return { name: xe(m[1]), file: "xl/" + t.replace(/^\/?(xl\/)?/, "") };
  });
  if (!sheets.length) sheets.push({ name: "Sheet1", file: "xl/worksheets/sheet1.xml" });
  const all = [];
  for (const sh of sheets) {
    const x = txt(sh.file); if (!x) continue; const rows = [];
    for (const rm of x.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const cm of rm[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = (cm[1].match(/r="([A-Z]+\d+)"/) || [])[1], t = (cm[1].match(/t="(\w+)"/) || [])[1], inner = cm[2] || "";
        let v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        if (t === "s") v = ss[+v]; else if (t === "inlineStr") v = xe([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(a => a[1]).join("")); else if (v !== undefined) v = xe(v);
        const style = (cm[1].match(/ s="(\d+)"/) || [])[1];
        if (ref) row[colIdx(ref)] = v === undefined ? "" : v;
      }
      if (row.some(c => c !== undefined && c !== "")) rows.push(Array.from(row, c => c === undefined ? "" : c));
    }
    if (rows.length) all.push(rows);
  }
  // use the biggest sheet, and append rows from other sheets that have the same header row (e.g. a file split by month)
  const best = all.slice().sort((a, b) => b.length - a.length)[0] || [], sig = JSON.stringify(best[0] || []);
  const out = best.slice();
  for (const rows of all) if (rows !== best && JSON.stringify(rows[0]) === sig) out.push(...rows.slice(1));
  return out;
}

function readFile(name, buf) {
  const ext = (name.match(/\.(\w+)$/) || [])[1]?.toLowerCase();
  let rows;
  if (ext === "xlsx" || ext === "xlsm") rows = parseXlsx(buf);
  else if (ext === "xls") throw new Error("Old .xls files are not supported. In Excel choose Save As .xlsx or .csv and import that.");
  else if (ext === "json") {
    let j = JSON.parse(buf.toString("utf8")); if (!Array.isArray(j)) j = j.data || j.results || j.rows || Object.values(j).find(Array.isArray) || [];
    const h = [...new Set(j.flatMap(o => Object.keys(o)))]; rows = [h, ...j.map(o => h.map(k => o[k] ?? ""))];
  } else rows = parseCsv(buf.toString("utf8"));
  if (rows.length < 2) throw new Error("No rows found in that file");
  // header row = first row with at least 2 filled cells (Excel exports often start with a title line)
  const cnt = r => r.filter(c => String(c).trim() !== "").length, mx = Math.max(...rows.slice(0, 15).map(cnt));
  let hi = rows.findIndex((r, i) => i < 15 && cnt(r) >= Math.max(2, mx * 0.8)); if (hi < 0) hi = 0;
  const headers = rows[hi].map((h, i) => String(h).trim() || "Column " + (i + 1));
  const body = rows.slice(hi + 1).filter(r => r.some(c => String(c).trim() !== ""));
  return { headers, rows: body.map(r => headers.map((_, i) => r[i] === undefined ? "" : r[i])) };
}

// ---------- targets ----------
const T = {
  shipments: { label: "Shipments (Volza)", dedupe: ["date", "consignee", "shipper", "hsCode", "qty", "valueUsd"], need: ["date", "consignee"], fields: {
    date: ["date", "shipmentdate", "importdate", "exportdate", "billdate", "arrivaldate"], hsCode: ["hscode", "hsncode", "hs", "hscode8digit", "hsn"], product: ["productdescription", "product", "description", "goodsdescription", "itemdescription"],
    consignee: ["consignee", "buyer", "importer", "importername", "buyername", "consigneename"], shipper: ["shipper", "supplier", "exporter", "exportername", "suppliername", "shippername"],
    originCountry: ["originCountry", "countryoforigin", "origin", "origincountry", "exportcountry", "suppliercountry", "shippercountry"], destCountry: ["destcountry", "destinationcountry", "countryofdestination", "destination", "importcountry", "buyercountry", "consigneecountry"],
    qty: ["qty", "quantity", "shipmentquantity"], valueUsd: ["valueusd", "totalvalueusd", "totalvalue", "invoicevalueusd", "valueinusd", "totalvalueinusd", "cifvalueusd", "fobvalueusd", "amountusd", "value"], unitUsd: ["unitusd", "unitpriceusd", "unitprice", "unitrate", "priceperunitusd", "unitvalueusd"] } },
  awards: { label: "Awards and contracts (Palladium)", dedupe: ["title", "awardee", "date"], need: ["title"], fields: {
    title: ["title", "projectname", "project", "contract", "contractname", "name"], awardee: ["awardee", "winner", "contractor", "awardedto", "contractorname", "successfulbidder"], awarder: ["awarder", "client", "owner", "awardedby", "clientname", "projectowner"],
    country: ["country"], value: ["value", "valueusd", "contractvalue", "projectvalue", "projectvalueusd", "valueusdmillion", "awardvalue"], date: ["date", "awarddate", "contractawarddate", "dateawarded"], sector: ["sector", "subsector", "industry"], source: ["source"] } },
  projects: { label: "Projects and tenders (Palladium, Projects Today)", dedupe: ["name", "customer", "country"], need: ["name"], fields: {
    name: ["name", "projectname", "project", "title", "tender", "tendertitle"], customer: ["customer", "client", "owner", "projectowner", "company", "clientname", "issuer", "organisation", "organization", "tenderissuer"], sector: ["sector", "subsector", "industry", "category"],
    stage: ["stage", "status", "projectstage", "projectstatus", "phase"], country: ["country"], lat: ["lat", "latitude"], lng: ["lng", "lon", "longitude"], value: ["value", "valueusd", "projectvalue", "projectvalueusd", "capex", "tendervalue", "estimatedvalue", "valueusdmillion"],
    epc: ["epc", "contractor", "epccontractor", "maincontractor", "epcmcontractor"], start: ["start", "startdate", "constructionstart", "plannedstart"], end: ["end", "enddate", "completion", "completiondate", "expectedcompletion"],
    tenderClose: ["tenderclose", "bidenddate", "bidend", "closingdate", "bidclosing", "biddeadline", "duedate", "tenderclosingdate", "lastdate"], needs: ["needs", "scope", "equipment", "equipmentneeded", "scopeofwork", "description"], source: ["source", "url", "link", "tenderurl"] } },
  market: { label: "Market sizing (imports by HS code and country)", dedupe: ["hsCode", "country"], need: ["country"], fields: {
    hsCode: ["hscode", "hsncode", "hs"], country: ["country", "importcountry", "destcountry", "destinationcountry"], importUsd: ["importusd", "imports", "importvalue", "totalimportvalue", "valueusd", "value"], growth: ["growth", "growthpct", "yoy"], ourUsd: ["ourusd", "oursales", "ourvalue"], served: ["served"] } },
  orgs: { label: "Accounts (customers, prospects, competitors)", dedupe: ["name"], need: ["name"], fields: {
    name: ["name", "company", "companyname", "account", "customername", "customer"], type: ["type", "accounttype"], website: ["website", "domain", "url", "web"], sector: ["sector", "industry"], owner: ["owner", "accountowner", "salesperson"],
    erpId: ["erpid", "customerid", "customercode"], lastOrder: ["lastorder", "lastorderdate"], spend12: ["spend12", "spend", "revenue"], wallet: ["wallet", "estimatedwallet"], products: ["products"] } },
  signals: { label: "Signals (news, tenders, intent)", dedupe: ["title", "company"], need: ["title"], fields: {
    company: ["company", "account", "organisation", "organization", "name"], date: ["date", "published", "pubdate"], type: ["type", "signaltype"], title: ["title", "headline", "summary", "event"], source: ["source", "url", "link"], valueUsd: ["value", "valueusd"] } }
};
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
function suggest(target, headers) {
  const f = T[target].fields, map = {}, used = new Set();
  for (const [field, aliases] of Object.entries(f)) {
    const al = [norm(field), ...aliases.map(norm)];
    for (const a of al) { const i = headers.findIndex((h, k) => !used.has(k) && norm(h) === a); if (i >= 0) { map[field] = headers[i]; used.add(i); break; } }
  }
  for (const [field, aliases] of Object.entries(f)) if (!map[field]) { // looser: header contains alias
    const al = aliases.map(norm).filter(a => a.length > 3);
    const i = headers.findIndex((h, k) => !used.has(k) && !/short ?list/i.test(h) && al.some(a => norm(h).includes(a))); if (i >= 0) { map[field] = headers[i]; used.add(i); }
  }
  return map;
}
function guessTarget(headers) {
  let best = ["shipments", -1];
  for (const k of Object.keys(T)) { const mm = suggest(k, headers), s = Object.keys(mm).length + (T[k].need.every(n => mm[n]) ? 2 : -5); if (s > best[1]) best = [k, s]; }
  return best[0];
}

// ---------- value cleaning ----------
const num = v => { if (v === "" || v == null) return 0; const s = String(v).trim(); const m = /m(illion)?\b/i.test(s) ? 1e6 : 1; const n = parseFloat(s.replace(/[^0-9.\-]/g, "")); return isFinite(n) ? n * m : 0; };
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function date(v, mdy) {
  if (v === "" || v == null) return ""; const s = String(v).trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Math.round((+s - 25569) * 864e5)).toISOString().slice(0, 10); // Excel serial
  let m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-\/. ]([A-Za-z]{3})[a-z]*[-\/. ,]*(\d{2,4})/); if (m) return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${String(MON[m[2].toLowerCase()] || 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/); if (m) { const [dd, mm] = mdy ? [m[2], m[1]] : [m[1], m[2]]; return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`; } // day first unless the file's own values prove month first
  m = s.match(/^([A-Za-z]{3})[a-z]*[ ,.-]+(\d{1,2})[ ,.-]+(\d{4})/); if (m) return `${m[3]}-${String(MON[m[1].toLowerCase()] || 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const d = new Date(s); return isNaN(d) ? "" : d.toISOString().slice(0, 10);
}
const STAGE = [[/tender|bid|rfq|eoi/, "tender"], [/award/, "awarded"], [/construct|execut|under/, "construction"], [/shut|turnaround|outage/, "shutdown"], [/commission|complet|operat/, "commissioning"], [/plan|study|feed|design|propos|announc|concept/, "planning"]];
const stage = v => { const s = String(v || "").toLowerCase(); for (const [r, o] of STAGE) if (r.test(s)) return o; return "planning"; };
const NUMF = new Set(["qty", "valueUsd", "unitUsd", "value", "importUsd", "growth", "ourUsd", "lat", "lng", "spend12", "wallet", "openQuotes"]), DATEF = new Set(["date", "start", "end", "tenderClose", "lastOrder"]);

function commit(DB, uid, target, headers, rows, map, file, defaults) {
  defaults = defaults || {};
  const t = T[target]; if (!t) throw new Error("Unknown target");
  const miss = t.need.filter(n => !map[n]); if (miss.length) throw new Error("Pick a column for: " + miss.join(", "));
  const idx = Object.fromEntries(Object.entries(map).filter(([, h]) => h).map(([f, h]) => [f, headers.indexOf(h)]).filter(([, i]) => i >= 0));
  const MILL = /million|\bmn\b|\(m\)|\bmm\b/i, SCALED = new Set(["value", "valueUsd", "importUsd", "ourUsd", "wallet", "spend12"]);
  const scale = {}; for (const [f, i] of Object.entries(idx)) if (SCALED.has(f) && MILL.test(headers[i])) scale[f] = true; // header says "USD million" etc.
  const mdyCol = {}; // a date column is month-first only if its own values prove it (a second part above 12 and a first part never above 12)
  for (const f of DATEF) if (idx[f] !== undefined) { let a = false, b = false; for (const row of rows) { const m = String(row[idx[f]] ?? "").match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.]\d{2,4}/); if (m) { if (+m[1] > 12) a = true; if (+m[2] > 12) b = true; } } mdyCol[f] = b && !a; }
  const coll = DB[target], keyOf = r => t.dedupe.map(k => String(r[k] ?? "").toLowerCase().trim()).join("|");
  const orgByName = n => DB.orgs.find(o => o.name.toLowerCase() === String(n).toLowerCase().trim() || String(o.aliases || "").toLowerCase().split(",").map(x => x.trim()).includes(String(n).toLowerCase().trim()));
  const ensureOrg = (n, type) => { n = String(n || "").trim(); if (!n) return ""; let o = orgByName(n); if (!o) { o = { id: uid(), type, name: n, website: "", aliases: "", owner: "", lastOrder: "", spend12: 0, wallet: 0, openQuotes: 0, products: "", lostTo: "" }; DB.orgs.push(o); r.newOrgs++; } return o.id; };
  const r = { added: 0, skipped: 0, updated: 0, newOrgs: 0, bad: 0 };
  const seen = new Map(coll.map((x, i) => [target === "signals" ? (x.title || "").toLowerCase() + "|" + ((DB.orgs.find(o => o.id === x.orgId) || {}).name || "").toLowerCase() : keyOf(x), i]));
  const existing = new Set(seen.keys());
  for (const row of rows) {
    const rec = {};
    for (const [f, i] of Object.entries(idx)) { const v = row[i]; rec[f] = NUMF.has(f) ? (scale[f] && !/m(illion)?\b/i.test(String(v)) ? num(v) * 1e6 : num(v)) : DATEF.has(f) ? date(v, mdyCol[f]) : String(v ?? "").trim(); }
    for (const [k, v] of Object.entries(defaults)) if (rec[k] === undefined || rec[k] === "") rec[k] = v;
    if (target === "projects" && !idx.stage) rec.stage = rec.tenderClose ? "tender" : "planning";
    if (!t.need.every(n => rec[n] !== "" && rec[n] != null)) { r.bad++; continue; }
    let out;
    if (target === "shipments") { out = { source: "Volza import", ...rec }; if (!out.unitUsd && out.qty) out.unitUsd = Math.round(out.valueUsd / out.qty); out.hsCode = String(out.hsCode || ""); }
    else if (target === "awards") { out = { source: "Palladium import", ...rec }; }
    else if (target === "market") { out = { growth: 0, ourUsd: 0, served: "no", ...rec, served: /^y/i.test(rec.served || "") ? "yes" : "no" }; }
    else if (target === "projects") {
      const cust = rec.customer; delete rec.customer;
      out = { incumbentId: "", sector: "", country: "", lat: "", lng: "", value: 0, epc: "", start: "", end: "", tenderClose: "", needs: "", source: "Import", routed: "", ...rec, stage: stage(rec.stage), customerId: ensureOrg(cust, "prospect"), _c: cust };
      const k = [out.name, String(cust || ""), out.country].map(x => String(x).toLowerCase().trim()).join("|"); out._k = k; delete out._c;
    }
    else if (target === "orgs") { out = { type: "prospect", website: "", aliases: "", owner: "", lastOrder: "", spend12: 0, wallet: 0, openQuotes: 0, products: "", lostTo: "", ...rec, type: ["customer", "prospect", "competitor"].includes(String(rec.type).toLowerCase()) ? String(rec.type).toLowerCase() : "prospect" }; }
    else if (target === "signals") { const orgId = ensureOrg(rec.company, "prospect"); delete rec.company; out = { orgId, date: rec.date || new Date().toISOString().slice(0, 10), type: rec.type || "Imported", title: rec.title, source: rec.source || "", srcType: "news", confidence: "likely", valueUsd: rec.valueUsd || 0, fit: 3, status: "new", owner: "", routed: "", firstContact: "" }; }
    let k;
    if (target === "projects") { k = out._k; delete out._k; } else if (target === "signals") k = (out.title || "").toLowerCase() + "|" + ((DB.orgs.find(o => o.id === out.orgId) || {}).name || "").toLowerCase(); else k = keyOf(out);
    if (target === "projects") { /* existing key uses customer name */ }
    let hit = target === "projects" ? coll.findIndex(x => [x.name, (DB.orgs.find(o => o.id === x.customerId) || {}).name || "", x.country].map(y => String(y).toLowerCase().trim()).join("|") === k) : seen.get(k);
    if (target === "shipments" && hit !== undefined && !existing.has(k)) hit = undefined; // identical rows inside one file are real repeat shipments, only rows already saved count as duplicates
    if (hit !== undefined && hit >= 0) {
      // already there: refresh it with any newer, non-empty values from this file (keys and untouched fields stay as they are)
      if (target !== "shipments" && target !== "signals") {
        const cur = coll[hit]; let ch = false;
        for (const f of Object.keys(idx)) {
          if (t.dedupe.includes(f) || f === "customer" || f === "company") continue;
          let nv = rec[f]; if (f === "stage") nv = stage(nv);
          if (nv === "" || nv == null || nv === 0 || cur[f] === nv) continue;
          cur[f] = nv; ch = true;
        }
        if (ch) { r.updated++; continue; }
      }
      r.skipped++; continue;
    }
    out.id = uid(); coll.push(out); seen.set(k, coll.length - 1); r.added++;
  }
  DB.settings.importLog = [{ at: new Date().toISOString(), file, target, ...r }, ...(DB.settings.importLog || [])].slice(0, 30);
  return r;
}

module.exports = { readFile, T, suggest, guessTarget, commit };
