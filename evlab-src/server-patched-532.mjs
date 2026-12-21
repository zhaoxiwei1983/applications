// EVLAB FunctionWeb custom server (v5.32)
// - static pages/files from prepare-static-function output (static-routes.json + ./html)
// - /assets/* local streaming fallback (platform gateway mounts /assets/ in production)
// - /api/params      -> MantleDB params KV (GET/HEAD/POST)
// - /api/guestbook   -> MantleDB guestbook KV (GET/HEAD/POST, whole-array replace)
// - /api/suggest     -> Amap(optional AMAP_KEY) + Photon + OSM aggregation
// - /api/geocode     -> first aggregated geocode result with candidates
// - /api/route       -> Amap driving route normalized to OSRM JSON shape
// - /api/chargers    -> Amap charging-station POI around a point
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { extname, normalize, join, sep } from 'node:path';

const MIME = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.map': 'application/json; charset=utf-8',
};

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,HEAD,OPTIONS',
  'access-control-allow-headers': 'Content-Type',
  'access-control-max-age': '86400',
};

const PARAMS_KV = process.env.PARAMS_KV_URL || 'https://mantledb.sh/v2/evlab-params-7k3m9x/params';
const GUESTBOOK_KV = process.env.GUESTBOOK_KV_URL || 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';
const AMAP_KEY = process.env.AMAP_KEY || '';
const GEO_UA = 'EVLAB-FunctionWeb/5.32 (+https://voltlab.traesite.cn)';

// ---- prepare-generated static route table + in-memory HTML pages ----
const routes = new Map(JSON.parse(await readFile(new URL('./static-routes.json', import.meta.url), 'utf8')));
const pages = new Map();
for (const route of routes.values()) {
  if (route.html && !pages.has(route.html)) {
    pages.set(route.html, await readFile(new URL(`./html/${route.html.split('/').map(encodeURIComponent).join('/')}`, import.meta.url)));
  }
}
const ASSETS_ROOT = join(new URL('.', import.meta.url).pathname, 'assets');

function sendJson(res, status, obj, extra = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
    'content-length': String(body.length),
    'x-content-type-options': 'nosniff',
    ...CORS_HEADERS,
    ...extra,
  });
  res.end(body);
}

async function readRawBody(req, limit = 6 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function proxyKv(req, res, upstream) {
  try {
    const init = { method: req.method === 'HEAD' ? 'GET' : req.method, signal: AbortSignal.timeout(15000), headers: { 'user-agent': GEO_UA } };
    if (req.method === 'POST') {
      init.body = await readRawBody(req);
      init.headers['content-type'] = req.headers['content-type'] || 'application/json';
    }
    const up = await fetch(upstream, init);
    const buf = Buffer.from(await up.arrayBuffer());
    res.writeHead(up.status, {
      ...CORS_HEADERS,
      'content-type': up.headers.get('content-type') || 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
      'content-length': String(buf.length),
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (err) {
    sendJson(res, 502, { ok: false, error: 'upstream_error', detail: String(err && err.message || err) });
  }
}

async function getJson(url, ms = 6500) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { accept: 'application/json', 'user-agent': GEO_UA } });
  if (!r.ok) throw new Error('geo_http_' + r.status);
  return await r.json();
}

function normItem(name, sub, lat, lon, src) {
  const la = Number(lat), lo = Number(lon);
  const nm = String(name == null ? '' : name).trim();
  if (!nm || !Number.isFinite(la) || !Number.isFinite(lo)) return null;
  return { name: nm, sub: String(sub == null ? '' : sub).trim(), lat: Math.round(la * 1e7) / 1e7, lon: Math.round(lo * 1e7) / 1e7, src };
}

function photonSub(p) {
  const parts = [];
  const push = v => {
    const s = String(v == null ? '' : v).trim();
    if (s && !parts.includes(s)) parts.push(s);
  };
  push(p.county); push(p.city); push(p.state); push(p.country);
  if (!parts.length) { push(p.state); push(p.country); }
  return parts.join(' · ');
}

async function photonSearch(q, limit) {
  const j = await getJson('https://photon.komoot.io/api/?limit=' + limit + '&q=' + encodeURIComponent(q));
  const out = [];
  for (const f of Array.isArray(j.features) ? j.features : []) {
    const c = f && f.geometry && f.geometry.coordinates;
    const p = (f && f.properties) || {};
    const item = normItem(p.name || p.city || p.county || p.state || q, photonSub(p), c && c[1], c && c[0], 'photon');
    if (item) out.push(item);
  }
  return out;
}

async function nominatimSearch(q) {
  const j = await getJson('https://nominatim.openstreetmap.org/search?format=json&limit=6&countrycodes=cn&accept-language=zh-CN&q=' + encodeURIComponent(q));
  const out = [];
  for (const x of Array.isArray(j) ? j : []) {
    const first = String(x.display_name || q).split(',')[0];
    const item = normItem(first || q, x.display_name || '', x.lat, x.lon, 'osm');
    if (item) out.push(item);
  }
  return out;
}

async function amapSuggest(q) {
  if (!AMAP_KEY) return [];
  const j = await getJson('https://restapi.amap.com/v3/assistant/inputtips?key=' + encodeURIComponent(AMAP_KEY) + '&keywords=' + encodeURIComponent(q) + '&datatype=all', 6000);
  if (!j || j.status !== '1' || !Array.isArray(j.tips)) return [];
  const out = [];
  for (const t of j.tips) {
    const loc = String(t.location || '');
    const comma = loc.indexOf(',');
    const item = normItem(t.name, t.district || t.address || '', comma >= 0 ? loc.slice(comma + 1) : NaN, comma >= 0 ? loc.slice(0, comma) : NaN, 'amap');
    if (item) out.push(item);
  }
  return out;
}

async function amapGeocode(q) {
  if (!AMAP_KEY) return [];
  const j = await getJson('https://restapi.amap.com/v3/geocode/geo?key=' + encodeURIComponent(AMAP_KEY) + '&address=' + encodeURIComponent(q), 6000);
  if (!j || j.status !== '1' || !Array.isArray(j.geocodes)) return [];
  const out = [];
  for (const g of j.geocodes) {
    const loc = String(g.location || '');
    const comma = loc.indexOf(',');
    const sub = [g.province, g.city, g.district].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ');
    const item = normItem(g.formatted_address || q, sub, comma >= 0 ? loc.slice(comma + 1) : NaN, comma >= 0 ? loc.slice(0, comma) : NaN, 'amap');
    if (item) out.push(item);
  }
  return out;
}

function dedupeItems(items) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    if (!it) continue;
    const key = it.name.toLowerCase().replace(/\s+/g, '') + '@' + it.lat.toFixed(2) + ',' + it.lon.toFixed(2);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  return out;
}

async function handleSuggest(q) {
  const sources = { amapKey: AMAP_KEY ? 1 : 0, amap: 0, photon: 0, osm: 0 };
  const [am, ph, os] = await Promise.allSettled([amapSuggest(q), photonSearch(q, 8), nominatimSearch(q)]);
  const amItems = am.status === 'fulfilled' ? am.value : [];
  const phItems = ph.status === 'fulfilled' ? ph.value : [];
  const osItems = os.status === 'fulfilled' ? os.value : [];
  sources.amap = amItems.length;
  sources.photon = phItems.length;
  sources.osm = osItems.length;
  const items = dedupeItems([...amItems, ...phItems, ...osItems]).slice(0, 10);
  return { ok: true, q, items, sources };
}

async function handleGeocode(q) {
  const [am, ph, os] = await Promise.allSettled([amapGeocode(q), photonSearch(q, 6), nominatimSearch(q)]);
  const candidates = dedupeItems([
    ...(am.status === 'fulfilled' ? am.value : []),
    ...(ph.status === 'fulfilled' ? ph.value : []),
    ...(os.status === 'fulfilled' ? os.value : []),
  ]).slice(0, 6);
  if (!candidates.length) return null;
  const first = candidates[0];
  return { ok: true, lat: first.lat, lon: first.lon, name: first.name, src: first.src, candidates };
}

// ---- Amap driving route -> OSRM-shaped JSON (frontend parser reused) ----
function amapRoadName(instruction) {
  const s = String(instruction || '');
  const generic = /^(主路|辅路|匝道|环岛|高速|道路|市区道路|右转|左转|直行|掉头|进入主路|进入辅路|入口|出口)$/;
  const bad = /行驶|驶入|进入|右转|左转|掉头|直行|靠左|靠右|向前|向左|向右|向[东南西北]|途径|经过|绕行|\d+\s*米|\d+\s*千米|公里|前方|路口/;
  const found = [];
  const push = nm => {
    nm = String(nm || '').trim();
    if (nm.length >= 2 && nm.length <= 14 && !generic.test(nm) && !bad.test(nm) && !found.includes(nm)) found.push(nm);
  };
  const re = /(?:沿|进入|驶入|转入|驶上|通过|经过|途径|从)?([A-Za-z0-9\u4e00-\u9fa5（）()·\-]{2,26}?(?:高速|快速|高架|环路|环线|大道|大街|路|街|桥|隧道|国道|省道))/g;
  let m;
  while ((m = re.exec(s))) push(m[1]);
  const reRing = /([一二三四五六]环[路中东东西南北]?)/g;
  while ((m = reRing.exec(s))) push(m[1]);
  return found.slice(0, 4).join(' ');
}

async function handleRoute(coords) {
  if (!AMAP_KEY) return null;
  const pts = String(coords || '').split(';').map(s => s.trim()).filter(Boolean)
    .map(s => s.split(',').map(Number))
    .filter(p => p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) throw new Error('bad_coords');
  const origin = pts[0][0].toFixed(6) + ',' + pts[0][1].toFixed(6);
  const destination = pts[pts.length - 1][0].toFixed(6) + ',' + pts[pts.length - 1][1].toFixed(6);
  const params = new URLSearchParams({ key: AMAP_KEY, origin, destination, extensions: 'base', strategy: '0', output: 'JSON' });
  if (pts.length > 2) {
    params.set('waypoints', pts.slice(1, -1).map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)).join(';'));
  }
  const j = await getJson('https://restapi.amap.com/v3/direction/driving?' + params.toString(), 12000);
  if (!j || j.status !== '1' || !j.route || !Array.isArray(j.route.paths) || !j.route.paths[0]) return null;
  const path = j.route.paths[0];
  const steps = Array.isArray(path.steps) ? path.steps : [];
  const coordinates = [];
  const osrmSteps = [];
  for (const st of steps) {
    const cs = String(st.polyline || '').split(';').map(pair => {
      const a = pair.split(',');
      const lo = +a[0], la = +a[1];
      return Number.isFinite(lo) && Number.isFinite(la) ? [lo, la] : null;
    }).filter(Boolean);
    if (!cs.length) continue;
    if (coordinates.length) cs.forEach((c, i) => { if (i > 0) coordinates.push(c); });
    else coordinates.push(...cs);
    const roadNm = amapRoadName(st.instruction) || st.road || '';
    // 若高德返回限速/速度字段则透传（基础版通常无此字段，前端会用道路等级 + 分段实际车速标定）
    const rawLimit = +(st.speed_limit || st.speedLimit || st.maxspeed || 0) || 0;
    const step = {
      name: roadNm,
      ref: '',
      distance: +st.distance || 0,
      duration: +st.duration || 0,
      geometry: { coordinates: cs },
    };
    if (rawLimit > 0) step.speedLimit = rawLimit;
    osrmSteps.push(step);
  }
  if (coordinates.length < 2) return null;
  return {
    code: 'Ok',
    source: 'amap',
    routes: [{ geometry: { coordinates }, distance: +path.distance || 0, duration: +path.duration || 0, legs: [{ steps: osrmSteps }] }],
  };
}

function amapPowerFromName(name) {
  const m = String(name || '').match(/(\d{2,4})\s*kW/i);
  if (m) return Math.round(Math.min(600, Math.max(30, +m[1])));
  if (/闪充|超充|超级充电|S4|极速|液冷/.test(name)) return 240;
  if (/快充|直流/.test(name)) return 120;
  return 120;
}

async function handleChargers(lat, lon, radiusM) {
  if (!AMAP_KEY) return { ok: true, source: 'no_key', items: [] };
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) throw new Error('bad_location');
  const radius = Math.min(50000, Math.max(1000, Math.round(radiusM || 18000)));
  const url = 'https://restapi.amap.com/v3/place/around?key=' + encodeURIComponent(AMAP_KEY) +
    '&location=' + lo.toFixed(6) + ',' + la.toFixed(6) +
    '&types=011100&radius=' + radius + '&extensions=base&offset=25&page=1';
  const j = await getJson(url, 7000);
  if (!j || j.status !== '1' || !Array.isArray(j.pois)) return { ok: true, source: 'amap', items: [] };
  const items = [];
  for (const p of j.pois) {
    const loc = String(p.location || '');
    const comma = loc.indexOf(',');
    if (comma < 0) continue;
    const pla = +loc.slice(comma + 1), plo = +loc.slice(0, comma);
    if (!Number.isFinite(pla) || !Number.isFinite(plo)) continue;
    const rating = p.biz_ext && p.biz_ext.rating ? +p.biz_ext.rating : null;
    items.push({
      id: p.id || '', name: p.name || '充电站', lat: pla, lon: plo,
      dist: +p.distance || 0, address: p.address || '', tel: p.tel || '',
      rating: Number.isFinite(rating) ? rating : null,
      power: amapPowerFromName(p.name),
    });
  }
  items.sort((a, b) => a.dist - b.dist);
  return { ok: true, source: 'amap', items: items.slice(0, 12) };
}

async function serveAsset(req, res, pathname) {
  const filePath = normalize(join(ASSETS_ROOT, pathname.replace(/^\/assets\//, '')));
  if (filePath !== ASSETS_ROOT && !filePath.startsWith(ASSETS_ROOT + sep)) {
    res.writeHead(403).end();
    return;
  }
  let st;
  try { st = await stat(filePath); } catch { res.writeHead(404).end(); return; }
  if (!st.isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, {
    'content-type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'content-length': String(st.size),
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  pipeline(createReadStream(filePath), res).catch(() => res.destroy());
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(u.pathname);

    if (pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') { res.writeHead(204, CORS_HEADERS).end(); return; }
      if (pathname === '/api/params' && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'POST')) {
        await proxyKv(req, res, PARAMS_KV); return;
      }
      if (pathname === '/api/guestbook' && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'POST')) {
        await proxyKv(req, res, GUESTBOOK_KV); return;
      }
      if (pathname === '/api/suggest' && req.method === 'GET') {
        const q = (u.searchParams.get('q') || '').trim();
        if (!q) { sendJson(res, 400, { ok: false, error: 'missing_q' }); return; }
        try { sendJson(res, 200, await handleSuggest(q)); }
        catch (err) { sendJson(res, 502, { ok: false, error: 'geo_error', detail: String(err && err.message || err) }); }
        return;
      }
      if (pathname === '/api/geocode' && req.method === 'GET') {
        const q = (u.searchParams.get('q') || '').trim();
        if (!q) { sendJson(res, 400, { ok: false, error: 'missing_q' }); return; }
        try {
          const result = await handleGeocode(q);
          if (!result) sendJson(res, 404, { ok: false, error: 'no_result' });
          else sendJson(res, 200, result);
        } catch (err) { sendJson(res, 502, { ok: false, error: 'geo_error', detail: String(err && err.message || err) }); }
        return;
      }
      if (pathname === '/api/route' && req.method === 'GET') {
        const coords = u.searchParams.get('coords') || '';
        if (!coords.trim()) { sendJson(res, 400, { ok: false, error: 'missing_coords' }); return; }
        try {
          const result = await handleRoute(coords);
          if (!result) sendJson(res, 502, { ok: false, error: 'route_unavailable' });
          else sendJson(res, 200, result);
        } catch (err) { sendJson(res, 502, { ok: false, error: 'route_error', detail: String(err && err.message || err) }); }
        return;
      }
      if (pathname === '/api/chargers' && req.method === 'GET') {
        const lat = Number(u.searchParams.get('lat')), lon = Number(u.searchParams.get('lon'));
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) { sendJson(res, 400, { ok: false, error: 'missing_location' }); return; }
        try { sendJson(res, 200, await handleChargers(lat, lon, u.searchParams.get('radius'))); }
        catch (err) { sendJson(res, 502, { ok: false, error: 'chargers_error', detail: String(err && err.message || err) }); }
        return;
      }
      sendJson(res, 404, { ok: false, error: 'unknown_api' });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').some(part => part === '..')) {
      res.writeHead(403).end();
      return;
    }

    const target = routes.get(pathname);
    if (target && target.html) {
      const body = pages.get(target.html);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': String(body.length),
        'X-Content-Type-Options': 'nosniff',
      }).end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (target && target.file) {
      const file = new URL(`./html/${target.file.split('/').map(encodeURIComponent).join('/')}`, import.meta.url);
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[extname(target.file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'Content-Length': String(body.length),
      }).end(req.method === 'HEAD' ? undefined : body);
      return;
    }

    if (pathname.startsWith('/assets/')) { await serveAsset(req, res, pathname); return; }

    res.writeHead(404, { 'cache-control': 'no-store' }).end();
  } catch (error) {
    if (error instanceof URIError) { res.writeHead(400).end(); return; }
    if (!res.headersSent) res.writeHead(500).end();
  }
});

server.listen(Number(process.env.PORT || 8000), '0.0.0.0', () => {
  console.log(`EVLAB function server listening on ${server.address().port}`);
});
