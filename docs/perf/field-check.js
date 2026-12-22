// Daily field check: is the store slow for real visitors, or is a robot wave skewing
// Shopify's speed report? Read-only (ShopifyQL through `shopify store execute`).
//
//   node docs/perf/field-check.js [days=45] [--json out.json] [--probe]
//
// Columns per day (product pages, Shopify's own visitor speed data):
//   mob/desk LCP + loads   LCP p75 in ms and the number of measured page loads
//   desk TTFB              server+network wait p75 for desktop
//   nonUA desk             desktop sessions from outside Ukraine, and their conversion
//   UA mob                 Ukrainian phone sessions and their conversion
//   orders                 Online Store orders
// Markers (simple fixed rules; the robot baseline was changed once, see below):
//   ROBOT DAY   nonUA desktop sessions > 5x their quiet level: the lower quartile of the
//               previous 28 days (a quartile, not the median, so a long robot wave can't
//               raise its own baseline and hide its later days, as Nov 18-23 2026 did)
//   FEW SAMPLES phone speed samples per UA phone session < 25% of the previous 14-day median
// --probe times 5 long-tail product pages and prints Shopify's server render time
// (`server-timing: processing`), to show whether our server is slow right now.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SHOP = 'c2da09-15.myshopify.com';
const SITE = 'https://informatica.com.ua';
const args = process.argv.slice(2);
const DAYS = Number(args.find((a) => /^\d+$/.test(a)) || 45);
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
if (args.includes('--json') && (!jsonOut || jsonOut.startsWith('--'))) {
  console.error('usage: node docs/perf/field-check.js [days] [--json out.json] [--probe]');
  process.exit(1);
}
const LOOKBACK = 28;
const SAMPLE_WINDOW = 14;
const ROBOT_X = 5;
const SAMPLE_FLOOR = 0.25;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'field-check-'));
function ql(name, q) {
  const qf = path.join(tmp, `${name}.graphql`);
  const of = path.join(tmp, `${name}.json`);
  fs.writeFileSync(qf, `query { shopifyqlQuery(query: """${q}""") { tableData { rows } parseErrors } }`);
  // One command string: Node warns about args + shell, and `shopify` is a .cmd on Windows.
  const r = spawnSync(`shopify store execute --store ${SHOP} --json --query-file "${qf}" --output-file "${of}"`, {
    shell: true, encoding: 'utf8', timeout: 120000, windowsHide: true,
  });
  if (!fs.existsSync(of)) throw new Error(`${name}: shopify store execute failed\n${(r.stderr || '').slice(-600)}`);
  const d = JSON.parse(fs.readFileSync(of, 'utf8'));
  const res = d.shopifyqlQuery;
  if (!res) throw new Error(`${name}: unexpected CLI output (re-auth with --scopes read_reports?)\n${JSON.stringify(d).slice(0, 300)}`);
  if (res.parseErrors?.length) throw new Error(`${name}: ${res.parseErrors.join('; ')}`);
  return res.tableData.rows;
}

// Every query is one row per day over the same window; only FROM/SHOW/WHERE differ.
const daily = (name, from, show, where, by = 'day') =>
  ql(name, `FROM ${from} SHOW ${show} WHERE ${where} GROUP BY ${by} SINCE -${DAYS + LOOKBACK}d UNTIL today ORDER BY day ASC`);
let rows;
try {
  rows = {
    speed: daily('speed', 'web_performance', 'page_loads, lcp_p75_ms, ttfb_p75_ms', "page_type = 'product'", 'day, device_type'),
    rumAll: daily('rumAll', 'web_performance', 'page_loads', "device_type = 'Mobile'"),
    nonUa: daily('nonUa', 'sessions', 'sessions, conversion_rate', "session_device_type = 'Desktop' AND session_country != 'Ukraine'"),
    uaMob: daily('uaMob', 'sessions', 'sessions, conversion_rate', "session_device_type = 'Mobile' AND session_country = 'Ukraine'"),
    orders: daily('orders', 'sales', 'orders', "sales_channel = 'Online Store'"),
  };
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const days = {};
const day = (r) => (days[r.day.slice(0, 10)] ||= { day: r.day.slice(0, 10) });
const num = (v) => (v == null || v === '' ? null : Number(v));
for (const r of rows.speed) {
  const k = r.device_type === 'Mobile' ? 'mob' : r.device_type === 'Desktop' ? 'desk' : null;
  if (!k) continue;
  Object.assign(day(r), { [`${k}Lcp`]: num(r.lcp_p75_ms), [`${k}Loads`]: num(r.page_loads), [`${k}Ttfb`]: num(r.ttfb_p75_ms) });
}
for (const r of rows.rumAll) day(r).mobRumAll = num(r.page_loads);
for (const r of rows.nonUa) Object.assign(day(r), { nonUa: num(r.sessions), nonUaConv: num(r.conversion_rate) });
for (const r of rows.uaMob) Object.assign(day(r), { uaMob: num(r.sessions), uaMobConv: num(r.conversion_rate) });
for (const r of rows.orders) day(r).orders = num(r.orders);

// One entry per calendar day, so the look-back windows are real days. A day with no row in a
// count query had zero of it (ShopifyQL drops empty groups), except the newest, partial day.
const keys = Object.keys(days).sort();
const list = [];
for (let t = Date.parse(keys[0]); t <= Date.parse(keys[keys.length - 1]); t += 864e5) {
  const k = new Date(t).toISOString().slice(0, 10);
  const d = days[k] || { day: k };
  if (k !== keys[keys.length - 1]) { d.nonUa ??= 0; d.mobRumAll ??= 0; }
  list.push(d);
}
const quantile = (xs, q) => {
  const s = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const i = (s.length - 1) * q;
  return s[Math.floor(i)] + (s[Math.ceil(i)] - s[Math.floor(i)]) * (i - Math.floor(i));
};
const median = (xs) => quantile(xs, 0.5);
list.forEach((d, i) => {
  const prev = list.slice(Math.max(0, i - LOOKBACK), i);
  d.sampleRatio = d.uaMob && d.mobRumAll != null ? d.mobRumAll / d.uaMob : null;
  d.judged = prev.length >= LOOKBACK; // enough history to judge this day
  if (!d.judged) return;
  const base = quantile(prev.map((p) => p.nonUa), 0.25);
  d.robot = base != null && (d.nonUa ?? 0) > ROBOT_X * Math.max(base, 1);
  const ratioBase = median(prev.slice(-SAMPLE_WINDOW).map((p) => p.sampleRatio));
  d.fewSamples = ratioBase != null && d.sampleRatio != null && d.sampleRatio < SAMPLE_FLOOR * ratioBase;
});
const shown = list.filter((d) => d.judged).slice(-DAYS);

const f = (v, w, dec = 0) => (v == null ? '-' : dec ? (v * 100).toFixed(dec) + '%' : String(Math.round(v))).padStart(w);
console.log('Product pages, Shopify visitor speed (LCP p75 ms; Good < 2500, Poor > 4000)\n');
console.log('day         mobLCP loads | deskLCP loads deskTTFB | nonUA desk  conv | UA mob  conv | orders | markers');
for (const d of shown) {
  const marks = [d.robot && '[!] ROBOT DAY', d.fewSamples && '[?] FEW PHONE SAMPLES'].filter(Boolean).join('  ');
  console.log(
    `${d.day} ${f(d.mobLcp, 7)} ${f(d.mobLoads, 5)} | ${f(d.deskLcp, 7)} ${f(d.deskLoads, 5)} ${f(d.deskTtfb, 8)} | ` +
    `${f(d.nonUa, 10)} ${f(d.nonUaConv, 5, 1)} | ${f(d.uaMob, 6)} ${f(d.uaMobConv, 5, 1)} | ${f(d.orders, 6)} | ${marks}`,
  );
}
const flagged = shown.filter((d) => d.robot).map((d) => d.day);
const clean = shown.filter((d) => !d.robot);
console.log(`\nROBOT DAY rule: nonUA desktop sessions > ${ROBOT_X}x lower quartile of previous ${LOOKBACK} days. Flagged: ${flagged.join(', ') || 'none'}`);
console.log(`Median LCP on non-robot days: mobile ${median(clean.map((d) => d.mobLcp))} ms, desktop ${median(clean.map((d) => d.deskLcp))} ms`);
console.log('Limit: Shopify speed data has no country column. Mobile LCP is a proxy for real shoppers, not all of them.');
console.log('Today is partial; Shopify can lag by up to a day.');
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(shown, null, 1));

if (args.includes('--probe')) probe().catch((e) => console.log(`\nProbe failed: ${e.message}`));

async function probe() {
  const res = await fetch(`${SITE}/products.json?limit=250&page=4`);
  if (!res.ok) throw new Error(`/products.json answered HTTP ${res.status}`);
  const handles = (await res.json()).products.slice(-5).map((p) => p.handle);
  if (!handles.length) return console.log('\nProbe: no products found on page 4 of /products.json');
  console.log('\nServer render now (5 long-tail product pages, 2 hits each, 3 s apart):');
  for (const h of handles) {
    const out = [];
    for (let i = 0; i < 2; i++) {
      if (out.length || h !== handles[0]) await new Promise((ok) => setTimeout(ok, 3000)); // Shopify answers 429 to fast hits
      const t = Date.now();
      const r = await fetch(`${SITE}/products/${encodeURIComponent(h)}`, { headers: { 'user-agent': 'Mozilla/5.0 field-check' } });
      await r.arrayBuffer();
      const m = /processing;dur=(\d+)/.exec(r.headers.get('server-timing') || '');
      out.push(r.ok ? `${m ? m[1] : '?'} ms render / ${Date.now() - t} ms total` : `HTTP ${r.status}`);
    }
    console.log(`  ${h.slice(0, 60).padEnd(60)} ${out.join('  |  ')}`);
  }
}
