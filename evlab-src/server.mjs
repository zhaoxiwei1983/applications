import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlDir = existsSync(path.join(__dirname, 'html', 'index.html')) ? path.join(__dirname, 'html') : __dirname;
const port = Number(process.env.PORT || 8000);
const AMAP_KEY = process.env.AMAP_KEY || '728c69a8783bf202e1175db4ecd1269e';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm'
};

const KV_UPSTREAM = {
  '/api/params': 'https://mantledb.sh/v2/evlab-params-7k3m9x/params',
  '/api/site-edit': 'https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit',
  '/api/guestbook': 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs'
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, data) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function proxyMantle(req, res, pathname) {
  const target = KV_UPSTREAM[pathname];
  if (!target) return false;
  if (req.method === 'OPTIONS') { setCors(res); res.writeHead(204).end(); return true; }
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
  const upstream = await fetch(target, {
    method: req.method,
    headers: { 'Content-Type': req.headers['content-type'] || 'application/json', Accept: 'application/json' },
    body
  });
  const buf = Buffer.from(await upstream.arrayBuffer());
  setCors(res);
  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(buf);
  return true;
}

async function amapJson(api, params) {
  const url = new URL('https://restapi.amap.com/v3/' + api);
  url.searchParams.set('key', AMAP_KEY);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  const resp = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!resp.ok) throw new Error('AMAP_HTTP_' + resp.status);
  return resp.json();
}

function locToLatLon(location) {
  const parts = String(location || '').split(',').map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  return { lon: parts[0], lat: parts[1] };
}

async function photonFirst(q) {
  try {
    const u = new URL('https://photon.komoot.io/api/');
    u.searchParams.set('limit', '1'); u.searchParams.set('q', q);
    const r = await fetch(u, { signal: AbortSignal.timeout(4200) });
    const j = await r.json();
    const f = j.features && j.features[0];
    if (!f) return null;
    const [lon, lat] = f.geometry.coordinates;
    const p = f.properties || {};
    return { lat, lon, name: p.name || p.city || p.state || q, sub: [p.district, p.city, p.state, p.country].filter(Boolean).join(' · ') };
  } catch { return null; }
}

async function handleSuggest(q) {
  const items = [];
  try {
    const j = await amapJson('assistant/inputtips', { keywords: q, datatype: 'all', city: '', citylimit: 'false' });
    for (const t of j.tips || []) {
      const ll = locToLatLon(t.location);
      if (!ll) continue;
      items.push({ name: t.name || q, sub: [t.district, t.address].filter(Boolean).join(' · '), lat: ll.lat, lon: ll.lon, src: 'amap' });
    }
  } catch {}
  if (items.length < 3) {
    const p = await photonFirst(q);
    if (p && !items.some(x => Math.abs(x.lat - p.lat) < 1e-5 && Math.abs(x.lon - p.lon) < 1e-5)) items.push({ ...p, src: 'photon' });
  }
  return { items: items.slice(0, 10) };
}

async function handleGeocode(q) {
  try {
    const j = await amapJson('geocode/geo', { address: q, city: '', batch: 'false' });
    const g = j.geocodes && j.geocodes[0];
    const ll = g && locToLatLon(g.location);
    if (ll) return { name: g.formatted_address || q, lat: ll.lat, lon: ll.lon, src: 'amap', level: g.level || '' };
  } catch {}
  const p = await photonFirst(q);
  if (p) return { name: p.name, lat: p.lat, lon: p.lon, src: 'photon' };
  return { lat: null, lon: null };
}

async function handleIpLocate(req) {
  const raw = String(req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim();
  const ip = raw.replace(/^::ffff:/, '');
  const pub = ip && ip !== '127.0.0.1' && ip !== '::1' && !/^10\./.test(ip) && !/^192\.168\./.test(ip) && !/^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  try {
    const j = await amapJson('ip', pub ? { ip } : {});
    const m = String(j.rectangle || '').match(/(-?[\d.]+),(-?[\d.]+);(-?[\d.]+),(-?[\d.]+)/);
    if (!m) return {};
    return { lat: (+m[2] + +m[4]) / 2, lon: (+m[1] + +m[3]) / 2, city: j.city || '', src: 'amap-ip' };
  } catch (e) { return {}; }
}

async function handleChargers(query) {
  const lat = Number(query.get('lat')), lon = Number(query.get('lon')), radius = Math.min(50000, Math.max(1000, Number(query.get('radius')) || 18000));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { items: [] };
  const j = await amapJson('place/around', {
    location: `${lon.toFixed(6)},${lat.toFixed(6)}`, radius, types: '011100',
    offset: 20, page: 1, extensions: 'all', sortrule: 'distance'
  });
  const items = (j.pois || []).map(p => {
    const ll = locToLatLon(p.location);
    if (!ll) return null;
    return { id: p.id, name: p.name || '充电站', lat: ll.lat, lon: ll.lon, address: p.address || '', dist: Number(p.distance) || 0, src: 'amap' };
  }).filter(Boolean);
  return { items };
}

function stepName(step) {
  let name = String(step.road || '').trim();
  const instruction = String(step.instruction || '');
  const m = instruction.match(/途径([^，。]+?)(?:向[东南西北]|行驶|$)/);
  if (m) {
    const extra = m[1].split(/[、,]/).map(s => s.trim()).filter(Boolean).slice(0, 6).join(' ');
    if (extra && !name.includes(extra.slice(0, 4))) name = (name + ' ' + extra).trim();
  }
  return name || instruction.replace(/^沿/, '').slice(0, 80) || '道路';
}

function parsePolyline(polyline) {
  const coords = [];
  for (const pair of String(polyline || '').split(';')) {
    const [lon, lat] = pair.split(',').map(Number);
    if (Number.isFinite(lon) && Number.isFinite(lat)) coords.push([lon, lat]);
  }
  return coords;
}

async function handleRoute(query) {
  const raw = String(query.get('coords') || '');
  const points = raw.split(';').map(s => locToLatLon(s)).filter(Boolean);
  if (points.length < 2) {
    const error = new Error('coords 需要至少两个 lng,lat 点'); error.status = 400; error.code = 'BAD_COORDS'; throw error;
  }
  const origin = points[0], destination = points[points.length - 1], waypoints = points.slice(1, -1);
  const j = await amapJson('direction/driving', {
    origin: `${origin.lon},${origin.lat}`,
    destination: `${destination.lon},${destination.lat}`,
    waypoints: waypoints.map(p => `${p.lon},${p.lat}`).join(';'),
    extensions: 'all', strategy: 0, ferry: 1, road: 0
  });
  const path = j.route && j.route.paths && j.route.paths[0];
  if (String(j.status) !== '1' || !path) {
    const error = new Error(j.info || j.infocode || 'AMAP_ROUTE_FAILED'); error.status = 502; error.code = 'AMAP_ROUTE_FAILED'; throw error;
  }
  const coords = [];
  const steps = (path.steps || []).map(s => {
    const cs = parsePolyline(s.polyline);
    if (cs.length) coords.push(...cs);
    return { name: stepName(s), ref: '', distance: Number(s.distance) || 0, duration: Number(s.duration) || 0, geometry: { coordinates: cs } };
  });
  return {
    code: 'Ok', source: '高德路线',
    routes: [{ geometry: { coordinates: coords }, distance: Number(path.distance) || 0, duration: Number(path.duration) || 0, legs: [{ steps }] }]
  };
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (await proxyMantle(req, res, p)) return;
  if (req.method === 'OPTIONS') { setCors(res); res.writeHead(204).end(); return; }
  try {
    if (p === '/api/suggest') return sendJson(res, 200, await handleSuggest(url.searchParams.get('q') || ''));
    if (p === '/api/geocode') return sendJson(res, 200, await handleGeocode(url.searchParams.get('q') || ''));
    if (p === '/api/ip-locate') return sendJson(res, 200, await handleIpLocate(req));
    if (p === '/api/chargers') return sendJson(res, 200, await handleChargers(url.searchParams));
    if (p === '/api/route') return sendJson(res, 200, await handleRoute(url.searchParams));
    sendJson(res, 404, { code: 'NOT_FOUND', message: p });
  } catch (error) {
    sendJson(res, error.status || 502, { code: error.code || 'API_ERROR', message: String(error && error.message || error) });
  }
}

async function resolveStatic(pathname) {
  const decoded = decodeURIComponent(pathname);
  const normalized = path.posix.normalize(decoded);
  const candidates = [];
  if (normalized.startsWith('/assets/')) candidates.push(path.join(__dirname, normalized), path.join(htmlDir, normalized));
  candidates.push(path.join(htmlDir, normalized));
  for (let candidate of candidates) {
    if (!candidate.startsWith(__dirname)) continue;
    try {
      const st = await stat(candidate);
      if (st.isDirectory()) candidate = path.join(candidate, 'index.html');
      return { file: candidate, st: await stat(candidate) };
    } catch {}
    if (!path.extname(candidate)) {
      const withHtml = candidate + '.html';
      try { return { file: withHtml, st: await stat(withHtml) }; } catch {}
    }
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
    const found = await resolveStatic(url.pathname);
    if (!found) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found'); return; }
    const type = MIME[path.extname(found.file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': found.st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    if (found.file.endsWith('.html') || found.file.endsWith('.htm')) {
      const buf = await readFile(found.file);
      return res.end(buf);
    }
    return createReadStream(found.file).pipe(res);
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Server error: ' + (error && error.message || error));
  }
});

server.listen(port, '0.0.0.0', () => console.log(`EVLAB server listening on http://0.0.0.0:${port}, htmlDir=${htmlDir}`));
