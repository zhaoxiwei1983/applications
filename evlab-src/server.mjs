// EVLAB 电耗实验室 · Node.js 20 服务端（无外部依赖）
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = +(process.env.PORT || 8000);
const HOST = process.env.HOST || '0.0.0.0';
const AMAP_KEY = process.env.AMAP_KEY || '';
const BAIDU_KEY = process.env.BAIDU_KEY || '';
const TENCENT_KEY = process.env.TENCENT_KEY || '';
const VERSION = '5.105.0';
const USER_AGENT = 'EVLAB-Server/5.105';

const KV = {
  params: 'https://mantledb.sh/v2/evlab-params-7k3m9x/params',
  siteEdit: 'https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit',
  guestbook: 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs'
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function sendText(res, code, text, type) {
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}
async function fetchJson(url, ms = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}
function amapUrl(pathname, params) {
  const u = new URL('https://restapi.amap.com' + pathname);
  u.searchParams.set('key', AMAP_KEY);
  for (const k in params) { if (params[k] != null && params[k] !== '') u.searchParams.set(k, String(params[k])); }
  return u.toString();
}
function parseLonLat(loc) {
  const s = String(loc || '').split(','); const lon = +s[0], lat = +s[1];
  if (!isFinite(lon) || !isFinite(lat)) return null; return { lon, lat };
}
function parseCoords(raw) {
  return String(raw || '').split(';').map(s => s.trim()).filter(Boolean).map(s => { const p = s.split(','); return { lon: +p[0], lat: +p[1] }; }).filter(p => isFinite(p.lon) && isFinite(p.lat));
}
async function geocode(q) {
  if (AMAP_KEY) {
    try {
      const j = await fetchJson(amapUrl('/v3/geocode/geo', { address: q }), 6000);
      const g = j && Array.isArray(j.geocodes) && j.geocodes[0]; const ll = g && parseLonLat(g.location);
      if (ll) return { lat: ll.lat, lon: ll.lon, name: g.formatted_address || g.level || q, src: 'amap' };
    } catch (e) { /* fall through */ }
  }
  try {
    const j = await fetchJson('https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(q), 5000);
    const f = j && j.features && j.features[0];
    if (f && f.geometry && Array.isArray(f.geometry.coordinates)) {
      const p = f.properties || {}; const nm = [p.name, p.city, p.state].filter(Boolean)[0] || q;
      return { lat: +f.geometry.coordinates[1], lon: +f.geometry.coordinates[0], name: nm, src: 'photon' };
    }
  } catch (e) { /* ignore */ }
  return null;
}
async function suggest(q) {
  if (AMAP_KEY) {
    try {
      const j = await fetchJson(amapUrl('/v3/assistant/inputtips', { keywords: q, datatype: 'all' }), 6000);
      const tips = j && Array.isArray(j.tips) ? j.tips : []; const items = [];
      for (const t of tips) {
        const ll = parseLonLat(t.location); if (!ll || !t.name) continue;
        const sub = [t.district, t.address].filter(x => x && typeof x === 'string').join(' · ');
        items.push({ name: String(t.name), sub: sub || '在线地址', lat: ll.lat, lon: ll.lon, src: 'amap' });
        if (items.length >= 12) break;
      }
      if (items.length) return items;
    } catch (e) { /* fall through */ }
  }
  try {
    const j = await fetchJson('https://photon.komoot.io/api/?limit=8&q=' + encodeURIComponent(q), 5000); const items = [];
    ((j && j.features) || []).forEach(f => {
      const c = f && f.geometry && f.geometry.coordinates; if (!c) return;
      const p = f.properties || {}; const name = p.name || p.street || p.city || q;
      const sub = [p.city, p.state, p.country].filter(Boolean).join(' · ');
      items.push({ name: String(name), sub: sub || '在线地址', lat: +c[1], lon: +c[0], src: 'photon' });
    });
    return items;
  } catch (e) { return []; }
}
function amapStepToOsrm(step) {
  const coords = String(step.polyline || '').split(';').map(s => s.trim()).filter(Boolean).map(s => { const p = s.split(','); return [+p[0], +p[1]]; }).filter(c => isFinite(c[0]) && isFinite(c[1]));
  const tmcs = Array.isArray(step.tmcs) ? step.tmcs.map(t => ({ distance: Math.max(0, +t.distance || 0), status: t.status || '未知' })) : null;
  // v5.99：保留 toll_road 与导航指令，用于高速/绕城限速识别（高德长路段 road 常是“施园桥/明字屯互通”等立交名）
  return { distance: Math.max(0, +step.distance || 0), duration: Math.max(0, +step.duration || 0), name: step.road || '', ref: step.toll_road || '', hint: step.instruction || '', geometry: { type: 'LineString', coordinates: coords }, tmcs };
}
function amapPathToRoute(p) {
  const steps = (p.steps || []).map(amapStepToOsrm); const coords = [];
  steps.forEach(st => { st.geometry.coordinates.forEach(c => { const last = coords[coords.length - 1]; if (!last || last[0] !== c[0] || last[1] !== c[1]) coords.push(c); }); });
  return { geometry: { type: 'LineString', coordinates: coords }, distance: Math.max(0, +p.distance || 0), duration: Math.max(0, +p.duration || 0), trafficLights: Math.max(0, +p.traffic_lights || 0), legs: [{ steps }] };
}
async function amapDriving(coords) {
  await amapThrottle();
  const origin = coords[0].lon.toFixed(6) + ',' + coords[0].lat.toFixed(6);
  const dest = coords[coords.length - 1].lon.toFixed(6) + ',' + coords[coords.length - 1].lat.toFixed(6);
  const mid = coords.slice(1, -1).map(c => c.lon.toFixed(6) + ',' + c.lat.toFixed(6));
  const params = { origin, destination: dest, extensions: 'all', strategy: 0 };
  if (mid.length) params.waypoints = mid.join(';');
  const j = await fetchJson(amapUrl('/v3/direction/driving', params), 12000);
  if (!j || String(j.status) !== '1' || !Array.isArray(j.route && j.route.paths) || !j.route.paths.length) throw new Error('amap route empty');
  const path = j.route.paths[0];
  if (!path || !Array.isArray(path.steps) || !path.steps.length) throw new Error('amap path empty');
  return amapPathToRoute(path);
}
async function route(coords) {
  if (!coords || coords.length < 2) return null;
  if (AMAP_KEY) {
    try {
      const routes = []; const maxWaypoints = 16; let i = 0;
      while (i < coords.length - 1) {
        const end = Math.min(coords.length - 1, i + maxWaypoints + 1);
        const part = coords.slice(i, end + 1); const r = await amapDriving(part); routes.push(r); i = end;
      }
      if (routes.length === 1) return routes[0];
      const merged = { geometry: { type: 'LineString', coordinates: [] }, distance: 0, duration: 0, trafficLights: 0, legs: [] };
      routes.forEach(r => {
        r.geometry.coordinates.forEach(c => { const last = merged.geometry.coordinates[merged.geometry.coordinates.length - 1]; if (!last || last[0] !== c[0] || last[1] !== c[1]) merged.geometry.coordinates.push(c); });
        merged.distance += r.distance; merged.duration += r.duration; merged.trafficLights += r.trafficLights; r.legs.forEach(l => merged.legs.push(l));
      });
      return merged;
    } catch (e) { /* fall back to OSRM */ }
  }
  try {
    const coordStr = coords.map(c => c.lon.toFixed(6) + ',' + c.lat.toFixed(6)).join(';');
    const j = await fetchJson('https://router.project-osrm.org/route/v1/driving/' + coordStr + '?overview=full&geometries=geojson&steps=true&annotations=duration,distance', 10000);
    if (j && j.routes && j.routes[0]) return j.routes[0];
  } catch (e) { /* ignore */ }
  return null;
}

// ---------- 充电站搜索（单点 + 沿途批量） ----------
const chargerCache = new Map();
function chargerCacheGet(key) { const c = chargerCache.get(key); if (c && Date.now() - c.t < 60 * 60 * 1000) return c.items; return null; }
function chargerCacheSet(key, items) { if (chargerCache.size > 2000) chargerCache.clear(); chargerCache.set(key, { t: Date.now(), items: items }); }
// v5.98：向客户端返回各数据源状态（ok / cooldown / quota / off），便于区分“配额用尽”与“确实没有站”
function chargerSourceStatus() {
  const now = Date.now();
  const st = (key, until) => !key ? 'off' : (until > now ? (until - now > 60000 ? 'quota' : 'cooldown') : 'ok');
  return { amap: st(AMAP_KEY, amapBlockedUntil), baidu: st(BAIDU_KEY, baiduBlockedUntil), tencent: st(TENCENT_KEY, tencentBlockedUntil) };
}
function amapPoiToItem(p) {
  const ll = parseLonLat(p && p.location); if (!ll) return null;
  const distM = Math.max(0, +p.distance || 0); const be = p.biz_ext || {};
  const tel = Array.isArray(p.tel) ? (p.tel.length ? p.tel[0] : []) : (p.tel || '');
  return { id: p.id || '', name: p.name || '充电站', lat: ll.lat, lon: ll.lon, address: typeof p.address === 'string' ? p.address : '', dist: +(distM / 1000).toFixed(3), tag: p.type || '', type: p.type || '', tel, rating: be.rating || null, bizExt: { cost: be.cost || [], open_time: be.open_time || '', opentime2: be.opentime2 || '', rating: be.rating || '', operator: p.business_area || '', keytag: p.keytag || '', rectag: p.rectag || '' } };
}
let amapNextSlot = 0;
let amapBlockedUntil = 0;
async function amapThrottle() {
  const now = Date.now();
  const wait = Math.max(0, amapNextSlot - now);
  amapNextSlot = Math.max(now, amapNextSlot) + 200;
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}
function markAmapBlocked(ic, info) {
  const code = String(ic || ''), msg = String(info || '');
  // 日配额用尽（10003 / 10044）后短时间不再请求高德，直接走备选源；QPS 超限（10021 / 10004）短暂冷却
  if (code === '10003' || code === '10044' || /DAILY_QUERY|DAY_QUERY/i.test(msg)) amapBlockedUntil = Date.now() + 10 * 60 * 1000;
  else if (code === '10021' || code === '10004' || /CUQPS|LIMIT/i.test(msg)) amapBlockedUntil = Date.now() + 5000;
}
async function amapAround(lat, lon, radius, page) {
  if (!AMAP_KEY || Date.now() < amapBlockedUntil) return [];
  const rad = Math.max(500, Math.min(50000, Math.round(+radius || 30000)));
  const pg = Math.max(1, Math.min(100, Math.round(+page || 1)));
  const ck = (+lat).toFixed(4) + ',' + (+lon).toFixed(4) + ',' + rad + ',' + pg;
  const cached = chargerCacheGet(ck); if (cached) return cached;
  let j = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await amapThrottle();
    try {
      // v5.96：只按充电站 POI 类型 011100 搜索，不加“充电站”关键词过滤，避免漏掉“比亚迪闪充站/超充站”等不带“充电站”字样的站点
      j = await fetchJson(amapUrl('/v3/place/around', { location: (+lon).toFixed(6) + ',' + (+lat).toFixed(6), types: '011100', radius: rad, offset: 25, page: pg, extensions: 'all', sortrule: 'distance' }), 9000);
      const st = String(j && j.status), ic = String(j && j.infocode);
      if (st === '1') break;
      markAmapBlocked(ic, j && j.info);
      if (ic === '10021' || /CUQPS|LIMIT/i.test(String(j && j.info || ''))) { await new Promise(r => setTimeout(r, 350 * (attempt + 1))); j = null; continue; }
      break;
    } catch (e) { j = null; await new Promise(r => setTimeout(r, 300 * (attempt + 1))); }
  }
  if (!j || String(j.status) !== '1') return [];
  const pois = Array.isArray(j.pois) ? j.pois : [];
  const items = pois.map(amapPoiToItem).filter(Boolean);
  chargerCacheSet(ck, items);
  return items;
}

// ---------- 百度地图备选充电站源（BD-09 ↔ GCJ-02） ----------
const BD_X_PI = Math.PI * 3000 / 180;
function gcj02ToBd09(lng, lat) {
  const z = Math.sqrt(lng * lng + lat * lat) + 0.00002 * Math.sin(lat * BD_X_PI);
  const th = Math.atan2(lat, lng) + 0.000003 * Math.cos(lng * BD_X_PI);
  return { lng: z * Math.cos(th) + 0.0065, lat: z * Math.sin(th) + 0.006 };
}
function bd09ToGcj02(lng, lat) {
  const x = lng - 0.0065, y = lat - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * BD_X_PI);
  const th = Math.atan2(y, x) - 0.000003 * Math.cos(x * BD_X_PI);
  return { lng: z * Math.cos(th), lat: z * Math.sin(th) };
}
let baiduNextSlot = 0, baiduBlockedUntil = 0;
async function baiduThrottle() {
  const now = Date.now();
  const wait = Math.max(0, baiduNextSlot - now);
  baiduNextSlot = Math.max(now, baiduNextSlot) + 80;
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}
function markBaiduBlocked(status, msg) {
  const st = String(status || ''), m = String(msg || '');
  // 301/302 配额超限、101/200 服务或权限被禁用：短时间不再请求百度，直接走腾讯备选源
  if (st === '301' || st === '302' || st === '101' || st === '200' || /配额|超限|禁用/.test(m)) baiduBlockedUntil = Date.now() + 10 * 60 * 1000;
  else if (st === '401' || /并发/.test(m)) baiduBlockedUntil = Date.now() + 5000;
}
function baiduPoiToItem(r, center) {
  const loc = r && r.location; if (!loc || !isFinite(+loc.lat) || !isFinite(+loc.lng)) return null;
  const g = bd09ToGcj02(+loc.lng, +loc.lat);
  const di = r.detail_info || {};
  const tel = r.telephone || '';
  const distKm = center ? Math.round(haversineKm(center.lat, center.lon, g.lat, g.lng) * 1000) / 1000 : 0;
  const priceRaw = di.price != null && di.price !== '' ? String(di.price) : '';
  return {
    id: 'bd_' + (r.uid || (r.name + '|' + g.lat.toFixed(4) + ',' + g.lng.toFixed(4))),
    name: r.name || '充电站', lat: g.lat, lon: g.lng, address: typeof r.address === 'string' ? r.address : '', dist: distKm,
    tag: di.type || '', type: di.type || '', tel, rating: di.overall_rating || null,
    bizExt: { cost: priceRaw ? [priceRaw] : [], open_time: di.shop_hours || '', opentime2: '', rating: di.overall_rating || '', operator: di.tag || '', keytag: '', rectag: '' }
  };
}
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
async function baiduSearch(query, c, rad, pageNum) {
  if (!BAIDU_KEY || Date.now() < baiduBlockedUntil) return [];
  for (let attempt = 0; attempt < 3; attempt++) {
    await baiduThrottle();
    try {
      const u = 'https://api.map.baidu.com/place/v2/search?query=' + encodeURIComponent(query) +
        '&location=' + c.lat.toFixed(6) + ',' + c.lng.toFixed(6) + '&radius=' + rad +
        '&output=json&scope=2&page_size=20&page_num=' + pageNum + '&ak=' + encodeURIComponent(BAIDU_KEY);
      const j = await fetchJson(u, 9000);
      if (j && String(j.status) === '0') return Array.isArray(j.results) ? j.results : [];
      markBaiduBlocked(j && j.status, j && j.message);
      if (String(j && j.status) === '401') { await new Promise(r => setTimeout(r, 250 * (attempt + 1))); continue; }
      break;
    } catch (e) { /* retry */ }
    await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
  }
  return [];
}
async function baiduAround(lat, lon, radius, page) {
  if (!BAIDU_KEY || Date.now() < baiduBlockedUntil) return [];
  const rad = Math.max(500, Math.min(50000, Math.round(+radius || 30000)));
  const pg = Math.max(1, Math.min(10, Math.round(+page || 1)));
  const ck = 'bd:' + (+lat).toFixed(4) + ',' + (+lon).toFixed(4) + ',' + rad + ',' + pg;
  const cached = chargerCacheGet(ck); if (cached) return cached;
  const c = gcj02ToBd09(+lon, +lat);
  const primary = await baiduSearch('充电站', c, rad, pg - 1);
  const merged = primary.slice();
  const seen = new Set(merged.map(r => r.uid || (r.name + '|' + (r.location && r.location.lat) + ',' + (r.location && r.location.lng))));
  // v5.96：百度对“比亚迪闪充站”等品牌超充站的召回不稳定，补一条“比亚迪超充”查询（仅第一页，控制调用量）
  if (pg === 1) {
    const extra = await baiduSearch('比亚迪超充', c, rad, 0);
    extra.forEach(r => {
      const nm = String(r.name || ''), tag = String((r.detail_info && r.detail_info.tag) || '');
      if (!/充电|超充|闪充/.test(nm) && !/充电/.test(tag)) return;
      const k = r.uid || (r.name + '|' + (r.location && r.location.lat) + ',' + (r.location && r.location.lng));
      if (!seen.has(k)) { seen.add(k); merged.push(r); }
    });
  }
  const items = merged.map(r => baiduPoiToItem(r, { lat: +lat, lon: +lon })).filter(Boolean);
  chargerCacheSet(ck, items);
  return items;
}

// ---------- 腾讯地图第三备用充电站源（GCJ-02，与高德一致） ----------
let tencentNextSlot = 0, tencentBlockedUntil = 0;
async function tencentThrottle() {
  const now = Date.now();
  const wait = Math.max(0, tencentNextSlot - now);
  tencentNextSlot = Math.max(now, tencentNextSlot) + 200;
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}
function markTencentBlocked(status, msg) {
  const st = String(status || ''), m = String(msg || '');
  if (st === '121' || /每日调用量|每日配额|日配额|配额|超限/.test(m)) tencentBlockedUntil = Date.now() + 10 * 60 * 1000;
  else if (st === '120' || /QPS|每秒|频率|并发/i.test(m)) tencentBlockedUntil = Date.now() + 5000;
  else if (st === '110' || st === '111' || st === '190') tencentBlockedUntil = Date.now() + 10 * 60 * 1000;
}
function tencentPoiToItem(r, center) {
  const loc = r && r.location; if (!loc || !isFinite(+loc.lat) || !isFinite(+loc.lng)) return null;
  const distKm = center ? Math.round(haversineKm(center.lat, center.lon, +loc.lat, +loc.lng) * 1000) / 1000 : (isFinite(+r._distance) ? Math.round(+r._distance) / 1000 : 0);
  return {
    id: 'tx_' + (r.id || (r.title + '|' + (+loc.lat).toFixed(4) + ',' + (+loc.lng).toFixed(4))),
    name: r.title || '充电站', lat: +loc.lat, lon: +loc.lng, address: typeof r.address === 'string' ? r.address : '', dist: distKm,
    tag: r.category || '', type: r.category || '', tel: r.tel || '', rating: null,
    bizExt: { cost: [], open_time: '', opentime2: '', rating: '', operator: '', keytag: '', rectag: '' }
  };
}
async function tencentSearch(keyword, lat, lon, rad, pageIndex) {
  if (!TENCENT_KEY || Date.now() < tencentBlockedUntil) return [];
  for (let attempt = 0; attempt < 3; attempt++) {
    await tencentThrottle();
    try {
      const u = 'https://apis.map.qq.com/ws/place/v1/search?keyword=' + encodeURIComponent(keyword) +
        '&boundary=' + encodeURIComponent('nearby(' + (+lat).toFixed(6) + ',' + (+lon).toFixed(6) + ',' + rad + ',1)') +
        '&page_size=20&page_index=' + pageIndex + '&key=' + encodeURIComponent(TENCENT_KEY);
      const j = await fetchJson(u, 9000);
      const st = String(j && j.status);
      if (st === '0') return Array.isArray(j.data) ? j.data : [];
      markTencentBlocked(st, j && j.message);
      if (st === '120') { await new Promise(r => setTimeout(r, 300 * (attempt + 1))); continue; }
      break;
    } catch (e) { await new Promise(r => setTimeout(r, 250 * (attempt + 1))); }
  }
  return [];
}
async function tencentAround(lat, lon, radius, page) {
  if (!TENCENT_KEY || Date.now() < tencentBlockedUntil) return [];
  const rad = Math.max(500, Math.min(50000, Math.round(+radius || 30000)));
  const pg = Math.max(1, Math.min(10, Math.round(+page || 1)));
  const ck = 'tx:' + (+lat).toFixed(4) + ',' + (+lon).toFixed(4) + ',' + rad + ',' + pg;
  const cached = chargerCacheGet(ck); if (cached) return cached;
  const isCharger = r => /充电|超充|闪充/.test(String(r && r.title || '')) || /充电/.test(String(r && r.category || ''));
  const primary = (await tencentSearch('充电站', +lat, +lon, rad, pg)).filter(isCharger);
  const merged = primary.slice();
  const seen = new Set(merged.map(r => r.id || (r.title + '|' + (r.location && r.location.lat) + ',' + (r.location && r.location.lng))));
  // v5.97：与百度一致，第一页补查“比亚迪超充”，避免漏掉不带“充电站”字样的闪充站
  if (pg === 1) {
    const extra = await tencentSearch('比亚迪超充', +lat, +lon, rad, 1);
    extra.forEach(r => {
      if (!isCharger(r)) return;
      const k = r.id || (r.title + '|' + (r.location && r.location.lat) + ',' + (r.location && r.location.lng));
      if (!seen.has(k)) { seen.add(k); merged.push(r); }
    });
  }
  const items = merged.map(r => tencentPoiToItem(r, { lat: +lat, lon: +lon })).filter(Boolean);
  chargerCacheSet(ck, items);
  return items;
}

// ---------- OpenStreetMap Overpass 兜底充电站源（无 Key，WGS-84 → GCJ-02） ----------
const OSM_MIRRORS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const OSM_A = 6378245.0, OSM_EE = 0.00669342162296594323;
function osmOutOfChina(lat, lon) { return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271; }
function osmTfLat(x, y) {
  let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
  r += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
  r += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320.0 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
  return r;
}
function osmTfLon(x, y) {
  let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
  r += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
  r += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
  return r;
}
function wgs84ToGcj02(lat, lon) {
  if (osmOutOfChina(lat, lon)) return { lat, lon };
  let dLat = osmTfLat(lon - 105.0, lat - 35.0), dLon = osmTfLon(lon - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * Math.PI;
  let magic = Math.sin(radLat); magic = 1 - OSM_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / ((OSM_A * (1 - OSM_EE)) / (magic * sqrtMagic) * Math.PI);
  dLon = (dLon * 180.0) / (OSM_A / sqrtMagic * Math.cos(radLat) * Math.PI);
  return { lat: lat + dLat, lon: lon + dLon };
}
function osmPoiToItem(el, center) {
  const t = (el && el.tags) || {};
  const lat0 = el.lat != null ? +el.lat : (el.center && +el.center.lat), lon0 = el.lon != null ? +el.lon : (el.center && +el.center.lon);
  if (!isFinite(lat0) || !isFinite(lon0)) return null;
  const txt = [t.name, t.operator, t.brand, t.network, t.description].filter(Boolean).join(' ');
  if (/换电|swap|bicycle|e-?bike|scooter|电动自行车|电瓶车|两轮|三轮|街电|充电宝|power\s*bank/i.test(txt)) return null;
  if (t.motorcar === 'no' || (t.bicycle === 'yes' && t.motorcar !== 'yes')) return null;
  const op = [t.operator, t.brand, t.network].filter(Boolean).join(' ');
  const name = String(t.name || op || '').trim();
  if (!name) return null;
  const g = wgs84ToGcj02(lat0, lon0);
  const tags = { operator: t.operator || '', brand: t.brand || '', network: t.network || '', name: t.name || '' };
  Object.keys(t).forEach(k => { if (/output|maxpower|power_kw/i.test(k)) tags[k] = t[k]; });
  const addr = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join('');
  const distKm = center ? Math.round(haversineKm(center.lat, center.lon, g.lat, g.lon) * 1000) / 1000 : 0;
  return {
    id: 'osm_' + (el.type || 'n') + '_' + (el.id || (name + '|' + g.lat.toFixed(4) + ',' + g.lon.toFixed(4))),
    name, lat: g.lat, lon: g.lon, address: addr || (t['addr:full'] || ''), dist: distKm,
    tag: [t.operator, t.brand, t.network, t.category].filter(Boolean).join(' ') || '充电站', type: '充电站',
    tel: t.phone || '', rating: null, operator: op, tags,
    bizExt: { cost: [], open_time: t.opening_hours || '', opentime2: '', rating: '', operator: op, keytag: '', rectag: '' }
  };
}
async function osmAround(lat, lon, radius) {
  const rad = Math.max(1000, Math.min(50000, Math.round(+radius || 30000)));
  const ck = 'osm:' + (+lat).toFixed(3) + ',' + (+lon).toFixed(3) + ',' + rad;
  const cached = chargerCacheGet(ck); if (cached) return cached;
  const q = '[out:json][timeout:18];(node(around:' + rad + ',' + (+lat).toFixed(5) + ',' + (+lon).toFixed(5) + ')["amenity"="charging_station"];way(around:' + rad + ',' + (+lat).toFixed(5) + ',' + (+lon).toFixed(5) + ')["amenity"="charging_station"];relation(around:' + rad + ',' + (+lat).toFixed(5) + ',' + (+lon).toFixed(5) + ')["amenity"="charging_station"];);out center 60;';
  let els = [];
  for (const host of OSM_MIRRORS) {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const r = await fetch(host + '?data=' + encodeURIComponent(q), { signal: ctrl.signal, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
      if (r.ok) {
        const j = await r.json();
        if (j && Array.isArray(j.elements) && j.elements.length) { els = j.elements; break; }
      }
    } catch (e) { /* try next mirror */ }
    finally { clearTimeout(timer); }
  }
  const items = els.map(el => osmPoiToItem(el, { lat: +lat, lon: +lon })).filter(Boolean);
  if (items.length) chargerCacheSet(ck, items);
  return items;
}

async function chargers(lat, lon, radius, page) {
  let items = await amapAround(lat, lon, radius, page);
  if (!items.length && BAIDU_KEY) items = await baiduAround(lat, lon, radius, page);
  if (!items.length && TENCENT_KEY) items = await tencentAround(lat, lon, radius, page);
  if (!items.length) items = await osmAround(lat, lon, radius);
  return items;
}
async function chargersAlong(points, radius, pages) {
  if (!points.length) return { items: [], provider: 'none' };
  const rad = Math.max(500, Math.min(50000, Math.round(+radius || 30000)));
  const maxPages = Math.max(1, Math.min(3, Math.round(+pages || 1)));
  const map = new Map();
  let usedBaidu = false, usedTencent = false, usedOsm = false;
  function addAll(items) { items.forEach(it => { const key = it.id || (it.name + '|' + it.lat.toFixed(4) + ',' + it.lon.toFixed(4)); if (!map.has(key)) map.set(key, it); }); }
  const emptyPts = [];
  let cursor = 0;
  async function worker() {
    while (cursor < points.length) {
      const pt = points[cursor++];
      let first = await amapAround(pt.lat, pt.lon, rad, 1);
      let pageFull = 25, src = 'amap';
      if (!first.length && BAIDU_KEY) {
        first = await baiduAround(pt.lat, pt.lon, rad, 1);
        if (first.length) { src = 'baidu'; usedBaidu = true; }
      }
      if (!first.length && TENCENT_KEY) {
        first = await tencentAround(pt.lat, pt.lon, rad, 1);
        if (first.length) { src = 'tencent'; usedTencent = true; }
      }
      if (!first.length) emptyPts.push(pt);
      if (src !== 'amap') pageFull = 20;
      addAll(first);
      for (let pg = 2; pg <= maxPages && first.length >= pageFull; pg++) {
        const more = src === 'tencent' ? await tencentAround(pt.lat, pt.lon, rad, pg) : (src === 'baidu' ? await baiduAround(pt.lat, pt.lon, rad, pg) : await amapAround(pt.lat, pt.lon, rad, pg));
        addAll(more);
        if (more.length < pageFull) break;
      }
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(4, points.length); i++) workers.push(worker());
  await Promise.all(workers);
  // v5.101：三家地图 Key 均无结果（配额用尽/缺失）时，用 OpenStreetMap Overpass 兜底补齐空采样点（最多 8 个点，2 并发）
  if (emptyPts.length) {
    const step = Math.max(1, Math.ceil(emptyPts.length / 8));
    const sub = emptyPts.filter((_, i) => i % step === 0);
    let oi = 0;
    async function osmWorker() {
      while (oi < sub.length) {
        const pt = sub[oi++];
        const arr = await osmAround(pt.lat, pt.lon, Math.max(rad, 30000));
        if (arr.length) { addAll(arr); usedOsm = true; }
      }
    }
    await Promise.all([osmWorker(), osmWorker()]);
  }
  const baseProvider = usedTencent ? (usedBaidu ? 'baidu+tencent' : 'tencent') : (usedBaidu ? 'baidu' : 'amap');
  const provider = usedOsm ? (usedTencent ? 'tencent+osm' : usedBaidu ? 'baidu+osm' : 'osm') : baseProvider;
  const items = Array.from(map.values());
  return { items, provider: items.length ? provider : 'none', sources: Object.assign({ osm: 'ok' }, chargerSourceStatus()) };
}

// ---------- v5.103：真实绕行计算（A→充电站→B 与 A→B 对比），用于沿途列表修正“对面服务区/需绕远”的估算 ----------
const detourCache = new Map();
// v5.104：根据真实途经路线（A→充电站→B）判断是否需要下高速：站点附近仍走高速主线/服务区→不需下高速；需经出口/匝道/普通道路→需下高速
function analyzeViaRoute(viaR, station, onHighway) {
  const steps = (viaR.legs || []).flatMap(l => l.steps || []);
  if (!steps.length) return { requiresExit: null, viaServiceArea: false, viaRoad: '' };
  let cum = 0, bestD = Infinity, bestCum = 0, bestRoad = '';
  const ranges = [];
  steps.forEach(st => {
    const coords = (st.geometry && st.geometry.coordinates) || [];
    const start = cum;
    for (let i = 0; i < coords.length; i++) {
      if (i > 0) cum += haversineKm(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
      const d = haversineKm(station.lat, station.lon, coords[i][1], coords[i][0]);
      if (d < bestD) { bestD = d; bestCum = cum; bestRoad = st.name || st.ref || ''; }
    }
    ranges.push({ st, start, end: cum });
  });
  const near = ranges.filter(r => r.end >= bestCum - 0.6 && r.start <= bestCum + 0.6);
  const allText = near.map(r => [r.st.name, r.st.ref, r.st.hint].filter(Boolean).join(' ')).join(' ');
  const viaServiceArea = /服务区|停车区/.test(allText);
  const isHighwayStep = st => {
    const nm = String(st.name || ''), rf = String(st.ref || ''), hn = String(st.hint || '');
    if (/入口|出口|匝道|收费站/.test(nm + ' ' + hn)) return false;
    return /高速|快速|高架|环线|绕城|[二三四五六]环/.test(nm + ' ' + hn) || /高速/.test(rf);
  };
  const nearHighway = near.some(r => isHighwayStep(r.st));
  let requiresExit = null;
  if (onHighway) requiresExit = viaServiceArea ? false : !nearHighway;
  else requiresExit = false;
  return { requiresExit, viaServiceArea, viaRoad: bestRoad };
}
async function detourCalc(from, to, via, directSec, directM, onHighway) {
  if (!from || !to || !via) return null;
  const key = [from.lon, from.lat, to.lon, to.lat, via.lon, via.lat].map(x => (+x).toFixed(4)).join(';') + '|' + (onHighway ? '1' : '0');
  const c = detourCache.get(key);
  if (c && Date.now() - c.t < 60 * 60 * 1000) return c.v;
  const viaR = await route([from, via, to]);
  if (!viaR) return null;
  let dSec = +directSec || 0, dM = +directM || 0, source = 'amap-via';
  if (!(dSec > 0) || !(dM > 0)) {
    const directR = await route([from, to]);
    if (!directR) return null;
    dSec = +directR.duration || 0; dM = +directR.distance || 0; source = 'amap-both';
  }
  const viaSec = +viaR.duration || 0, viaM = +viaR.distance || 0;
  const an = analyzeViaRoute(viaR, via, !!onHighway);
  const out = { ok: true, viaSec, viaM, directSec: dSec, directM: dM, extraSec: Math.max(0, viaSec - dSec), extraM: Math.max(0, viaM - dM), source, requiresExit: an.requiresExit, viaServiceArea: an.viaServiceArea, viaRoad: an.viaRoad };
  if (detourCache.size > 2000) detourCache.clear();
  detourCache.set(key, { t: Date.now(), v: out });
  return out;
}

async function ipLocate(req) {
  if (!AMAP_KEY) return null;
  try {
    const j = await fetchJson(amapUrl('/v3/ip', {}), 5000);
    if (!j || !j.rectangle) return null;
    const pts = String(j.rectangle).split(';').map(s => s.split(',').map(Number));
    if (pts.length < 2 || pts.some(p => p.length < 2 || !isFinite(p[0]) || !isFinite(p[1]))) return null;
    const lon = (pts[0][0] + pts[1][0]) / 2, lat = (pts[0][1] + pts[1][1]) / 2;
    return { lat, lon, province: j.province || '', city: j.city || '', src: 'amap-ip' };
  } catch (e) { return null; }
}
async function readBody(req, limit = 1024 * 1024) {
  const chunks = []; let total = 0;
  for await (const chunk of req) { total += chunk.length; if (total > limit) throw new Error('body too large'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function kvProxy(req, res, target) {
  try {
    const method = req.method === 'POST' || req.method === 'PUT' ? req.method : 'GET';
    const headers = { 'User-Agent': USER_AGENT }; let body;
    if (method !== 'GET') { body = await readBody(req); headers['Content-Type'] = req.headers['content-type'] || 'application/json'; }
    const r = await fetch(target, { method, headers, body, cache: 'no-store' });
    const text = await r.text();
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  } catch (e) { sendJson(res, 502, { ok: false, error: 'proxy failed' }); }
}
function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const p = path.normalize(decoded).replace(/^([/\\])+/, '');
  const full = path.join(root, p);
  if (!full.startsWith(root)) return null; return full;
}
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let target = safeJoin(PUBLIC_DIR, pathname); if (!target) return false;
  try {
    if (existsSync(target) && statSync(target).isDirectory()) target = path.join(target, 'index.html');
    if (!existsSync(target) || !statSync(target).isFile()) return false;
    const ext = path.extname(target).toLowerCase(); const stat = statSync(target); const isHtml = ext === '.html' || ext === '.htm';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': isHtml ? 'no-store' : 'public, max-age=86400' });
    if (req.method === 'HEAD') { res.end(); return true; }
    createReadStream(target).pipe(res); return true;
  } catch (e) { return false; }
}
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost'); const pathname = u.pathname;
    if (pathname === '/api/health') return sendJson(res, 200, { ok: true, v: VERSION, amap: !!AMAP_KEY, baidu: !!BAIDU_KEY, tencent: !!TENCENT_KEY, t: Date.now() });
    if (pathname === '/api/geocode') { const r = await geocode(u.searchParams.get('q') || ''); return r ? sendJson(res, 200, r) : sendJson(res, 404, { error: 'not found' }); }
    if (pathname === '/api/suggest') { const items = await suggest(u.searchParams.get('q') || ''); return sendJson(res, 200, { items }); }
    if (pathname === '/api/route') { const coords = parseCoords(u.searchParams.get('coords') || ''); const r = await route(coords); if (!r) return sendJson(res, 502, { error: 'route unavailable' }); return sendJson(res, 200, { code: 0, source: '高德路线', trafficTime: new Date().toISOString(), routes: [r] }); }
    if (pathname === '/api/chargers') { const items = await chargers(u.searchParams.get('lat'), u.searchParams.get('lon'), u.searchParams.get('radius'), u.searchParams.get('page')); return sendJson(res, 200, { items }); }
    if (pathname === '/api/chargers/along') {
      const pts = parseCoords(u.searchParams.get('points') || '');
      const out = await chargersAlong(pts, u.searchParams.get('radius'), u.searchParams.get('pages'));
      return sendJson(res, 200, { items: out.items, count: out.items.length, provider: out.provider, sources: out.sources });
    }
    if (pathname === '/api/detour') {
      const f = parseLonLat(u.searchParams.get('from') || ''), t = parseLonLat(u.searchParams.get('to') || ''), v = parseLonLat(u.searchParams.get('via') || '');
      const out = await detourCalc(f, t, v, u.searchParams.get('directSec'), u.searchParams.get('directM'), u.searchParams.get('onHighway') === '1');
      return out ? sendJson(res, 200, out) : sendJson(res, 502, { ok: false });
    }
    if (pathname === '/api/ip-locate') { const r = await ipLocate(req); return r ? sendJson(res, 200, r) : sendJson(res, 502, { error: 'ip locate unavailable' }); }
    if (pathname === '/api/params') return kvProxy(req, res, KV.params);
    if (pathname === '/api/guestbook') return kvProxy(req, res, KV.guestbook);
    if (pathname === '/api/site-edit') return kvProxy(req, res, KV.siteEdit);
    if (serveStatic(req, res, pathname)) return;
    if (pathname === '/' || pathname === '/index.html') {
      const html = await readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'Content-Length': html.length }); return res.end(html);
    }
    sendText(res, 404, 'Not Found');
  } catch (e) { try { sendText(res, 500, 'Internal Server Error'); } catch (e2) { /* ignore */ } }
});
server.listen(PORT, HOST, () => { console.log('EVLAB v' + VERSION + ' server listening on http://' + HOST + ':' + PORT + (AMAP_KEY ? ' (amap on)' : ' (amap off)')); });
