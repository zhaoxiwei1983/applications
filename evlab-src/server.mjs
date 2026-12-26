import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const VERSION = '5.109.0';
const USER_AGENT = 'EVLAB-Server/5.109';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = +(process.env.PORT || 8000);
const AMAP_KEY = process.env.AMAP_KEY || '';
const BAIDU_KEY = process.env.BAIDU_KEY || '';
const TENCENT_KEY = process.env.TENCENT_KEY || '';
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, 'public')) ? path.join(__dirname, 'public') : __dirname;
const ASSETS_DIR = fs.existsSync(path.join(__dirname, 'assets')) ? path.join(__dirname, 'assets') : path.join(PUBLIC_DIR, 'assets');
const PARAMS_KV = 'https://mantledb.sh/v2/evlab-params-7k3m9x/params';
const GUESTBOOK_KV = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';

// ---------------- 基础工具 ----------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function sendJson(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  }, extra || {}));
  res.end(body);
}
function sendText(res, code, text, type) {
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

async function fetchJson(url, opts = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, Object.assign({}, opts, {
      signal: ctrl.signal,
      headers: Object.assign({ 'User-Agent': USER_AGENT, 'Accept': 'application/json,text/plain,*/*' }, opts.headers || {})
    }));
    const txt = await r.text();
    if (!r.ok) throw new Error('http ' + r.status);
    let j = null;
    try { j = JSON.parse(txt); } catch (e) { throw new Error('bad json'); }
    return j;
  } finally {
    clearTimeout(timer);
  }
}

const memCache = new Map();
function cacheGet(key) {
  const e = memCache.get(key);
  if (!e) return null;
  if (Date.now() > e.exp) { memCache.delete(key); return null; }
  return e.val;
}
function cacheSet(key, val, ttlMs) {
  if (memCache.size > 600) {
    const now = Date.now();
    for (const [k, v] of memCache) { if (now > v.exp) memCache.delete(k); }
    if (memCache.size > 800) memCache.clear();
  }
  memCache.set(key, { val: val, exp: Date.now() + ttlMs });
}
function hashKey(str) {
  return crypto.createHash('sha1').update(str).digest('hex').slice(0, 24);
}

// ---------------- 坐标转换 ----------------
const PI = Math.PI, A_AXIS = 6378245.0, EE = 0.00669342162296594323;
function outOfChina(lat, lon) { return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271; }
function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0;
  ret += (160.0 * Math.sin(y / 12.0 * PI) + 320 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0;
  return ret;
}
function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0;
  ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0;
  return ret;
}
function wgs2gcj(lat, lon) {
  if (outOfChina(lat, lon)) return { lat: lat, lon: lon };
  let dLat = transformLat(lon - 105.0, lat - 35.0), dLon = transformLng(lon - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * PI;
  let magic = Math.sin(radLat); magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / ((A_AXIS * (1 - EE)) / (magic * sqrtMagic) * PI);
  dLon = (dLon * 180.0) / (A_AXIS / sqrtMagic * Math.cos(radLat) * PI);
  return { lat: lat + dLat, lon: lon + dLon };
}
function gcj2wgs(lat, lon) {
  if (outOfChina(lat, lon)) return { lat: lat, lon: lon };
  const g = wgs2gcj(lat, lon);
  return { lat: lat * 2 - g.lat, lon: lon * 2 - g.lon };
}
function gcj2bd(lat, lon) {
  const x = lon, y = lat, z = Math.sqrt(x * x + y * y) + 0.00002 * Math.sin(y * PI * 3000.0 / 180.0);
  const theta = Math.atan2(y, x) + 0.000003 * Math.cos(x * PI * 3000.0 / 180.0);
  return { lat: z * Math.sin(theta) + 0.006, lon: z * Math.cos(theta) + 0.0065 };
}
function bd2gcj(lat, lon) {
  const x = lon - 0.0065, y = lat - 0.006, z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * PI * 3000.0 / 180.0);
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * PI * 3000.0 / 180.0);
  return { lat: z * Math.sin(theta), lon: z * Math.cos(theta) };
}
function haversineM(a, b) {
  const R = 6371000, dLat = (b.lat - a.lat) * PI / 180, dLon = (b.lon - a.lon) * PI / 180;
  const s = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * PI / 180) * Math.cos(b.lat * PI / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
function parseLonLat(s) {
  if (!s) return null;
  const a = String(s).split(',').map(Number);
  if (a.length < 2 || !isFinite(a[0]) || !isFinite(a[1])) return null;
  return { lon: a[0], lat: a[1] };
}

// ---------------- 数据源状态 / 配额冷却 ----------------
const COOLDOWN_MS = 10 * 60 * 1000;
const providers = {
  amap: { key: AMAP_KEY, coolUntil: 0, lastStatus: 'ok', code: '' },
  baidu: { key: BAIDU_KEY, coolUntil: 0, lastStatus: 'ok', code: '' },
  tencent: { key: TENCENT_KEY, coolUntil: 0, lastStatus: 'ok', code: '' }
};
function provStatus(k) {
  const p = providers[k];
  if (!p.key) return 'off';
  if (Date.now() < p.coolUntil) return p.lastStatus === 'quota' ? 'quota' : 'cooldown';
  return 'ok';
}
function markQuota(k, code) {
  const p = providers[k];
  p.coolUntil = Date.now() + COOLDOWN_MS;
  p.lastStatus = 'quota';
  p.code = String(code || '');
}
function quotaError(k, code) {
  const e = new Error(k + ' quota ' + code);
  e.quota = true; e.provider = k; e.code = code;
  return e;
}

// ---------------- 高德 ----------------
// 高德各服务（POI / 路线 / 地理编码 / 输入提示）配额相互独立，分别冷却，互不影响
const amapCool = {
  direction: { until: 0, code: '' },
  geocode: { until: 0, code: '' },
  tips: { until: 0, code: '' }
};
function amapCat(pathname) {
  if (pathname.indexOf('/v3/place') === 0) return 'place';
  if (pathname.indexOf('/v3/direction') === 0) return 'direction';
  if (pathname.indexOf('/v3/geocode') === 0) return 'geocode';
  if (pathname.indexOf('/v3/assistant') === 0) return 'tips';
  return 'other';
}
let amapLast = 0, amapChain = Promise.resolve();
function amapThrottle() {
  const p = amapChain.then(async () => {
    const wait = 350 - (Date.now() - amapLast);
    if (wait > 0) await sleep(wait);
    amapLast = Date.now();
  });
  amapChain = p.catch(() => {});
  return p;
}
// 高德错误码区分：10044 = 当日配额用尽（冷却 10 分钟）；10003/10004/10019/10020/10021 = QPS 限流（退避重试，仍失败只短冷却 25 秒）
const AMAP_RATE_CODES = ['10003', '10004', '10019', '10020', '10021'];
async function amapGet(pathname, params) {
  if (!AMAP_KEY) throw new Error('no amap key');
  const cat = amapCat(pathname);
  const isPlaceLike = cat === 'place' || cat === 'other';
  const isCooling = () => isPlaceLike ? (Date.now() < providers.amap.coolUntil) : (Date.now() < amapCool[cat].until);
  const coolCode = () => isPlaceLike ? providers.amap.code : amapCool[cat].code;
  if (isCooling()) throw quotaError('amap', coolCode() || 'cooldown');
  const q = new URLSearchParams(Object.assign({ key: AMAP_KEY }, params || {}));
  const url = 'https://restapi.amap.com' + pathname + '?' + q.toString();
  let lastRateCode = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    await amapThrottle();
    const j = await fetchJson(url, {}, 9000);
    if (String(j.status) === '1') return j;
    const info = String(j.infocode || '');
    console.error('[amap]', cat, 'attempt', attempt, 'info', info, j.info || '');
    if (info === '10044') {
      if (isPlaceLike) markQuota('amap', info);
      else { amapCool[cat].until = Date.now() + COOLDOWN_MS; amapCool[cat].code = info; }
      throw quotaError('amap', info);
    }
    if (AMAP_RATE_CODES.includes(info)) {
      lastRateCode = info;
      if (attempt < 3) { await sleep(400 * (attempt + 1)); continue; }
      break;
    }
    throw new Error('amap ' + info + ' ' + (j.info || ''));
  }
  // 重试后仍被限流：短冷却 25 秒，尽快恢复高德路线（不长时间退回无路况的 OSRM）
  const until = Date.now() + 25 * 1000;
  if (isPlaceLike) { providers.amap.coolUntil = until; providers.amap.lastStatus = 'cooldown'; providers.amap.code = lastRateCode; }
  else { amapCool[cat].until = until; amapCool[cat].code = lastRateCode; }
  throw quotaError('amap', lastRateCode || 'rate');
}

// ---------------- 百度 ----------------
async function baiduSearch(lat, lon, radiusM, query, pageNum, pageSize) {
  if (!BAIDU_KEY) throw new Error('no baidu key');
  if (Date.now() < providers.baidu.coolUntil) throw quotaError('baidu', providers.baidu.code || 'cooldown');
  const bd = gcj2bd(lat, lon);
  const q = new URLSearchParams({
    query: query || '充电站',
    location: bd.lat.toFixed(6) + ',' + bd.lon.toFixed(6),
    radius: String(Math.round(clamp(radiusM, 100, 50000))),
    page_size: String(pageSize || 20),
    page_num: String(pageNum || 0),
    scope: '2',
    output: 'json',
    ak: BAIDU_KEY
  });
  const j = await fetchJson('https://api.map.baidu.com/place/v2/search?' + q.toString(), {}, 9000);
  const st = +j.status;
  if (st === 302 || st === 301 || st === 401 || st === 4 || st === 5) {
    markQuota('baidu', st);
    throw quotaError('baidu', st);
  }
  if (st !== 0) throw new Error('baidu ' + st + ' ' + (j.message || ''));
  const results = Array.isArray(j.results) ? j.results : [];
  const out = [];
  results.forEach(r => {
    const loc = r.location || {};
    if (!isFinite(+loc.lat) || !isFinite(+loc.lng)) return;
    const g = bd2gcj(+loc.lat, +loc.lng);
    const di = r.detail_info || {};
    const rawDist = di.distance != null ? +di.distance : haversineM({ lat: lat, lon: lon }, g);
    out.push({
      id: 'bd_' + (r.uid || (g.lat.toFixed(5) + '_' + g.lon.toFixed(5))),
      name: r.name || '',
      lat: g.lat, lon: g.lon,
      address: r.address || '',
      dist: Math.max(0, rawDist) / 1000,
      tag: di.type || di.tag || '',
      type: di.type || '',
      tel: r.telephone || '',
      rating: di.overall_rating || di.rating || '',
      bizExt: {
        cost: [],
        open_time: di.shop_hours || '',
        opentime2: '',
        rating: di.overall_rating || di.rating || '',
        operator: di.tag || di.classified_poi_tag || '',
        keytag: '',
        rectag: ''
      },
      src: 'baidu'
    });
  });
  return out;
}
async function baiduAround(lat, lon, radiusM, pages, withExtra) {
  const out = [];
  const nPages = clamp(pages || 1, 1, 2);
  for (let pg = 0; pg < nPages; pg++) {
    const arr = await baiduSearch(lat, lon, radiusM, '充电站', pg, 20);
    arr.forEach(x => out.push(x));
    if (arr.length < 20) break;
  }
  if (withExtra !== false) {
    try {
      const extra = await baiduSearch(lat, lon, radiusM, '比亚迪超充', 0, 10);
      extra.forEach(x => out.push(x));
    } catch (e) {
      if (e && e.quota) throw e;
    }
  }
  return out;
}

// ---------------- 腾讯 ----------------
async function tencentSearch(lat, lon, radiusM, keyword, pageIndex, pageSize) {
  if (!TENCENT_KEY) throw new Error('no tencent key');
  if (Date.now() < providers.tencent.coolUntil) throw quotaError('tencent', providers.tencent.code || 'cooldown');
  const q = new URLSearchParams({
    keyword: keyword || '充电站',
    boundary: 'nearby(' + (+lat).toFixed(6) + ',' + (+lon).toFixed(6) + ',' + Math.round(clamp(radiusM, 100, 50000)) + ')',
    page_size: String(pageSize || 20),
    page_index: String(pageIndex || 1),
    key: TENCENT_KEY
  });
  const j = await fetchJson('https://apis.map.qq.com/ws/place/v1/search?' + q.toString(), {}, 9000);
  const st = +j.status;
  if (st === 120 || st === 121 || st === 110 || st === 111 || st === 112) {
    markQuota('tencent', st);
    throw quotaError('tencent', st);
  }
  if (st !== 0) throw new Error('tencent ' + st + ' ' + (j.message || ''));
  const data = Array.isArray(j.data) ? j.data : [];
  const out = [];
  data.forEach(r => {
    const loc = r.location || {};
    if (!isFinite(+loc.lat) || !isFinite(+loc.lng)) return;
    const rawDist = r._distance != null ? +r._distance : haversineM({ lat: lat, lon: lon }, { lat: +loc.lat, lon: +loc.lng });
    out.push({
      id: 'tx_' + (r.id || ((+loc.lat).toFixed(5) + '_' + (+loc.lng).toFixed(5))),
      name: r.title || '',
      lat: +loc.lat, lon: +loc.lng,
      address: r.address || '',
      dist: Math.max(0, rawDist) / 1000,
      tag: r.category || '',
      type: r.category || '',
      tel: r.tel || '',
      rating: '',
      bizExt: {
        cost: [],
        open_time: '',
        opentime2: '',
        rating: '',
        operator: r.category || '',
        keytag: '',
        rectag: ''
      },
      src: 'tencent'
    });
  });
  return out;
}
async function tencentAround(lat, lon, radiusM, pages, withExtra) {
  const out = [];
  const nPages = clamp(pages || 1, 1, 2);
  for (let pg = 1; pg <= nPages; pg++) {
    const arr = await tencentSearch(lat, lon, radiusM, '充电站', pg, 20);
    arr.forEach(x => out.push(x));
    if (arr.length < 20) break;
  }
  if (withExtra !== false) {
    try {
      const extra = await tencentSearch(lat, lon, radiusM, '比亚迪超充', 1, 10);
      extra.forEach(x => out.push(x));
    } catch (e) {
      if (e && e.quota) throw e;
    }
  }
  return out;
}

// ---------------- 高德 POI ----------------
function normAmapPoi(p) {
  if (!p) return null;
  const loc = String(p.location || '').split(',');
  if (loc.length < 2) return null;
  const lon = +loc[0], lat = +loc[1];
  if (!isFinite(lon) || !isFinite(lat)) return null;
  const be = p.biz_ext || {};
  const costRaw = be.cost;
  const cost = Array.isArray(costRaw) ? costRaw : (costRaw ? [String(costRaw)] : []);
  const typeStr = typeof p.type === 'string' ? p.type : '';
  return {
    id: 'amap_' + (p.id || (lat.toFixed(5) + '_' + lon.toFixed(5))),
    name: p.name || '',
    lat: lat, lon: lon,
    address: typeof p.address === 'string' ? p.address : '',
    dist: Math.max(0, +p.distance || 0) / 1000,
    tag: typeStr,
    type: typeStr,
    tel: typeof p.tel === 'string' ? p.tel : '',
    rating: typeof be.rating === 'string' ? be.rating : (be.rating != null ? String(be.rating) : ''),
    bizExt: {
      cost: cost,
      open_time: typeof be.open_time === 'string' ? be.open_time : '',
      opentime2: typeof be.opentime2 === 'string' ? be.opentime2 : '',
      rating: typeof be.rating === 'string' ? be.rating : (be.rating != null ? String(be.rating) : ''),
      operator: typeStr,
      keytag: typeof be.keytag === 'string' ? be.keytag : '',
      rectag: typeof be.rectag === 'string' ? be.rectag : ''
    },
    src: 'amap'
  };
}
async function amapAround(lat, lon, radiusM, pages) {
  const out = [];
  const nPages = clamp(pages || 1, 1, 2);
  for (let pg = 1; pg <= nPages; pg++) {
    const j = await amapGet('/v3/place/around', {
      location: (+lon).toFixed(6) + ',' + (+lat).toFixed(6),
      types: '011100',
      radius: String(Math.round(clamp(radiusM, 100, 50000))),
      offset: '25',
      page: String(pg),
      extensions: 'all',
      sortrule: 'distance'
    });
    const pois = Array.isArray(j.pois) ? j.pois : [];
    pois.forEach(p => { const it = normAmapPoi(p); if (it) out.push(it); });
    if (pois.length < 25) break;
  }
  return out;
}

// ---------------- OpenStreetMap Overpass 兜底 ----------------
const OSM_HOSTS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];
const OSM_BAD_RE = /换电|两轮|电瓶车|电动车维修|电动自行车|街电|充电宝|共享充电|手机|三轮|电单车|摩托/i;
const osmHostFail = new Map();
async function osmAround(lat, lon, radiusM) {
  const ok = 'osm:' + (+lat).toFixed(3) + ',' + (+lon).toFixed(3) + ':' + Math.round(radiusM / 1000);
  const c = cacheGet(ok);
  if (c) return c;
  const now = Date.now();
  let hosts = OSM_HOSTS.filter(h => !(osmHostFail.get(h) && now - osmHostFail.get(h) < 20 * 1000));
  if (!hosts.length) {
    // 所有镜像都在冷却：等最早恢复的镜像（最多 4 秒）再试一次
    let earliest = Infinity;
    OSM_HOSTS.forEach(h => { const t = osmHostFail.get(h) || 0; if (t < earliest) earliest = t; });
    const wait = Math.max(0, Math.min(4000, earliest + 20 * 1000 - now + 200));
    if (wait > 0) await sleep(wait);
    hosts = OSM_HOSTS.slice();
  }
  const w = gcj2wgs(lat, lon);
  const R = Math.round(clamp(radiusM, 100, 50000));
  const q = '[out:json][timeout:20];(node(around:' + R + ',' + w.lat.toFixed(6) + ',' + w.lon.toFixed(6) + ')["amenity"="charging_station"];way(around:' + R + ',' + w.lat.toFixed(6) + ',' + w.lon.toFixed(6) + ')["amenity"="charging_station"];);out center 40;';
  let j = null;
  for (const host of hosts) {
    try {
      j = await fetchJson(host, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q)
      }, 7000);
      if (j && Array.isArray(j.elements)) { osmHostFail.delete(host); break; }
      j = null;
      osmHostFail.set(host, Date.now());
    } catch (e) { j = null; osmHostFail.set(host, Date.now()); }
  }
  if (!j) return [];
  const out = [];
  (j.elements || []).forEach(el => {
    const tags = el.tags || {};
    const la = el.lat != null ? el.lat : (el.center && el.center.lat);
    const lo = el.lon != null ? el.lon : (el.center && el.center.lon);
    if (la == null || lo == null) return;
    const nm = String(tags.name || tags.operator || '');
    if (nm && OSM_BAD_RE.test(nm)) return;
    const g = wgs2gcj(+la, +lo);
    const name = nm || '充电站';
    const address = tags['addr:street'] ? (tags['addr:street'] + (tags['addr:housenumber'] || '')) : (tags['addr:full'] || '');
    const operator = tags.operator || tags.network || tags.brand || '';
    out.push({
      id: 'osm_' + (el.type || 'n') + '_' + el.id,
      name: name,
      lat: g.lat, lon: g.lon,
      address: address,
      dist: haversineM({ lat: lat, lon: lon }, g) / 1000,
      tag: operator || '',
      type: '',
      tel: tags.phone || tags['contact:phone'] || '',
      rating: '',
      tags: { operator: operator, brand: tags.brand || '', network: tags.network || '', name: name },
      bizExt: {
        cost: [],
        open_time: tags.opening_hours || '',
        opentime2: '',
        rating: '',
        operator: operator,
        keytag: '',
        rectag: ''
      },
      src: 'osm'
    });
  });
  cacheSet(ok, out, 6 * 60 * 60 * 1000);
  return out;
}

// ---------------- 路线（高德优先，OSRM 兜底） ----------------
function amapStepToOsrm(step) {
  const poly = String(step.polyline || '').split(';').filter(Boolean).map(s => s.split(',').map(Number)).filter(a => a.length === 2 && isFinite(a[0]) && isFinite(a[1]));
  let name = '';
  if (typeof step.road === 'string') name = step.road;
  else if (Array.isArray(step.road) && step.road.length) name = String(step.road[0] || '');
  const ref = step.toll_road != null ? step.toll_road : [];
  const hint = typeof step.instruction === 'string' ? step.instruction : '';
  const tmcs = Array.isArray(step.tmcs) ? step.tmcs.map(t => ({ distance: +t.distance || 0, status: t.status || '未知' })) : null;
  return {
    distance: +step.distance || 0,
    duration: +step.duration || 0,
    name: name,
    ref: ref,
    hint: hint,
    geometry: { type: 'LineString', coordinates: poly },
    tmcs: tmcs
  };
}
function amapPathToRoute(path) {
  const steps = (path.steps || []).map(amapStepToOsrm);
  const coordinates = [];
  steps.forEach(st => {
    (st.geometry.coordinates || []).forEach(c => {
      const last = coordinates[coordinates.length - 1];
      if (!last || Math.abs(last[0] - c[0]) > 1e-7 || Math.abs(last[1] - c[1]) > 1e-7) coordinates.push(c);
    });
  });
  const dist = +path.distance || steps.reduce((s, x) => s + x.distance, 0);
  const dur = +path.duration || steps.reduce((s, x) => s + x.duration, 0);
  return {
    geometry: { type: 'LineString', coordinates: coordinates },
    distance: dist,
    duration: dur,
    trafficLights: +path.traffic_lights || 0,
    legs: [{ steps: steps }]
  };
}
async function amapDriving(points) {
  if (!AMAP_KEY) throw new Error('no amap key');
  const origin = (+points[0].lon).toFixed(6) + ',' + (+points[0].lat).toFixed(6);
  const destPt = points[points.length - 1];
  const destination = (+destPt.lon).toFixed(6) + ',' + (+destPt.lat).toFixed(6);
  const wps = points.slice(1, -1).map(p => (+p.lon).toFixed(6) + ',' + (+p.lat).toFixed(6)).join(';');
  const params = { origin: origin, destination: destination, extensions: 'all', strategy: '0' };
  if (wps) params.waypoints = wps;
  const j = await amapGet('/v3/direction/driving', params);
  const path0 = j.route && Array.isArray(j.route.paths) ? j.route.paths[0] : null;
  if (!path0 || !Array.isArray(path0.steps) || !path0.steps.length) throw new Error('amap empty path');
  const r = amapPathToRoute(path0);
  r.source = '高德路线';
  return r;
}
async function osrmRoute(points) {
  const coordStr = points.map(p => (+p.lon).toFixed(6) + ',' + (+p.lat).toFixed(6)).join(';');
  const url = 'https://router.project-osrm.org/route/v1/driving/' + coordStr + '?overview=full&geometries=geojson&steps=true&annotations=duration,distance';
  const j = await fetchJson(url, {}, 12000);
  const r = j && j.routes && j.routes[0];
  if (!r || !r.geometry || !Array.isArray(r.geometry.coordinates) || r.geometry.coordinates.length < 2) throw new Error('osrm empty');
  const steps = [];
  (r.legs || []).forEach(lg => (lg.steps || []).forEach(st => steps.push(st)));
  return {
    geometry: r.geometry,
    distance: +r.distance || 0,
    duration: +r.duration || 0,
    trafficLights: 0,
    legs: [{ steps: steps }],
    source: 'OSRM'
  };
}
async function route(points) {
  let firstErr = null;
  if (AMAP_KEY && Date.now() >= amapCool.direction.until) {
    try {
      const r = await amapDriving(points);
      if (r) return r;
    } catch (e) { firstErr = e; console.error('[route] amap failed:', e && e.message); }
  } else {
    console.error('[route] amap direction cooling until', new Date(amapCool.direction.until).toISOString(), amapCool.direction.code);
  }
  try {
    return await osrmRoute(points);
  } catch (e) {
    if (firstErr) throw firstErr;
    throw e;
  }
}

// ---------------- 绕行 / 是否需下高速 ----------------
function analyzeViaRoute(steps, viaPt, onHighway) {
  const pts = [];
  let km = 0;
  (steps || []).forEach((st, si) => {
    const cs = (st.geometry && st.geometry.coordinates) || [];
    cs.forEach(c => {
      const cur = { lat: c[1], lon: c[0] };
      if (pts.length) km += haversineM(pts[pts.length - 1], cur) / 1000;
      pts.push({ lat: cur.lat, lon: cur.lon, km: km, step: si });
    });
  });
  if (!pts.length) return { requiresExit: !!onHighway, viaServiceArea: false, viaRoad: '' };
  let best = 0, bd = Infinity;
  pts.forEach((p, i) => { const d = haversineM(p, viaPt); if (d < bd) { bd = d; best = i; } });
  const viaKm = pts[best].km;
  const win = 0.6;
  const nearIdx = new Set();
  pts.forEach(p => { if (Math.abs(p.km - viaKm) <= win) nearIdx.add(p.step); });
  nearIdx.add(pts[best].step);
  const near = Array.from(nearIdx).map(i => steps[i]).filter(Boolean);
  const allText = near.map(s => [Array.isArray(s.ref) ? s.ref.join(' ') : (s.ref || ''), s.name || ''].join(' ')).join(' ');
  const viaServiceArea = /服务区|停车区/.test(allText);
  const nearStep = steps[pts[best].step] || {};
  const viaRoad = String(nearStep.name || (Array.isArray(nearStep.ref) ? nearStep.ref.join('/') : (nearStep.ref || '')) || '').trim();
  if (!onHighway) return { requiresExit: false, viaServiceArea: viaServiceArea, viaRoad: viaRoad };

  const hwRe = /高速|快速|高架|环路|绕城/;
  let requiresExit = false;
  for (const st of near) {
    const ref = Array.isArray(st.ref) ? st.ref.join(' ') : (st.ref || '');
    const name = String(st.name || '');
    const nm = (ref + ' ' + name).trim();
    if (/服务区|停车区/.test(nm)) continue; // 服务区内可直达，不算下高速
    if (/匝道|收费站|互通|立交|出口|入口/.test(nm)) { requiresExit = true; break; }
    if (hwRe.test(nm)) continue; // 仍在高速主线
    // 普通道路（含无名连接路段）判为需下高速
    requiresExit = true;
    break;
  }
  return { requiresExit: requiresExit, viaServiceArea: viaServiceArea, viaRoad: viaRoad };
}

async function detourCalc(q) {
  const from = parseLonLat(q.from), to = parseLonLat(q.to), viaPt = parseLonLat(q.via);
  if (!from || !to || !viaPt) throw new Error('bad coords');
  const onHighway = q.onHighway === '1' || q.onHighway === 'true';
  const dSecIn = Math.max(0, +q.directSec || 0), dMIn = Math.max(0, +q.directM || 0);
  const key = 'detour:' + [from.lon, from.lat, viaPt.lon, viaPt.lat, to.lon, to.lat].map(x => x.toFixed(5)).join(';') + ':' + Math.round(dSecIn) + ':' + Math.round(dMIn) + ':' + (onHighway ? 1 : 0);
  const cached = cacheGet(key);
  if (cached) return cached;
  const viaR = await route([from, viaPt, to]);
  let directSec = dSecIn, directM = dMIn;
  if (!(directSec > 0) || !(directM > 0)) {
    try {
      const dR = await route([from, to]);
      if (!(directSec > 0)) directSec = +dR.duration || 0;
      if (!(directM > 0)) directM = +dR.distance || 0;
    } catch (e) { /* 使用传入值 */ }
  }
  const viaSec = +viaR.duration || 0, viaM = +viaR.distance || 0;
  const steps = [];
  (viaR.legs || []).forEach(lg => (lg.steps || []).forEach(st => steps.push(st)));
  const analysis = analyzeViaRoute(steps, viaPt, onHighway);
  const res = {
    ok: true,
    viaSec: viaSec,
    viaM: viaM,
    directSec: directSec,
    directM: directM,
    extraSec: Math.max(0, viaSec - directSec),
    extraM: Math.max(0, viaM - directM),
    source: viaR.source === '高德路线' ? 'amap-via' : 'osrm-via',
    requiresExit: analysis.requiresExit,
    viaServiceArea: analysis.viaServiceArea,
    viaRoad: analysis.viaRoad
  };
  if (viaSec > 0 && viaM > 0) cacheSet(key, res, res.source === 'amap-via' ? 60 * 60 * 1000 : 2 * 60 * 1000);
  return res;
}

// ---------------- 充电站沿途聚合 ----------------
function itemDedupeKey(it) {
  return String(it.id || '') + '|' + (+it.lat).toFixed(4) + ',' + (+it.lon).toFixed(4);
}
// 单点结果缓存（60 分钟），避免刷新 / 补搜重复消耗配额
function providerAround(name, lat, lon, radiusM, pages, extra) {
  const pk = 'pt:' + name + ':' + (+lat).toFixed(3) + ',' + (+lon).toFixed(3) + ':' + Math.round(radiusM / 1000) + ':' + (pages || 1) + ':' + (extra === false ? 0 : 1);
  const c = cacheGet(pk);
  if (c) return Promise.resolve(c);
  const p = (name === 'amap')
    ? amapAround(lat, lon, radiusM, pages)
    : (name === 'baidu' ? baiduAround(lat, lon, radiusM, pages, extra) : tencentAround(lat, lon, radiusM, pages, extra));
  return Promise.resolve(p).then(arr => {
    if (arr && arr.length) cacheSet(pk, arr, 60 * 60 * 1000);
    return arr || [];
  });
}
// 采样点按黄金比例交错排序：配额中途用尽时，已查询的点仍均匀分布在全路线，而不是只覆盖前半程
function spreadOrder(n) {
  const arr = [];
  for (let i = 0; i < n; i++) arr.push(i);
  arr.sort((a, b) => ((a * 0.61803398875) % 1) - ((b * 0.61803398875) % 1));
  return arr;
}
async function runProvider(name, points, radiusM, pages, extraFlags) {
  const items = [];
  const counts = new Array(points.length).fill(0);
  let status = 'ok';
  let attempted = false;
  const conc = name === 'amap' ? 1 : 3;
  const order = spreadOrder(points.length);
  let oi = 0;
  async function worker() {
    while (oi < order.length && status === 'ok') {
      const i = order[oi++];
      const p = points[i];
      const extra = extraFlags ? extraFlags[i] !== false : true;
      try {
        const arr = await providerAround(name, p.lat, p.lon, radiusM, pages, extra);
        attempted = true;
        counts[i] = arr.length;
        arr.forEach(x => items.push(x));
      } catch (e) {
        if (e && e.quota) { status = 'quota'; break; }
        // 单点失败忽略，继续其它点
      }
    }
  }
  await Promise.all(Array.from({ length: conc }, () => worker()));
  if (status === 'ok' && !attempted && name === 'amap' && Date.now() < providers.amap.coolUntil) status = 'quota';
  return { items: items, counts: counts, status: status };
}
function osmOrderPick(idxs, maxN) {
  if (idxs.length <= maxN) return idxs.slice();
  const out = [];
  for (let k = 0; k < maxN; k++) out.push(idxs[Math.round(k * (idxs.length - 1) / (maxN - 1))]);
  return Array.from(new Set(out));
}

async function chargersAlong(rawPoints, radiusM, pages) {
  const points = [];
  const seenPt = new Set();
  (rawPoints || []).forEach(s => {
    const p = parseLonLat(s);
    if (!p) return;
    const k = p.lon.toFixed(5) + ',' + p.lat.toFixed(5);
    if (seenPt.has(k)) return;
    seenPt.add(k);
    points.push(p);
  });
  const radius = Math.round(clamp(+radiusM || 25000, 1000, 50000));
  const nPages = clamp(+pages || 1, 1, 2);
  if (!points.length) return { items: [], count: 0, provider: 'none', sources: { osm: 'ok', amap: provStatus('amap'), baidu: provStatus('baidu'), tencent: provStatus('tencent') } };

  const cacheKey = 'along:' + hashKey(points.map(p => p.lon.toFixed(4) + ',' + p.lat.toFixed(4)).join(';') + ':' + radius + ':' + nPages);
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const sources = { osm: 'ok', amap: provStatus('amap'), baidu: provStatus('baidu'), tencent: provStatus('tencent') };
  const map = new Map();
  function addItems(items) {
    let added = 0;
    items.forEach(it => {
      if (!it || !isFinite(+it.lat) || !isFinite(+it.lon)) return;
      const k = itemDedupeKey(it);
      if (map.has(k)) return;
      let dup = false;
      for (const old of map.values()) {
        if (old.name === it.name && Math.abs(old.lat - it.lat) < 0.002 && Math.abs(old.lon - it.lon) < 0.002 && haversineM(old, it) < 150) { dup = true; break; }
      }
      if (dup) return;
      map.set(k, it);
      added++;
    });
    return added;
  }
  const covered = new Array(points.length).fill(false);
  const providerParts = [];

  // 第一轮：按高德 → 百度 → 腾讯顺序，后一个源只补前一个源没有结果的采样点
  for (const name of ['amap', 'baidu', 'tencent']) {
    const st = provStatus(name);
    if (st !== 'ok') { sources[name] = st; continue; }
    const idxs = [];
    points.forEach((p, i) => { if (!covered[i]) idxs.push(i); });
    if (!idxs.length) { sources[name] = provStatus(name); continue; }
    const subPts = idxs.map(i => points[i]);
    // 比亚迪超充补充检索只在隔一个采样点执行，减少约一半请求量（半径覆盖相邻点）
    const extraFlags = idxs.map(i => (i % 2 === 0));
    const r = await runProvider(name, subPts, radius, nPages, extraFlags);
    if (r.status === 'quota') sources[name] = 'quota';
    else if (r.status === 'cooldown') sources[name] = 'cooldown';
    else sources[name] = provStatus(name);
    if (r.items.length) {
      addItems(r.items);
      idxs.forEach((pi, j) => { if (r.counts[j] > 0) covered[pi] = true; });
      if (!providerParts.includes(name)) providerParts.push(name);
    }
  }

  // 第二轮（v5.108）：对仍没有结果的采样点，用更大的半径（1.8 倍，最大 50 km）再搜一次，填补后半程空段
  const stillEmpty = [];
  points.forEach((p, i) => { if (!covered[i]) stillEmpty.push(i); });
  if (stillEmpty.length) {
    const bigR = Math.min(50000, Math.round(radius * 1.8));
    for (const name of ['amap', 'baidu', 'tencent']) {
      if (provStatus(name) !== 'ok') continue;
      const idxs = stillEmpty.filter(i => !covered[i]);
      if (!idxs.length) break;
      const r = await runProvider(name, idxs.map(i => points[i]), bigR, 1);
      if (r.status === 'quota') sources[name] = 'quota';
      if (r.items.length) {
        addItems(r.items);
        idxs.forEach((pi, j) => { if (r.counts[j] > 0) covered[pi] = true; });
        if (!providerParts.includes(name)) providerParts.push(name);
      }
    }
  }

  // OSM 兜底：对仍无结果的采样点均匀挑最多 10 个，串行查询（避免被公共镜像限流 429），半径放大 1.5 倍
  const emptyIdxAll = [];
  points.forEach((p, i) => { if (!covered[i]) emptyIdxAll.push(i); });
  const emptyIdx = osmOrderPick(emptyIdxAll, 8);
  if (emptyIdx.length) {
    const osmR = Math.min(50000, Math.round(radius * 1.5));
    let osmAdded = 0, osmAny = false;
    for (const i of emptyIdx) {
      const arr = await osmAround(points[i].lat, points[i].lon, osmR);
      if (arr.length) { osmAny = true; covered[i] = true; }
      osmAdded += addItems(arr);
      await sleep(150);
    }
    if (osmAdded > 0) providerParts.push('osm');
    if (!osmAny) sources.osm = 'off';
  }

  const items = Array.from(map.values());
  const provider = providerParts.join('+') || 'none';
  const res = { items: items, count: items.length, provider: provider, sources: sources };
  const fullCoverage = covered.every(Boolean);
  const anySourceOk = sources.amap === 'ok' || sources.baidu === 'ok' || sources.tencent === 'ok';
  if (items.length) cacheSet(cacheKey, res, fullCoverage ? 60 * 60 * 1000 : (anySourceOk ? 15 * 60 * 1000 : 3 * 60 * 1000));
  return res;
}

async function chargersNear(lat, lon, radiusM) {
  const key = 'near:' + (+lat).toFixed(4) + ',' + (+lon).toFixed(4) + ':' + Math.round(+radiusM || 3000);
  const cached = cacheGet(key);
  if (cached) return cached;
  let items = [];
  for (const name of ['amap', 'baidu', 'tencent']) {
    if (provStatus(name) !== 'ok') continue;
    try {
      const arr = await providerAround(name, lat, lon, Math.round(+radiusM || 3000), 1);
      if (arr.length) { items = arr; break; }
    } catch (e) { /* 下一个源 */ }
  }
  if (!items.length) {
    try { items = await osmAround(lat, lon, Math.round(+radiusM || 3000)); } catch (e) { items = []; }
  }
  const res = { items: items, count: items.length };
  if (items.length) cacheSet(key, res, 60 * 60 * 1000);
  return res;
}

// ---------------- 地理编码 / 输入提示 ----------------
async function geocodeQ(q) {
  const ck = 'geocode:' + q.toLowerCase();
  const cached = cacheGet(ck);
  if (cached) return cached;
  try {
    const j = await amapGet('/v3/geocode/geo', { address: q });
    const g = j.geocodes && j.geocodes[0];
    if (g && typeof g.location === 'string' && g.location.includes(',')) {
      const a = g.location.split(',').map(Number);
      if (isFinite(a[0]) && isFinite(a[1])) {
        const out = { ok: true, name: q, address: g.formatted_address || q, lat: a[1], lon: a[0], src: 'amap', level: g.level || '' };
        cacheSet(ck, out, 30 * 60 * 1000);
        return out;
      }
    }
  } catch (e) { /* 回退 Photon / Nominatim */ }
  try {
    const pj = await fetchJson('https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(q), {}, 4500);
    const f = pj && pj.features && pj.features[0];
    if (f && f.geometry && f.geometry.coordinates) {
      const c = f.geometry.coordinates, pr = f.properties || {};
      const out = { ok: true, name: q, address: [pr.name, pr.city, pr.state].filter(Boolean).join(' '), lat: +c[1], lon: +c[0], src: 'photon' };
      cacheSet(ck, out, 30 * 60 * 1000);
      return out;
    }
  } catch (e) { /* 回退 Nominatim */ }
  try {
    const j = await fetchJson('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=cn&q=' + encodeURIComponent(q), { headers: { 'User-Agent': USER_AGENT } }, 4000);
    if (j && j[0]) {
      const out = { ok: true, name: q, address: j[0].display_name || q, lat: +j[0].lat, lon: +j[0].lon, src: 'osm' };
      cacheSet(ck, out, 30 * 60 * 1000);
      return out;
    }
  } catch (e) { /* 无结果 */ }
  return null;
}

async function suggestQ(q) {
  const ck = 'suggest:' + q.toLowerCase();
  const cached = cacheGet(ck);
  if (cached) return cached;
  const items = [];
  const seen = new Set();
  function add(name, sub, lat, lon) {
    if (!name || !isFinite(+lat) || !isFinite(+lon)) return;
    const k = name + '|' + (+lat).toFixed(4) + ',' + (+lon).toFixed(4);
    if (seen.has(k)) return;
    seen.add(k);
    items.push({ name: String(name), sub: String(sub || '在线地址'), lat: +lat, lon: +lon });
  }
  // 1. 高德输入提示（POI 级联想）
  try {
    const j = await amapGet('/v3/assistant/inputtips', { keywords: q, datatype: 'all', offset: '10' });
    (j.tips || []).forEach(t => {
      if (typeof t.location === 'string' && t.location.includes(',')) {
        const a = t.location.split(',').map(Number);
        const sub = [typeof t.district === 'string' ? t.district : '', typeof t.address === 'string' ? t.address : ''].filter(Boolean).join(' ');
        add(t.name, sub || (typeof t.district === 'string' ? t.district : '在线地址'), a[1], a[0]);
      }
    });
  } catch (e) { /* 输入提示配额用尽时回退地理编码 */ }
  // 2. 高德地理编码（输入提示配额用尽时也能返回区县 / 城市级结果）
  if (items.length < 3) {
    try {
      const j = await amapGet('/v3/geocode/geo', { address: q });
      (j.geocodes || []).slice(0, 3).forEach(g => {
        if (typeof g.location === 'string' && g.location.includes(',')) {
          const a = g.location.split(',').map(Number);
          add(g.formatted_address || q, [g.province, g.city, g.district].filter(x => typeof x === 'string' && x).join(' '), a[1], a[0]);
        }
      });
    } catch (e) { /* 继续 Photon */ }
  }
  // 3. Photon 兜底
  if (items.length < 5) {
    try {
      const pj = await fetchJson('https://photon.komoot.io/api/?limit=6&q=' + encodeURIComponent(q), {}, 3500);
      ((pj && pj.features) || []).forEach(f => {
        const pr = f.properties || {}, c = f.geometry && f.geometry.coordinates; if (!c) return;
        const nm = pr.name || pr.city || pr.street;
        const sub = [pr.city || pr.district, pr.state, pr.country].filter(Boolean).join(' · ');
        add(nm, sub || '在线地址', c[1], c[0]);
      });
    } catch (e) { /* ignore */ }
  }
  const out = { ok: true, items: items.slice(0, 10) };
  if (out.items.length) cacheSet(ck, out, 30 * 60 * 1000);
  return out;
}

// ---------------- 静态文件 ----------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2'
};
function safeJoin(base, rel) {
  const p = path.normalize(path.join(base, rel));
  if (!p.startsWith(base)) return null;
  return p;
}
function serveFile(res, filePath, cacheControl) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { sendText(res, 404, 'Not Found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': cacheControl || 'no-cache'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}
function handleStatic(req, res, pathname) {
  let p = decodeURIComponent(pathname);
  if (p === '/') p = '/index.html';
  if (p.startsWith('/assets/')) {
    const f = safeJoin(ASSETS_DIR, p.slice('/assets/'.length));
    if (f) { serveFile(res, f, 'public, max-age=86400'); return; }
    sendText(res, 404, 'Not Found'); return;
  }
  if (/^\/v\d+(\.\d+)*\/?$/.test(p)) {
    const ver = p.replace(/\//g, '');
    const f = safeJoin(PUBLIC_DIR, ver + '/index.html');
    if (f && fs.existsSync(f)) { serveFile(res, f, 'no-cache'); return; }
    sendText(res, 404, 'Not Found'); return;
  }
  const f = safeJoin(PUBLIC_DIR, p.slice(1));
  if (f && fs.existsSync(f) && fs.statSync(f).isFile()) { serveFile(res, f, p === '/index.html' || p === '/versions.html' ? 'no-cache' : 'public, max-age=300'); return; }
  sendText(res, 404, 'Not Found');
}

// ---------------- HTTP ----------------
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
    res.end(); return;
  }
  try {
    if (p === '/api/health') {
      sendJson(res, 200, { ok: true, v: VERSION, amap: !!AMAP_KEY, baidu: !!BAIDU_KEY, tencent: !!TENCENT_KEY, t: Date.now() });
      return;
    }
    if (p === '/api/params') {
      try {
        const cached = cacheGet('params');
        if (cached) { sendJson(res, 200, cached); return; }
        const j = await fetchJson(PARAMS_KV, {}, 6000);
        cacheSet('params', j, 30 * 1000);
        sendJson(res, 200, j);
      } catch (e) { sendJson(res, 502, { ok: false, error: String(e.message || e) }); }
      return;
    }
    if (p === '/api/guestbook') {
      try {
        if (req.method === 'POST') {
          const body = await readBody(req);
          const r = await fetch(GUESTBOOK_KV, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT }, body: body });
          sendText(res, r.ok ? 200 : 502, r.ok ? 'ok' : 'upstream error');
        } else {
          const r = await fetch(GUESTBOOK_KV, { headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' } });
          const txt = await r.text();
          sendText(res, r.ok ? 200 : 502, txt, 'application/json; charset=utf-8');
        }
      } catch (e) { sendJson(res, 502, { ok: false, error: String(e.message || e) }); }
      return;
    }
    if (p === '/api/geocode') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) { sendJson(res, 400, { ok: false, error: 'q required' }); return; }
      try {
        const r = await geocodeQ(q);
        if (r) sendJson(res, 200, r);
        else sendJson(res, 404, { ok: false, error: 'not found' });
      } catch (e) { sendJson(res, 502, { ok: false, error: String(e.message || e) }); }
      return;
    }
    if (p === '/api/suggest') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) { sendJson(res, 200, { ok: true, items: [] }); return; }
      try {
        const r = await suggestQ(q);
        sendJson(res, 200, r);
      } catch (e) { sendJson(res, 502, { ok: false, error: String(e.message || e) }); }
      return;
    }
    if (p === '/api/ip-locate') {
      const ip = String(req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '').split(',')[0].trim();
      const ck = 'iploc:' + (ip || 'self');
      const cached = cacheGet(ck);
      if (cached) { sendJson(res, 200, cached); return; }
      try {
        if (AMAP_KEY) {
          const q = new URLSearchParams({ key: AMAP_KEY });
          if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) q.set('ip', ip);
          const j = await fetchJson('https://restapi.amap.com/v3/ip?' + q.toString(), {}, 5000);
          if (String(j.status) === '1' && typeof j.rectangle === 'string' && j.rectangle.includes(';')) {
            const seg = j.rectangle.split(';');
            const a = seg[0].split(',').map(Number), b = seg[1].split(',').map(Number);
            if (a.length === 2 && b.length === 2 && isFinite(a[0]) && isFinite(b[0])) {
              const out = { lat: (a[1] + b[1]) / 2, lon: (a[0] + b[0]) / 2, province: typeof j.province === 'string' ? j.province : '', city: typeof j.city === 'string' ? j.city : '', src: 'amap-ip' };
              cacheSet(ck, out, 10 * 60 * 1000);
              sendJson(res, 200, out);
              return;
            }
          }
        }
      } catch (e) { /* fallback */ }
      try {
        const j = await fetchJson('http://ip-api.com/json/?lang=zh-CN', {}, 4000);
        if (j && isFinite(+j.lat) && isFinite(+j.lon)) {
          const out = { lat: +j.lat, lon: +j.lon, province: j.regionName || '', city: j.city || '', src: 'ip-api' };
          cacheSet(ck, out, 10 * 60 * 1000);
          sendJson(res, 200, out);
          return;
        }
      } catch (e) { /* ignore */ }
      sendJson(res, 502, { ok: false });
      return;
    }
    if (p === '/api/route') {
      const coordStr = u.searchParams.get('coords') || '';
      const points = coordStr.split(';').map(parseLonLat).filter(Boolean).slice(0, 20);
      if (points.length < 2) { sendJson(res, 400, { code: 1, error: 'coords required' }); return; }
      const ck = 'route:' + hashKey(points.map(x => x.lon.toFixed(5) + ',' + x.lat.toFixed(5)).join(';'));
      const cached = cacheGet(ck);
      if (cached) { sendJson(res, 200, cached); return; }
      try {
        const r = await route(points);
        const out = {
          code: 0,
          source: r.source || 'OSRM',
          trafficTime: new Date().toISOString(),
          routes: [{ geometry: r.geometry, distance: r.distance, duration: r.duration, trafficLights: r.trafficLights || 0, legs: r.legs }]
        };
        cacheSet(ck, out, r.source === '高德路线' ? 5 * 60 * 1000 : 30 * 1000);
        sendJson(res, 200, out);
      } catch (e) { sendJson(res, 502, { code: 1, error: String(e.message || e) }); }
      return;
    }
    if (p === '/api/chargers') {
      const lat = +u.searchParams.get('lat'), lon = +u.searchParams.get('lon'), radius = +u.searchParams.get('radius') || 3000;
      if (!isFinite(lat) || !isFinite(lon)) { sendJson(res, 400, { items: [], error: 'lat/lon required' }); return; }
      try {
        const j = await chargersNear(lat, lon, radius);
        sendJson(res, 200, j);
      } catch (e) { sendJson(res, 502, { items: [], error: String(e.message || e) }); }
      return;
    }
    if (p === '/api/chargers/along') {
      const raw = (u.searchParams.get('points') || '').split(';').filter(Boolean);
      const radius = +u.searchParams.get('radius') || 25000;
      const pages = +u.searchParams.get('pages') || 1;
      try {
        const j = await chargersAlong(raw, radius, pages);
        sendJson(res, 200, j);
      } catch (e) { sendJson(res, 502, { items: [], count: 0, provider: 'none', sources: {}, error: String(e.message || e) }); }
      return;
    }
    if (p === '/api/detour') {
      try {
        const j = await detourCalc(Object.fromEntries(u.searchParams.entries()));
        sendJson(res, 200, j);
      } catch (e) { sendJson(res, 502, { ok: false, error: String(e.message || e) }); }
      return;
    }
    if (p.startsWith('/api/')) { sendJson(res, 404, { ok: false, error: 'not found' }); return; }
    if (req.method === 'GET' || req.method === 'HEAD') { handleStatic(req, res, p); return; }
    sendText(res, 405, 'Method Not Allowed');
  } catch (e) {
    sendJson(res, 500, { ok: false, error: String(e && e.message || e) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('[EVLAB] server ' + VERSION + ' listening on :' + PORT + ' (amap=' + !!AMAP_KEY + ' baidu=' + !!BAIDU_KEY + ' tencent=' + !!TENCENT_KEY + ')');
});
