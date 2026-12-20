/* EVLAB ui.js — v4.8 高速巡航/限速模拟/空调提示/子行程头外置 */
(function () {
  'use strict';
  const VL = window.VL;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const clamp = VL.clamp, lerp = VL.lerp;
  const STORE_STATE = 'evlab_v7_state', STORE_GARAGE = 'evlab_v4_garage';

  let state = null, specs = null, current = null;
  let garage = [];
  let rows = {};
  let libGroup = 'hot', libSeg = {};
  let scenarioEls = [];
  let playT = 0, lastTs = 0, liveSpeed = 0, livePower = 0, liveIdx = 0;
  let traceData = null, sweepPts = [];
  let stdSubFam = '', dockMode = 'lab';
  let traceCssW = 320, traceCssH = 128, sweepCssW = 520, sweepCssH = 236, chartDpr = 1;
  let stageReady = false, lastBox = null, saveTimer = 0;
  let lastLiveKey = '', lastDockTs = 0, lastStageSpeed = -1;

  // ---------------- helpers ----------------
  function roundTo(v, step) {
    const s = step || 1, d = Math.max(0, Math.ceil(-Math.log10(s)) + 2);
    return parseFloat((Math.round(v / s) * s).toFixed(Math.min(8, d)));
  }
  function num(v, def, min, max) {
    v = typeof v === 'number' && isFinite(v) ? v : def;
    return clamp(v, min, max);
  }
  function stripTags(s) { return String(s).replace(/<[^>]+>/g, ''); }
  function fmtInt(v) { return Math.round(v).toLocaleString('en-US'); }
  function fmtSigned(v, d) { const p = Math.pow(10, d), t = Math.round(v * p) / p || 0; return (t >= 0 ? '+' : '') + t.toFixed(d); }
  function fmtDur(sec) { if (sec >= 3600) { const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return h + ':' + String(m).padStart(2, '0'); } const m = Math.floor(sec / 60), s = Math.round(sec % 60); return m + ':' + String(s).padStart(2, '0'); }
  function fmtHMS3(sec) { sec = Math.max(0, Math.round(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0'); }
  function toast(msg) {
    const el = $('#toast'); if (!el) return;
    el.textContent = msg; el.classList.add('show');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 1900);
  }
  function presetOf() { return VL.PRESETS[state.preset] || VL.PRESETS[VL.DEFAULT_ID]; }
  function stateModified() {
    try { const base = VL.makeState(state.preset); base.version = state.version; return JSON.stringify(base) !== JSON.stringify(state); }
    catch (e) { return false; }
  }
  function syncFloatButtons() {
    const maxY = document.documentElement.scrollHeight - window.innerHeight;
    const show = window.scrollY > 300 && window.scrollY < maxY - 140;
    const fs = $('#btnFloatShare'); if (fs) fs.classList.toggle('show', show);
    const fr = $('#btnFloatReset'); if (fr) fr.classList.toggle('show', show && stateModified());
  }
  function computeDockMode() {
    const vis = el => { if (!el) return false; const r = el.getBoundingClientRect(); return r.bottom > window.innerHeight * 0.16 && r.top < window.innerHeight * 0.84; };
    if (vis($('#traceCard'))) dockMode = 'lab';
    else if (vis($('#secTrip'))) dockMode = 'trip';
    else dockMode = 'idle';
  }

  // ---------------- state ----------------
  function normalizeState(s) {
    if (!s || typeof s !== 'object') return VL.makeState(VL.DEFAULT_ID);
    const pid = s.preset && VL.PRESETS[s.preset] ? s.preset : VL.DEFAULT_ID;
    const base = VL.makeState(pid);
    const out = Object.assign({}, base, s);
    out.preset = pid; out.version = 6;
    out.vehicle = Object.assign({}, base.vehicle, s.vehicle || {});
    out.overrides = Object.assign({}, base.overrides, s.overrides || {});
    out.shape = Object.assign({}, base.shape, s.shape || {});
    out.extras = Object.assign({}, base.extras, s.extras || {});
    if (!VL.PAINT_MAP[out.paint]) out.paint = base.paint;
    if (!VL.TIRES[out.tire]) out.tire = base.tire;
    if (!VL.BATTERY_NAMES[out.batteryType]) out.batteryType = base.batteryType;
    if (!VL.WHEEL_STYLES[out.wheelStyle]) out.wheelStyle = base.wheelStyle;
    if (!VL.SIDE_STEPS[out.sideStep]) out.sideStep = 'none';
    out.style = 'normal';
    if (!VL.CYCLES[out.cycle]) out.cycle = 'cltc';
    if (!VL.CHARGE_METHODS[out.chargeMethod]) out.chargeMethod = 'dc';
    if (out.mode !== 'steady') out.mode = 'cycle';
    if (out.batteryTempMode !== 'manual') out.batteryTempMode = 'auto';
    if (out.usableMode !== 'manual') out.usableMode = 'auto';
    if (out.sohMode !== 'manual') out.sohMode = 'auto';
    out.preheat = !!out.preheat; out.hvacOn = out.hvacOn !== false;
    out.temp = num(out.temp, 23, -30, 50); out.humidity = num(out.humidity, 50, 0, 100);
    out.altitude = num(out.altitude, 50, 0, 5000); out.wind = num(out.wind, 0, -20, 20);
    out.slope = num(out.slope, 0, -12, 12); out.payload = num(out.payload, 150, 0, 700);
    out.hvacSet = num(out.hvacSet, 22, 16, 32); out.price = num(out.price, VL.DEFAULT_PRICE, 0.05, 5);
    out.speed = num(out.speed, 100, 20, 160);
    out.odometer = num(out.odometer, 0, 0, 400000); out.vehicleAge = num(out.vehicleAge, 0, 0, 20);
    out.sohManual = num(out.sohManual, 100, 50, 100);
    out.batteryTemp = num(out.batteryTemp, 20, -30, 50);
    const v = out.vehicle;
    v.L = num(v.L, base.vehicle.L, 2.6, 6.2); v.W = num(v.W, base.vehicle.W, 1.4, 2.3); v.H = num(v.H, base.vehicle.H, 1.2, 2.2);
    v.wb = num(v.wb, base.vehicle.wb, 1.6, 4.2); v.track = num(v.track, base.vehicle.track, 1.0, 2.2);
    v.clearance = num(v.clearance, base.vehicle.clearance, 0.06, 0.38);
    v.wheelDia = num(v.wheelDia, base.vehicle.wheelDia, 0.5, 1.02);
    v.rimSize = Math.round(num(v.rimSize, base.vehicle.rimSize, 12, 23));
    v.tireWidth = num(v.tireWidth, base.vehicle.tireWidth || 0.235, 0.145, 0.335);
    v.cd = num(v.cd, base.vehicle.cd, 0.15, 0.65);
    v.area = num(v.area, base.vehicle.area || 0, 0, 5.0);
    v.curbMass = num(v.curbMass, base.vehicle.curbMass, 600, 4500);
    v.battery = num(v.battery, base.vehicle.battery, 15, 200);
    v.motorPower = num(v.motorPower, base.vehicle.motorPower, 20, 900);
    v.crr = num(v.crr, base.vehicle.crr, 0.005, 0.03);
    if (v.tirePressure > 10) v.tirePressure = v.tirePressure / 100; // 旧版 kPa → bar 迁移
    v.tirePressure = num(v.tirePressure, base.vehicle.tirePressure, 1.6, 3.8);
    out.usableManual = num(out.usableManual, 0, 0, 200);
    if (out.usableMode === 'manual' && out.usableManual <= 0) out.usableMode = 'auto';
    return out;
  }
  function loadState() {
    try { const raw = localStorage.getItem(STORE_STATE); if (raw) return normalizeState(JSON.parse(raw)); } catch (e) { /* ignore */ }
    return VL.makeState(VL.DEFAULT_ID);
  }
  function loadGarage() {
    try { const raw = localStorage.getItem(STORE_GARAGE); if (raw) { const g = JSON.parse(raw); if (Array.isArray(g)) return g; } } catch (e) { /* ignore */ }
    return [];
  }
  function saveGarage() { try { localStorage.setItem(STORE_GARAGE, JSON.stringify(garage)); } catch (e) { /* ignore */ } }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { try { localStorage.setItem(STORE_STATE, JSON.stringify(state)); } catch (e) { /* ignore */ } }, 240);
  }

  // ---------------- generic param binding ----------------
  function makeBounds(cfg) {
    return {
      mn: typeof cfg.min === 'function' ? cfg.min() : cfg.min,
      mx: typeof cfg.max === 'function' ? cfg.max() : cfg.max,
      st: (typeof cfg.step === 'function' ? cfg.step() : cfg.step) || 1
    };
  }

  // 大数值卡片（电池 / 轮毂 / 胎压 / 新增参数）
  function buildCard(container, cfg) {
    const el = document.createElement('div');
    el.className = 'pcard';
    el.innerHTML =
      '<div class="pc-head"><span class="pc-label">' + cfg.label + '<em class="pc-tag"></em></span></div>' +
      '<div class="pc-val">' +
        '<button class="cbtn" data-act="dec" aria-label="减小">−</button>' +
        '<span class="pc-num"><input class="num" type="text" inputmode="decimal" aria-label="' + stripTags(cfg.label) + '"><i class="unit">' + (cfg.unit || '') + '</i></span>' +
        '<button class="cbtn" data-act="inc" aria-label="增大">+</button>' +
        (cfg.reset ? '<button class="rst" data-act="reset" title="' + (cfg.resetTitle || '恢复自动值') + '">↺</button>' : '') +
      '</div>' +
      '<input class="range" type="range" aria-label="' + stripTags(cfg.label) + '">' +
      '<div class="pc-foot"></div>';
    container.appendChild(el);
    const range = $('.range', el), numEl = $('.num', el), foot = $('.pc-foot', el), rst = $('.rst', el), tagEl = $('.pc-tag', el);
    function refresh() {
      const b = makeBounds(cfg), v = clamp(cfg.get(), b.mn, b.mx), dec = cfg.dec || 0;
      range.min = b.mn; range.max = b.mx; range.step = b.st;
      range.value = v;
      const p = b.mx > b.mn ? ((v - b.mn) / (b.mx - b.mn)) * 100 : 0;
      range.style.setProperty('--p', p.toFixed(1) + '%');
      if (document.activeElement !== numEl) numEl.value = dec > 0 ? v.toFixed(dec) : String(Math.round(v));
      if (rst) rst.classList.toggle('on', !!(cfg.override && cfg.override()));
      const tg = cfg.tag ? cfg.tag() : null;
      if (tg && tg[0]) { tagEl.textContent = tg[0]; tagEl.className = 'pc-tag' + (tg[1] ? ' ' + tg[1] : ''); tagEl.style.display = ''; }
      else tagEl.style.display = 'none';
      foot.innerHTML = cfg.hint ? (cfg.hint() || '') : '';
    }
    function apply(v) { const b = makeBounds(cfg); v = clamp(v, b.mn, b.mx); cfg.set(v); recompute(); }
    range.addEventListener('input', function () { apply(parseFloat(range.value)); });
    numEl.addEventListener('change', function () { const v = parseFloat(numEl.value.replace(/[^\d.\-]/g, '')); if (!isFinite(v)) { refresh(); return; } apply(v); });
    numEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') numEl.blur(); });
    el.addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-act]'); if (!btn) return;
      const act = btn.getAttribute('data-act'), b = makeBounds(cfg);
      if (act === 'reset' && cfg.reset) { cfg.reset(); recompute(); return; }
      const cur = cfg.get(), base = cfg.btn != null ? cfg.btn : b.st;
      apply(roundTo(cur + (act === 'inc' ? Math.abs(base) : -Math.abs(base)), b.st));
    });
    rows[cfg.key] = { refresh: refresh };
    refresh();
    return rows[cfg.key];
  }

  // 全维度参数卡片（图三：标签 + 类型标签 + − 数值单位 + ；手动/改动时右上角 ↺）
  function buildSpecCard(container, cfg) {
    const el = document.createElement('div');
    el.className = 'pcard spec-card kind-' + (cfg.kind || 'auto');
    el.innerHTML =
      '<div class="pc-head"><span class="pc-label">' + cfg.label + '</span><em class="pc-tag"></em></div>' +
      '<div class="sc-val">' +
        (cfg.readonly ? '<span class="sc-num"><span class="num" data-ro></span><i class="unit"></i></span>' :
          '<button class="scb" data-act="dec" aria-label="减小">−</button><span class="sc-num"><input class="num" type="text" inputmode="decimal" aria-label="' + stripTags(cfg.label) + '"><i class="unit"></i></span><button class="scb" data-act="inc" aria-label="增大">+</button>') +
      '</div>' +
      (cfg.readonly ? '' : '<button class="rst" data-act="reset" title="' + (cfg.resetTitle || '恢复默认值') + '">↺</button>');
    container.appendChild(el);
    const numEl = $('.num', el), unitEl = $('.unit', el), rst = $('.rst', el), tagEl = $('.pc-tag', el);
    function refresh() {
      const b = makeBounds(cfg), v = clamp(cfg.get(), b.mn, b.mx), dec = cfg.dec || 0;
      const txt = dec > 0 ? v.toFixed(dec) : String(Math.round(v));
      if (cfg.readonly) { numEl.textContent = cfg.getText ? cfg.getText() : txt; unitEl.textContent = cfg.unit || ''; }
      else {
        if (document.activeElement !== numEl) numEl.value = txt;
        unitEl.textContent = cfg.unit || '';
      }
      let tagTxt, tagCls, changed = false;
      if (cfg.readonly) { tagTxt = '派生'; tagCls = 'derived'; }
      else if (cfg.kind === 'input') { tagTxt = '输入'; tagCls = 'input'; changed = !!(cfg.changed && cfg.changed()); }
      else { const ov = !!(cfg.override && cfg.override()); tagTxt = ov ? '手动' : '自动'; tagCls = ov ? 'manual' : 'auto'; changed = ov; el.classList.toggle('manual', ov); }
      tagEl.textContent = tagTxt; tagEl.className = 'pc-tag ' + tagCls;
      if (rst) { rst.classList.toggle('on', changed); rst.style.display = changed ? '' : 'none'; }
    }
    if (!cfg.readonly) {
      function apply(v) { const b = makeBounds(cfg); v = clamp(v, b.mn, b.mx); cfg.set(v); recompute(); }
      numEl.addEventListener('change', function () { const v = parseFloat(numEl.value.replace(/[^\d.\-]/g, '')); if (!isFinite(v)) { refresh(); return; } apply(v); });
      numEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') numEl.blur(); });
      el.addEventListener('click', function (e) {
        const btn = e.target.closest('button[data-act]'); if (!btn) return;
        const act = btn.getAttribute('data-act'), b = makeBounds(cfg);
        if (act === 'reset' && cfg.reset) { cfg.reset(); recompute(); return; }
        const cur = cfg.get(), base = cfg.btn != null ? cfg.btn : b.st;
        apply(roundTo(cur + (act === 'inc' ? Math.abs(base) : -Math.abs(base)), b.st));
      });
    }
    rows[cfg.key] = { refresh: refresh };
    refresh();
    return rows[cfg.key];
  }

  // 环境与气候（渐变滑块 + 大数值）
  function buildEparam(container, cfg) {
    const el = document.createElement('div');
    el.className = 'eparam';
    el.innerHTML =
      '<div class="ep-head"><span class="ep-label">' + cfg.label + '</span>' +
      '<span class="ep-val"><input class="num' + (cfg.textMode ? ' txt' : '') + '" type="text" inputmode="decimal" aria-label="' + stripTags(cfg.label) + '"' + (cfg.textMode ? ' readonly' : '') + '><i></i>' +
      '<span class="ep-btns"><button data-act="dec" aria-label="减小">−</button><button data-act="inc" aria-label="增大">+</button></span></span></div>' +
      '<input class="range grad" type="range" style="--g:' + (cfg.grad || 'linear-gradient(90deg,#3f7fb5,#f0a23a)') + '" aria-label="' + stripTags(cfg.label) + '">' +
      '<div class="ep-foot"><span class="ep-hint"></span><span class="ep-range">' + (cfg.rangeText || '') + '</span></div>';
    container.appendChild(el);
    const range = $('.range', el), numEl = $('.num', el), unitEl = $('.ep-val i', el), hint = $('.ep-hint', el);
    function refresh() {
      const b = makeBounds(cfg), v = clamp(cfg.get(), b.mn, b.mx), dec = cfg.dec || 0;
      range.min = b.mn; range.max = b.mx; range.step = b.st; range.value = v;
      const p = b.mx > b.mn ? ((v - b.mn) / (b.mx - b.mn)) * 100 : 0;
      range.style.setProperty('--p', p.toFixed(1) + '%');
      if (document.activeElement !== numEl) numEl.value = cfg.textMode ? cfg.fmt(v) : (dec > 0 ? v.toFixed(dec) : String(Math.round(v)));
      unitEl.textContent = cfg.unitFn ? cfg.unitFn(v) : (cfg.unit || '');
      hint.innerHTML = cfg.hint ? (cfg.hint() || '') : '';
    }
    function apply(v) { const b = makeBounds(cfg); v = clamp(v, b.mn, b.mx); cfg.set(v); recompute(); }
    range.addEventListener('input', function () { apply(parseFloat(range.value)); });
    if (!cfg.textMode) numEl.addEventListener('change', function () { const v = parseFloat(numEl.value.replace(/[^\d.\-]/g, '')); if (!isFinite(v)) { refresh(); return; } apply(v); });
    numEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') numEl.blur(); });
    el.addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-act]'); if (!btn) return;
      const act = btn.getAttribute('data-act'), b = makeBounds(cfg), cur = cfg.get(), base = cfg.btn != null ? cfg.btn : b.st;
      apply(roundTo(cur + (act === 'inc' ? Math.abs(base) : -Math.abs(base)), b.st));
    });
    rows[cfg.key] = { refresh: refresh };
    refresh();
    return rows[cfg.key];
  }

  // 车身形态滑块（图一：标签 + 百分比 + −/+，下方滑块与两端说明）
  function buildShape(container, cfg) {
    const el = document.createElement('div');
    el.className = 'eparam shape-item';
    el.innerHTML =
      '<div class="si-head"><span class="si-label">' + cfg.label + '</span>' +
      '<span class="si-val"><b><span class="si-num"></span>%</b><button data-act="dec" aria-label="减小">−</button><button data-act="inc" aria-label="增大">+</button></span></div>' +
      '<input class="range grad" type="range" min="' + cfg.min + '" max="' + cfg.max + '" step="1" style="--g:linear-gradient(90deg,#d9d5c7,#141a17)" aria-label="' + cfg.label + '">' +
      '<div class="si-foot"><span>' + cfg.minLabel + '</span><span>' + cfg.maxLabel + '</span></div>';
    container.appendChild(el);
    const range = $('.range', el), numEl = $('.si-num', el);
    function refresh() {
      const v = clamp(cfg.get(), cfg.min, cfg.max);
      range.value = v; numEl.textContent = String(Math.round(v));
      const p = (v - cfg.min) / (cfg.max - cfg.min) * 100;
      range.style.setProperty('--p', p.toFixed(1) + '%');
    }
    range.addEventListener('input', function () { cfg.set(parseFloat(range.value)); recompute(); });
    el.addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-act]'); if (!btn) return;
      const cur = cfg.get(), step = cfg.step || 1;
      const nv = clamp(roundTo(cur + (btn.getAttribute('data-act') === 'inc' ? step : -step), 1), cfg.min, cfg.max);
      cfg.set(nv); recompute();
    });
    rows[cfg.key] = { refresh: refresh };
    refresh();
  }

  // ---------------- rows ----------------
  function buildAllRows() {
    const P = () => presetOf();
    // ---- 01 定速车速 ----
    const speedBox = document.createElement('div'); speedBox.className = 'speed-wrap';
    $('#speedField').appendChild(speedBox);
    buildEparam(speedBox, {
      key: 'speed', label: '定速车速', unit: 'km/h', min: 20, max: 160, step: 1, btn: 5, dec: 0,
      grad: 'linear-gradient(90deg,#3f7fb5,#6fc3a0,#f0a23a,#ff6a2b)',
      rangeText: '20 ~ 160 km/h',
      get: () => state.speed, set: v => { state.speed = v; },
      hint: () => '当前 <b>' + state.speed + ' km/h</b> 等速 · 空气阻力按速度平方增长'
    });
    // ---- 01 环境与气候 ----
    const env = $('#envFields');
    buildEparam(env, {
      key: 'temp', label: '环境温度', unit: '°C', min: -20, max: 45, step: 1, btn: 2, dec: 0,
      grad: 'linear-gradient(90deg,#3f7fb5,#6fc3a0,#f2c14e,#ff6a2b,#e0432f)',
      rangeText: '-20° ~ 45°',
      get: () => state.temp, set: v => { const d = v - state.temp; state.temp = v; if (state.batteryTempMode === 'manual') state.batteryTemp = clamp(state.batteryTemp + d, -30, 45); },
      hint: () => {
        const pre = '';
        const hv = current.res.hvac, kw = hv.kw || 0, base = VL.AUX_BASE;
        if (!state.hvacOn || hv.mode === 'off') return pre + '空调关闭 · 仅基础电器 ' + base.toFixed(2) + ' kW';
        if (hv.mode === 'heating') return pre + (kw < 0.8 ? '空调微调 ' : '暖风制热 ') + kw.toFixed(1) + ' kW · COP ' + (hv.cop || 0).toFixed(1) + ' · 电器合计 ' + (base + kw).toFixed(2) + ' kW';
        if (hv.mode === 'cooling') return pre + '制冷除湿 ' + kw.toFixed(2) + ' kW · COP ' + (hv.cop || 0).toFixed(1) + ' · 电器合计 ' + (base + kw).toFixed(2) + ' kW';
        return pre + '通风待机 ' + kw.toFixed(2) + ' kW · 电器合计 ' + (base + kw).toFixed(2) + ' kW';
      }
    });
    buildEparam(env, {
      key: 'humidity', label: '相对湿度', unit: '%', min: 0, max: 100, step: 1, btn: 5, dec: 0,
      grad: 'linear-gradient(90deg,#d8c9a8,#b9d3d8,#4f8fb8)',
      rangeText: '0% ~ 100%',
      get: () => state.humidity, set: v => { state.humidity = v; },
      hint: () => '当前相对湿度 <b>' + state.humidity + '%</b>'
    });
    buildEparam(env, {
      key: 'altitude', label: '海拔', unit: 'm', min: -200, max: 5000, step: 50, btn: 100, dec: 0,
      grad: 'linear-gradient(90deg,#4f8a5c,#8fa9a0,#7d8b93)',
      rangeText: '-200 ~ 5000 m',
      get: () => state.altitude, set: v => { state.altitude = v; },
      hint: () => '大气压 ' + (current.res.pressure / 1000).toFixed(1) + ' kPa · 密度 ' + current.res.rho.toFixed(3) + ' kg/m³'
    });
    buildEparam(env, {
      key: 'wind', label: '风速与风向', unit: 'm/s', min: -15, max: 15, step: 1, btn: 2, dec: 0, textMode: true,
      fmt: v => v === 0 ? '静风' : (v > 0 ? '逆风' : '顺风'),
      unitFn: v => (v > 0 ? '+' : '') + v + ' m/s',
      grad: 'linear-gradient(90deg,#3f7fb5,#9db8c2,#d8c9a8,#f0a23a)',
      rangeText: '顺风 -15 ~ 逆风 +15',
      get: () => state.wind, set: v => { state.wind = v; },
      hint: () => '空气密度 ' + current.res.rho.toFixed(2) + ' kg/m³ · ' + (state.wind === 0 ? '无风影响' : (state.wind > 0 ? '逆风增加风阻' : '顺风降低风阻'))
    });
    buildEparam(env, {
      key: 'slope', label: '平均坡度', unit: '%', min: -10, max: 10, step: 0.5, btn: 1, dec: 1, textMode: true,
      fmt: v => Math.abs(v) < 0.05 ? '平路' : (v > 0 ? '上坡' : '下坡'),
      unitFn: v => v.toFixed(1) + '%',
      grad: 'linear-gradient(90deg,#4f8a5c,#b9c0a8,#d8c9a8,#f0a23a)',
      rangeText: '-10% ~ +10%',
      get: () => state.slope, set: v => { state.slope = v; },
      hint: () => '等效坡度 ' + (Math.atan(state.slope / 100) * 180 / Math.PI).toFixed(1) + '° · ' + (state.slope < -0.2 ? '下坡回收受限，净电耗按平路 25% 保底' : (state.slope > 0.2 ? '上坡增加重力做功' : '平路行驶'))
    });
    buildEparam(env, {
      key: 'payload', label: '载重', unit: 'kg', min: 0, max: 600, step: 10, btn: 20, dec: 0,
      grad: 'linear-gradient(90deg,#b9b5a6,#6b695f,#1b1e1a)',
      rangeText: '0 ~ 600 kg',
      get: () => state.payload, set: v => { state.payload = v; },
      hint: () => '整车质量 <b>' + current.res.mass + ' kg</b>（整备 ' + specs.curbMass + ' + 载重 ' + state.payload + '）'
    });
    buildEparam(env, {
      key: 'hvacSet', label: '座舱设定温度', unit: '°C', min: 16, max: 30, step: 0.5, btn: 1, dec: 1,
      grad: 'linear-gradient(90deg,#3f7fb5,#9db8c2,#f2c14e,#ff6a2b)',
      rangeText: '16° ~ 30°',
      get: () => state.hvacSet, set: v => { state.hvacSet = v; },
      hint: () => '与外界温差 ' + Math.abs(state.hvacSet - state.temp).toFixed(0) + '°C · ' + (state.hvacOn ? '自动空调' : '空调已关闭')
    });

    // ---- A 车身形态滑块 ----
    const sf = $('#shapeFields');
    buildShape(sf, {
      key: 'fastback', label: '车顶溜背程度', min: 0, max: 100, minLabel: '方平直', maxLabel: '大溜背',
      get: () => (state.shape.fastback != null ? state.shape.fastback : VL.STYLE_TRAITS[state.shape.style || 'sleek'].fastback) * 100,
      set: v => { state.shape.fastback = v / 100; }
    });
    buildShape(sf, {
      key: 'hood', label: '车头长度占比', min: 16, max: 40, minLabel: '短车头', maxLabel: '长车头',
      get: () => (state.shape.hood != null ? state.shape.hood : VL.STYLE_TRAITS[state.shape.style || 'sleek'].hood) * 100,
      set: v => { state.shape.hood = v / 100; }
    });
    buildShape(sf, {
      key: 'tumble', label: '座舱收窄程度', min: 5, max: 32, minLabel: '宽体方正', maxLabel: '收窄流线',
      get: () => (state.shape.tumble != null ? state.shape.tumble : VL.STYLE_TRAITS[state.shape.style || 'sleek'].tumble) * 100,
      set: v => { state.shape.tumble = v / 100; }
    });

    // ---- B 全维度参数表（图三：外型尺寸 3×3 ｜ 气动·质量·三电·轮胎 3×3 + 轮胎类型） ----
    const ds = $('#dimSpecs');
    buildSpecCard(ds, {
      key: 'L', label: '车长', unit: 'mm', min: 2800, max: 5800, step: 10, btn: 20, dec: 0, kind: 'input',
      get: () => specs.L * 1000, set: v => { state.vehicle.L = v / 1000; },
      changed: () => Math.abs(specs.L - P().vehicle.L) > 0.0005,
      resetTitle: '恢复车型原始车长', reset: () => { state.vehicle.L = P().vehicle.L; }
    });
    buildSpecCard(ds, {
      key: 'W', label: '车宽', unit: 'mm', min: 1450, max: 2200, step: 5, btn: 10, dec: 0, kind: 'input',
      get: () => specs.W * 1000, set: v => { state.vehicle.W = v / 1000; },
      changed: () => Math.abs(specs.W - P().vehicle.W) > 0.0005,
      resetTitle: '恢复车型原始车宽', reset: () => { state.vehicle.W = P().vehicle.W; }
    });
    buildSpecCard(ds, {
      key: 'H', label: '车高', unit: 'mm', min: 1300, max: 2100, step: 5, btn: 10, dec: 0, kind: 'input',
      get: () => specs.H * 1000, set: v => { state.vehicle.H = v / 1000; },
      changed: () => Math.abs(specs.H - P().vehicle.H) > 0.0005,
      resetTitle: '恢复车型原始车高', reset: () => { state.vehicle.H = P().vehicle.H; }
    });
    buildSpecCard(ds, {
      key: 'wb', label: '轴距', unit: 'mm', min: () => specs.L * 420, max: () => specs.L * 740, step: 10, btn: 20, dec: 0, kind: 'auto',
      get: () => specs.wb * 1000, set: v => { state.vehicle.wb = v / 1000; state.overrides.wb = true; },
      resetTitle: '恢复自动派生轴距', reset: () => { state.overrides.wb = false; },
      override: () => !!state.overrides.wb
    });
    buildSpecCard(ds, {
      key: 'track', label: '轮距', unit: 'mm', min: () => specs.W * 580, max: () => specs.W * 980, step: 5, btn: 10, dec: 0, kind: 'auto',
      get: () => specs.track * 1000, set: v => { state.vehicle.track = v / 1000; state.overrides.track = true; },
      resetTitle: '恢复自动派生轮距', reset: () => { state.overrides.track = false; },
      override: () => !!state.overrides.track
    });
    buildSpecCard(ds, {
      key: 'clearance', label: '离地间隙', unit: 'mm', min: 60, max: 380, step: 5, btn: 10, dec: 0, kind: 'auto',
      get: () => specs.clearance * 1000, set: v => { state.vehicle.clearance = v / 1000; state.overrides.clearance = true; },
      resetTitle: '恢复自动派生离地间隙', reset: () => { state.overrides.clearance = false; },
      override: () => !!state.overrides.clearance
    });
    buildSpecCard(ds, {
      key: 'wheelDia', label: '轮径', unit: 'mm', min: 500, max: 1020, step: 5, btn: 10, dec: 0, kind: 'input',
      get: () => specs.wheelDia * 1000, set: v => { state.vehicle.wheelDia = v / 1000; state.overrides.wheelDia = true; },
      changed: () => !!state.overrides.wheelDia,
      resetTitle: '恢复自动派生轮径', reset: () => { state.overrides.wheelDia = false; }
    });
    buildSpecCard(ds, {
      key: 'frontOverhang', label: '前悬', unit: 'mm', readonly: true,
      get: () => (specs.L - specs.wb) / 2 * 1000,
      getText: () => String(Math.round((specs.L - specs.wb) / 2 * 1000))
    });
    buildSpecCard(ds, {
      key: 'rearOverhang', label: '后悬', unit: 'mm', readonly: true,
      get: () => (specs.L - specs.wb) / 2 * 1000,
      getText: () => String(Math.round((specs.L - specs.wb) / 2 * 1000))
    });

    const as = $('#aeroSpecs');
    buildSpecCard(as, {
      key: 'cd', label: '风阻系数', unit: 'Cd', min: 0.15, max: 0.65, step: 0.005, btn: 0.01, dec: 3, kind: 'auto',
      get: () => specs.cdBase, set: v => { state.vehicle.cd = v; state.overrides.cd = true; },
      resetTitle: '恢复自动估算 Cd', reset: () => { state.overrides.cd = false; },
      override: () => !!state.overrides.cd
    });
    buildSpecCard(as, {
      key: 'area', label: '迎风面积', unit: 'm²', min: 1.0, max: 5.0, step: 0.01, btn: 0.05, dec: 2, kind: 'auto',
      get: () => specs.area, set: v => { state.vehicle.area = v; state.overrides.area = true; },
      resetTitle: '恢复几何积分迎风面积', reset: () => { state.overrides.area = false; },
      override: () => !!state.overrides.area
    });
    buildSpecCard(as, {
      key: 'curbMass', label: '整备质量', unit: 'kg', min: 600, max: 4500, step: 10, btn: 20, dec: 0, kind: 'auto',
      get: () => specs.curbBase, set: v => { state.vehicle.curbMass = v; state.overrides.curbMass = true; },
      resetTitle: '恢复自动估算整备质量', reset: () => { state.overrides.curbMass = false; },
      override: () => !!state.overrides.curbMass
    });
    buildSpecCard(as, {
      key: 'battery', label: '电池容量', unit: 'kWh', min: 15, max: 200, step: 0.5, btn: 1, dec: 1, kind: 'input',
      get: () => state.vehicle.battery, set: v => { const old = state.vehicle.battery; state.vehicle.battery = v; if (state.overrides.curbMass) state.vehicle.curbMass = clamp(state.vehicle.curbMass + (v - old) * 6, 600, 4500); if (state.usableMode === 'manual') state.usableManual = clamp(state.usableManual, 0, 200); },
      changed: () => Math.abs(state.vehicle.battery - P().vehicle.battery) > 0.01,
      resetTitle: '恢复车型原始电池容量', reset: () => { state.vehicle.battery = P().vehicle.battery; }
    });
    buildSpecCard(as, {
      key: 'motorPower', label: '电机峰值功率', unit: 'kW', min: 20, max: 900, step: 5, btn: 10, dec: 0, kind: 'input',
      get: () => state.vehicle.motorPower, set: v => { state.vehicle.motorPower = v; },
      changed: () => Math.abs(state.vehicle.motorPower - P().vehicle.motorPower) > 0.5,
      resetTitle: '恢复车型原始电机功率', reset: () => { state.vehicle.motorPower = P().vehicle.motorPower; }
    });
    buildSpecCard(as, {
      key: 'crr', label: '滚阻系数', unit: 'Crr', min: 0.005, max: 0.03, step: 0.0005, btn: 0.0005, dec: 4, kind: 'input',
      get: () => state.vehicle.crr, set: v => { state.vehicle.crr = v; },
      changed: () => Math.abs(state.vehicle.crr - VL.TIRES[state.tire].crr) > 0.00005,
      resetTitle: '恢复当前轮胎基准 Crr', reset: () => { state.vehicle.crr = VL.TIRES[state.tire].crr; }
    });
    buildSpecCard(as, {
      key: 'tirePressure', label: '胎压', unit: 'bar', min: 1.6, max: 3.8, step: 0.05, btn: 0.1, dec: 2, kind: 'input',
      get: () => specs.tirePressure, set: v => { state.vehicle.tirePressure = v; },
      changed: () => Math.abs(specs.tirePressure - specs.recPressure) > 0.02,
      resetTitle: '恢复厂家建议胎压', reset: () => { state.vehicle.tirePressure = specs.recPressure; }
    });
    buildSpecCard(as, {
      key: 'crrEff', label: '实际滚阻', unit: 'Crr', readonly: true,
      get: () => specs.crrEff, getText: () => specs.crrEff.toFixed(4)
    });
    buildSpecCard(as, {
      key: 'cdA', label: 'Cd · A', unit: 'm²', readonly: true,
      get: () => specs.cdA, getText: () => specs.cdA.toFixed(3)
    });

    // ---- C 电池与热管理（v3 四卡 + 新增行） ----
    buildCard($('#btempField'), {
      key: 'batteryTemp', label: '电池温度', unit: '°C', min: -30, max: 45, step: 1, btn: 2, dec: 0,
      get: () => state.batteryTempMode === 'manual' ? state.batteryTemp : state.temp,
      set: v => { state.batteryTempMode = 'manual'; state.batteryTemp = v; },
      resetTitle: '恢复随环境自动', reset: () => { state.batteryTempMode = 'auto'; state.batteryTemp = state.temp; },
      override: () => state.batteryTempMode === 'manual',
      tag: () => state.batteryTempMode === 'manual' ? ['手动', 'manual'] : ['自动', 'auto'],
      hint: () => {
        const tb = state.batteryTempMode === 'manual' ? state.batteryTemp : state.temp;
        const pct = VL.tempUsableFactor(state.batteryType || 'lfp', tb) * 100;
        const extra = ' · 当前电池温度最大可用电量 <b>' + pct.toFixed(0) + '%</b> · 行程平均 <b>' + (current && current.res ? current.res.usablePctAvg.toFixed(0) : pct.toFixed(0)) + '%</b>（容量下降只影响可用电量/续航，不计入电耗；低温内阻热损耗已计入电耗的「内阻损耗」项）';
        return (state.batteryTempMode === 'manual'
          ? '手动 <b>' + state.batteryTemp + '°C</b>（环境 ' + state.temp + '°C）'
          : '随环境 ' + state.temp + '°C 自动跟随') + extra;
      }
    });
    buildCard($('#usableField'), {
      key: 'usable', label: '可用电量', unit: 'kWh', min: 0, max: 200, step: 0.5, btn: 1, dec: 1,
      get: () => current.res.usable,
      set: v => {
        const r = current.res, k = Math.max(0.05, (r.soh / 100) * (r.usableFactorAvg || 1));
        state.usableMode = 'manual'; state.usableManual = clamp(v / k, 0, 200);
      },
      resetTitle: '恢复自动计算（100% 基准）', reset: () => { state.usableMode = 'auto'; },
      override: () => state.usableMode === 'manual',
      tag: () => state.usableMode === 'manual' ? ['手动', 'manual'] : ['自动', 'auto'],
      hint: () => {
        const r = current.res, pct = r.usable / state.vehicle.battery * 100;
        if (state.usableMode === 'manual') return '手动基准 <b>' + state.usableManual.toFixed(1) + ' kWh</b>（25°C / SOH 100%）· 当前 SOH ' + r.soh.toFixed(0) + '% × 温度可用 ' + (r.usableFactorAvg * 100).toFixed(0) + '% → 实际 <b>' + r.usable.toFixed(1) + ' kWh</b>（' + pct.toFixed(0) + '%）· 自动值 ' + r.usableAuto.toFixed(1) + ' kWh';
        return '按电池温度曲线与 SOH 自动计算：<b>' + r.usable.toFixed(1) + ' kWh</b>（' + pct.toFixed(0) + '%）· 电池 ' + r.batteryTempStart.toFixed(0) + '→' + r.batteryTempEnd.toFixed(0) + '°C · 低温容量下降（可逆）只影响可用电量与续航，不计入百公里电耗；内阻热损耗已计入电耗';
      }
    });
    const aging = $('#agingFields');
    buildCard(aging, {
      key: 'odometer', label: '行驶里程', unit: 'km', min: 0, max: 300000, step: 5000, btn: 10000, dec: 0,
      tag: () => ['实时', 'auto'],
      get: () => state.odometer, set: v => { const a0 = VL.sohAuto(state); state.odometer = v; const a1 = VL.sohAuto(state); if (state.sohMode === 'manual') state.sohManual = clamp(state.sohManual + (a1 - a0), 50, 100); },
      hint: () => '累计 <b>' + (state.odometer / 10000).toFixed(1) + ' 万 km</b> · 里程衰减 ' + (state.batteryType === 'lfp' ? '0.32' : '0.45') + '%/万 km'
    });
    buildCard(aging, {
      key: 'vehicleAge', label: '行驶年月', unit: '年', min: 0, max: 15, step: 0.5, btn: 1, dec: 1,
      tag: () => ['实时', 'auto'],
      get: () => state.vehicleAge, set: v => { const a0 = VL.sohAuto(state); state.vehicleAge = v; const a1 = VL.sohAuto(state); if (state.sohMode === 'manual') state.sohManual = clamp(state.sohManual + (a1 - a0), 50, 100); },
      hint: () => '车龄 <b>' + state.vehicleAge.toFixed(1) + ' 年</b>（' + Math.round(state.vehicleAge * 12) + ' 个月）· 日历衰减 ' + (state.batteryType === 'lfp' ? '0.26' : '0.30') + '%/年'
    });
    buildCard(aging, {
      key: 'soh', label: '电池健康度 SOH', unit: '%', min: 50, max: 100, step: 0.5, btn: 1, dec: 1,
      get: () => VL.currentSoh(state),
      set: v => { state.sohMode = 'manual'; state.sohManual = v; },
      resetTitle: '恢复随里程 / 年月自动衰减', reset: () => { state.sohMode = 'auto'; },
      override: () => state.sohMode === 'manual',
      tag: () => state.sohMode === 'manual' ? ['手动', 'manual'] : ['自动', 'auto'],
      hint: () => state.sohMode === 'manual'
        ? '手动基准 <b>' + VL.currentSoh(state).toFixed(1) + '%</b>（仍随里程 / 年月联动）· 自动计算值 ' + VL.sohAuto(state).toFixed(1) + '%'
        : '自动：100 − 日历 − 里程 = <b>' + VL.sohAuto(state).toFixed(1) + '%</b>'
    });
    buildCard(aging, {
      key: 'price', label: '电价', unit: '元/kWh', min: 0.05, max: 5, step: 0.05, btn: 0.1, dec: 2,
      tag: () => ['实时', 'auto'],
      get: () => state.price, set: v => { state.price = v; },
      hint: () => {
        const cm = VL.CHARGE_METHODS[state.chargeMethod] || VL.CHARGE_METHODS.home;
        return '百公里电费 <b>¥' + current.res.cost100.toFixed(2) + '</b>（含' + cm.name + '损耗 ' + Math.round((1 - cm.eff) * 100) + '%）· 每公里 ¥' + current.res.costKm.toFixed(3);
      }
    });

    // ---- D 轮毂 · 轮胎 · 踏板 ----
    buildCard($('#rimField'), {
      key: 'rimSize', label: '轮毂尺寸', unit: '英寸', min: 12, max: 23, step: 1, btn: 1, dec: 0,
      tag: () => ['选装', 'auto'],
      get: () => state.vehicle.rimSize, set: v => { state.vehicle.rimSize = Math.round(v); },
      hint: () => '轮胎规格 <b>' + specs.tireSpec + '</b> · ' + VL.TIRES[state.tire].name + ' · 每 +1 英寸 Cd +0.0015、滚阻 +1.2%'
    });
  }

  function refreshRows() {
    for (const k in rows) { try { rows[k].refresh(); } catch (e) { /* ignore */ } }
  }

  // ---------------- model library / style / paint ----------------
  function selectLibGroup(k) {
    const tree = VL.LIB_TREE;
    libGroup = k; if (tree[k].segments[0]) libSeg[k] = tree[k].segments[0].id;
    // 点击分类自动匹配代表车型：热门/轿车 → 小米SU7，SUV → Model Y，MPV → 理想MEGA
    const want = k === 'suv' ? 'Model Y' : k === 'mpv' ? '理想MEGA' : '小米SU7';
    const id = VL.findId ? VL.findId(want) : null, tp = id && VL.PRESETS[id];
    if (tp) {
      const seg = tree[k].segments.find(s => s.ids.indexOf(id) >= 0); if (seg) libSeg[k] = seg.id;
      if (state.preset !== id) { selectPreset(id); return; }
    }
    renderLibrary();
  }
  function renderLibDock() {
    const tabs = $('#libDockTabs'), chips = $('#libDockChips');
    if (!tabs || !chips) return;
    const tree = VL.LIB_TREE, keys = ['hot', 'sedan', 'suv', 'mpv'];
    tabs.innerHTML = '';
    keys.forEach(k => {
      const b = document.createElement('button'); b.textContent = tree[k].name; b.className = (k === libGroup ? 'on' : '');
      b.onclick = () => selectLibGroup(k);
      tabs.appendChild(b);
    });
    const grp = tree[libGroup], segs = grp.segments;
    const seg = segs.find(s => s.id === libSeg[libGroup]) || segs[0];
    chips.innerHTML = '';
    seg.ids.forEach(id => {
      const p = VL.PRESETS[id]; if (!p) return;
      const b = document.createElement('button');
      b.className = 'm-chip' + (id === state.preset ? ' on' : '');
      b.setAttribute('data-id', id);
      const hex = (VL.PAINT_MAP[p.paint] || VL.PAINTS[0]).hex;
      b.innerHTML = '<i style="background:' + hex + '"></i><b>' + p.name + '</b><em>' + p.segment + '</em>';
      b.onclick = () => selectPreset(id);
      chips.appendChild(b);
    });
    updateLibDock();
  }
  function updateLibDock() {
    const dock = $('#libDock'), grid = $('#libGrid');
    if (!dock || !grid) return;
    const show = grid.getBoundingClientRect().bottom < 0 && window.scrollY > 0;
    dock.classList.toggle('show', show);
    dock.setAttribute('aria-hidden', show ? 'false' : 'true');
  }
  function renderLibrary() {
    const tree = VL.LIB_TREE, keys = ['hot', 'sedan', 'suv', 'mpv'];
    const tabs = $('#libTabs'); tabs.innerHTML = '';
    keys.forEach(k => {
      const b = document.createElement('button'); b.textContent = tree[k].name; b.className = (k === libGroup ? 'on' : '');
      b.onclick = () => selectLibGroup(k);
      tabs.appendChild(b);
    });
    const grp = tree[libGroup], segs = grp.segments;
    if (!libSeg[libGroup] || !segs.some(s => s.id === libSeg[libGroup])) libSeg[libGroup] = segs[0].id;
    const sub = $('#libSubTabs'); sub.innerHTML = '';
    segs.forEach(s => {
      const b = document.createElement('button'); b.textContent = s.name + ' · ' + s.ids.length; b.className = (s.id === libSeg[libGroup] ? 'on' : '');
      b.onclick = () => { libSeg[libGroup] = s.id; renderLibrary(); };
      sub.appendChild(b);
    });
    const seg = segs.find(s => s.id === libSeg[libGroup]) || segs[0];
    const total = segs.reduce((a, s) => a + s.ids.length, 0);
    $('#libNote').innerHTML = libGroup === 'hot'
      ? '热门参照：<b>' + seg.ids.length + ' 款</b>（含「自定义车型」）· 完整榜单见 轿车 / SUV / MPV 分组 · 车型版本取本车最长续航版，参数逐车抓取自公开车型库（懂车帝/易车口径）'
      : grp.name + '共 <b>' + segs.length + '</b> 个细分品类、<b>' + total + '</b> 款 · 当前「' + seg.name + '」<b>' + seg.ids.length + '</b> 款（2026年11月纯电零售销量前 ' + seg.ids.length + '，在售不足 10 款按实际数量）· 数据来源：易车 / 乘联会 / 太平洋汽车公开数据';
    const grid = $('#libGrid'); grid.innerHTML = '';
    seg.ids.forEach(id => {
      const p = VL.PRESETS[id]; if (!p) return;
      const b = document.createElement('button');
      b.className = 'm-chip' + (id === state.preset ? ' on' : '');
      b.setAttribute('data-id', id);
      const hex = (VL.PAINT_MAP[p.paint] || VL.PAINTS[0]).hex;
      b.innerHTML = '<i style="background:' + hex + '"></i><b>' + p.name + '</b><em>' + p.segment + '</em>';
      b.onclick = () => selectPreset(id);
      grid.appendChild(b);
    });
    updateModelSelected();
    renderLibDock();
  }

  function updateModelSelected() {
    const p = presetOf(), el = $('#libSelected'); if (!el) return;
    const src = p.cdKnown ? 'Cd 为官方 / 公开渠道值' : 'Cd 由几何模型估算';
    const ver = p.version || '2026款 长续航版';
    el.innerHTML =
      '<span class="hl">' + p.segment + (p.rank ? ' #' + p.rank : '') + '</span>' +
      '<span class="ver">' + ver + ' · CLTC <b>' + Math.round(p.rangeCLTC || 0) + ' km</b></span>' +
      (p.sales ? '<span>2026-11 零售 <b>' + fmtInt(p.sales) + ' 辆</b></span>' : '') +
      (p.price ? '<span><b>' + p.price + '</b></span>' : '') +
      '<span>' + src + '</span>' +
      '<span>电池 <b>' + state.vehicle.battery.toFixed(1) + ' kWh ' + (state.batteryType === 'lfp' ? 'LFP' : 'NMC') + '</b></span>' +
      '<span>整备 <b>' + specs.curbBase + ' kg</b></span>' +
      '<span>CdA <b>' + specs.cdA.toFixed(3) + ' m²</b></span>' +
      '<span>' + (p.estimated ? '尺寸/电池/电机/轮胎为公开参数 · Cd 几何估算' : '公开参数校准') + '</span>';
  }

  function selectPreset(id) {
    if (!VL.PRESETS[id]) return;
    const p = VL.PRESETS[id];
    const keep = {
      mode: state.mode, cycle: state.cycle, speed: state.speed, style: state.style,
      temp: state.temp, humidity: state.humidity, altitude: state.altitude, wind: state.wind, slope: state.slope,
      payload: state.payload, hvacSet: state.hvacSet, hvacOn: state.hvacOn, price: state.price,
      odometer: state.odometer, vehicleAge: state.vehicleAge, sohMode: state.sohMode, sohManual: state.sohManual,
      preheat: state.preheat, batteryTempMode: state.batteryTempMode, batteryTemp: state.batteryTemp
    };
    state = Object.assign(VL.makeState(id), keep);
    recompute({ fit: true });
    renderLibrary();
    toast('已载入 ' + p.name + ' · ' + p.segment + (p.rank ? ' 第' + p.rank + '名' : ''));
  }

  function shadeHex(hex, amt) {
    const h = hex.replace('#', ''), n = parseInt(h, 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const t = amt < 0 ? 0 : 255, p = Math.abs(amt);
    const mix = c => Math.round((t - c) * p + c);
    return '#' + [mix(r), mix(g), mix(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }

  function buildModelControls() {
    // 9 body styles（图一）
    const sc = $('#styleChoices'); sc.innerHTML = '';
    VL.STYLE_ORDER.forEach(id => {
      const tr = VL.STYLE_TRAITS[id];
      const b = document.createElement('button'); b.textContent = tr.name; b.dataset.styleId = id;
      b.onclick = () => {
        state.shape.style = id; state.shape.fastback = tr.fastback; state.shape.hood = tr.hood; state.shape.tumble = tr.tumble;
        recompute();
      };
      sc.appendChild(b);
    });
    // extra chips（迁至轮毂·轮胎·踏板板块，含风阻与增重）
    const ex = $('#extraChips'); ex.innerHTML = '';
    [{ k: 'roofRails', n: '车顶行李架', cd: 0.010, kg: 12 }, { k: 'rearBox', n: '尾部外挂盒', cd: 0.016, kg: 25 }, { k: 'rugged', n: '越野包围', cd: 0.012, kg: 80 }].forEach(o => {
      const b = document.createElement('button'); b.className = 't-chip'; b.innerHTML = '<span>' + o.n + '</span><em>Cd +' + o.cd.toFixed(3) + ' · +' + o.kg + 'kg</em>'; b.dataset.extra = o.k;
      b.title = o.n + '：风阻系数 +' + o.cd.toFixed(3) + '，整备质量 +' + o.kg + ' kg';
      b.onclick = () => { state.extras[o.k] = !state.extras[o.k]; recompute(); };
      ex.appendChild(b);
    });
    // paint dots（图二：立体渐变高光球）
    const pd = $('#paintDots'); pd.innerHTML = '';
    VL.PAINTS.forEach(pt => {
      const b = document.createElement('button'); b.className = 'pdot'; b.dataset.paint = pt.id; b.title = pt.name; b.setAttribute('aria-label', pt.name);
      b.style.background = 'radial-gradient(circle at 32% 26%, rgba(255,255,255,.92) 0%, rgba(255,255,255,0) 34%), radial-gradient(circle at 38% 34%, ' + shadeHex(pt.hex, 0.36) + ' 0%, ' + pt.hex + ' 56%, ' + shadeHex(pt.hex, -0.4) + ' 100%)';
      b.onclick = () => { state.paint = pt.id; recompute(); };
      pd.appendChild(b);
    });
  }

  // ---------------- static controls ----------------
  function selectStdCycle(id) {
    const c = VL.CYCLES[id]; if (!c) return;
    state.mode = 'cycle'; state.cycle = id;
    if (c.env) {
      const dT = c.env.temp - state.temp; state.temp = c.env.temp; state.humidity = c.env.humidity; state.hvacOn = c.env.hvacOn; state.hvacSet = c.env.hvacSet; if (state.batteryTempMode === 'manual') state.batteryTemp = clamp(state.batteryTemp + dT, -30, 45);
      state.batteryTempMode = 'auto';
    }
    const fam = VL.STD_FAMILIES.find(f => f.id === c.family);
    recompute();
    toast('已载入标准工况：' + c.name + (fam ? ' · ' + fam.envText : ''));
  }
  function renderStdSubs(famId) {
    const fam = VL.STD_FAMILIES.find(f => f.id === famId) || VL.STD_FAMILIES[0];
    const box = $('#stdSubs'); if (!box) return;
    box.innerHTML = '';
    fam.subs.forEach(s => {
      const b = document.createElement('button'); b.className = 'std-sub'; b.dataset.cycle = s.id; b.textContent = s.name;
      b.onclick = () => selectStdCycle(s.id);
      box.appendChild(b);
    });
    const note = $('#stdEnvNote'); if (note) note.textContent = fam.envText;
    stdSubFam = fam.id;
  }

  function buildStaticControls() {
    $$('#modeSeg button').forEach(b => b.onclick = () => { state.mode = b.dataset.mode; recompute(); });
    $$('#styleSeg button').forEach(b => b.onclick = () => { state.style = b.dataset.style; recompute(); });
    $$('#btypeSeg button').forEach(b => b.onclick = () => {
      const a0 = VL.sohAuto(state);
      state.batteryType = b.dataset.btype;
      if (state.sohMode === 'auto') state.sohManual = VL.sohAuto(state);
      else state.sohManual = clamp(state.sohManual + (VL.sohAuto(state) - a0), 50, 100);
      recompute();
    });
    $('#preheatToggle').onclick = () => { state.preheat = !state.preheat; recompute(); };
    $('#hvacToggle').onclick = () => { state.hvacOn = !state.hvacOn; recompute(); };

    // 标准工况 tabs（CLTC 默认 / WLTP / EPA）
    const st = $('#stdTabs'); st.innerHTML = '';
    VL.STD_FAMILIES.forEach(f => {
      const b = document.createElement('button'); b.textContent = f.name; b.dataset.fam = f.id; b.title = f.desc;
      b.onclick = () => selectStdCycle(f.id);
      st.appendChild(b);
    });
    renderStdSubs((VL.CYCLES[state.cycle] && VL.CYCLES[state.cycle].family) || 'cltc');

    // 自定义工况 cards with sparkline
    const cc = $('#cycleChoices'); cc.innerHTML = '';
    VL.CUSTOM_ORDER.forEach(id => {
      const c = VL.CYCLES[id], tr = VL.getTrace(id, 'normal');
      let path = '', N = 90, maxV = 1;
      for (let k = 0; k < N; k++) { const idx = Math.round(k / (N - 1) * (tr.v.length - 1)); if (tr.v[idx] > maxV) maxV = tr.v[idx]; }
      for (let k = 0; k < N; k++) {
        const idx = Math.round(k / (N - 1) * (tr.v.length - 1));
        const x = k / (N - 1) * 120, y = 31 - (tr.v[idx] / maxV) * 28;
        path += (k === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
      }
      const b = document.createElement('button');
      b.className = 'cycle-card'; b.dataset.cycle = id;
      b.innerHTML = '<span class="cc-radio"></span><div class="cc-t">' + c.name + '</div><div class="cc-d">' + c.desc + '</div>' +
        '<div class="cc-spark"><svg viewBox="0 0 120 34" preserveAspectRatio="none"><path d="' + path + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg></div>' +
        '<div class="cc-foot"><span>均速 <b>' + Math.round(tr.avg) + '</b> km/h</span><span>极速 <b>' + Math.round(tr.max) + '</b></span></div>';
      b.onclick = () => { state.cycle = id; state.mode = 'cycle'; recompute(); };
      cc.appendChild(b);
    });

    // tire type seg（轮胎类型）
    const tt = $('#tireTypeSeg'); tt.innerHTML = '';
    Object.keys(VL.TIRES).forEach(id => {
      const t = VL.TIRES[id], b = document.createElement('button'); b.textContent = t.name; b.dataset.tire = id;
      b.onclick = () => { state.tire = id; state.vehicle.crr = t.crr; recompute(); };
      tt.appendChild(b);
    });
    // charge method seg（充电方式损耗）
    const cm = $('#chargeMethodSeg'); cm.innerHTML = '';
    Object.keys(VL.CHARGE_METHODS).forEach(id => {
      const m = VL.CHARGE_METHODS[id], b = document.createElement('button'); b.textContent = m.name; b.dataset.cm = id; b.title = m.sub + ' · 效率 ' + Math.round(m.eff * 100) + '%';
      b.onclick = () => { state.chargeMethod = id; recompute(); };
      cm.appendChild(b);
    });
    // wheel style choices
    const wc = $('#wheelChoices'); wc.innerHTML = '';
    Object.keys(VL.WHEEL_STYLES).forEach(id => {
      const w = VL.WHEEL_STYLES[id], b = document.createElement('button');
      b.className = 'choice'; b.dataset.wheelstyle = id;
      b.innerHTML = '<div class="ch-t">' + w.name + '</div><div class="ch-d">Cd ' + fmtSigned(w.cd, 3) + '</div>';
      b.onclick = () => { state.wheelStyle = id; recompute(); };
      wc.appendChild(b);
    });
    // side steps
    const sc = $('#stepChoices'); sc.innerHTML = '';
    Object.keys(VL.SIDE_STEPS).forEach(id => {
      const s = VL.SIDE_STEPS[id], b = document.createElement('button');
      b.className = 'choice'; b.dataset.sidestep = id;
      b.innerHTML = '<div class="ch-t">' + s.name + '</div><div class="ch-d">' + (s.mass ? '+' + s.mass + 'kg' : '无附加') + '</div>';
      b.onclick = () => { state.sideStep = id; recompute(); };
      sc.appendChild(b);
    });

    // top actions
    $('#btnSave').onclick = saveCurrent;
    $('#btnDockSave').onclick = saveCurrent;
    $('#btnGarageSave').onclick = saveCurrent;
    $('#btnExport').onclick = exportJSON;
    $('#btnExport2').onclick = exportJSON;
    $('#btnExportAll').onclick = exportAll;
    $('#btnImport').onclick = () => $('#fileImport').click();
    $('#btnImport2').onclick = () => $('#fileImport').click();
    $('#fileImport').onchange = importJSON;
    const resetAll = () => {
      state = VL.makeState(state.preset);
      recompute({ fit: true }); renderLibrary(); toast('已恢复当前车型默认设定');
    };
    const resetFirstOpen = () => {
      state = VL.makeState(VL.DEFAULT_ID);
      libGroup = 'hot'; libSeg.hot = 'hot';
      recompute({ fit: true }); renderLibrary(); toast('已恢复首次打开时的默认设定（小米 SU7）');
    };
    $('#btnReset').onclick = resetFirstOpen;
    if ($('#btnReset2')) $('#btnReset2').onclick = resetFirstOpen;
    $('#btnResetModel').onclick = resetAll;
    if ($('#btnFloatReset')) $('#btnFloatReset').onclick = () => { resetAll(); };
    $('#btnResetAll').onclick = () => {
      state.overrides.wb = false; state.overrides.track = false; state.overrides.clearance = false; state.overrides.wheelDia = false; state.overrides.cd = false; state.overrides.area = false;
      recompute(); toast('已恢复自动派生值');
    };
    $('#btnViewReset').onclick = () => { if (VL.Car3D) VL.Car3D.setView('34'); };
    $('#stage').addEventListener('dblclick', () => { if (VL.Car3D) VL.Car3D.setView('34'); });

    // 分享 / 站长留言
    $('#btnShare').onclick = doShare;
    $('#btnFloatShare').onclick = doShare;
    $('#btnMsg').onclick = openMsg;
    $('#msgClose').onclick = closeMsg;
    $('#msgCancel').onclick = closeMsg;
    $('#msgModal').addEventListener('click', e => { if (e.target === $('#msgModal')) closeMsg(); });
    $('#msgSend').onclick = sendMsg;
    if ($('#shareClose')) $('#shareClose').onclick = closeShare;
    if ($('#shareModal')) $('#shareModal').addEventListener('click', e => { if (e.target === $('#shareModal')) closeShare(); });
    $$('#shareModal .share-opt').forEach(b => { b.onclick = () => handleShare(b.dataset.sh); });
    window.addEventListener('scroll', () => { syncFloatButtons(); computeDockMode(); updateLibDock(); }, { passive: true });
    window.addEventListener('resize', () => { syncFloatButtons(); computeDockMode(); updateLibDock(); });
    syncFloatButtons(); computeDockMode(); updateLibDock();

    // quick nav
    $$('.quick-nav button').forEach(b => b.onclick = () => {
      const el = document.getElementById(b.dataset.goto); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // L / W / H pills drag
    $$('.dim-pill').forEach(h => {
      const key = h.dataset.handle;
      h.addEventListener('pointerdown', function (e) {
        e.preventDefault(); e.stopPropagation();
        h.setPointerCapture(e.pointerId); h.classList.add('drag');
        const sx = e.clientX, sy = e.clientY, start = state.vehicle[key];
        const limits = { L: [2.8, 5.8], W: [1.45, 2.2], H: [1.3, 2.1] }[key];
        function mv(ev) {
          const dx = ev.clientX - sx, dy = ev.clientY - sy;
          let nv = key === 'H' ? start - dy * 0.0042 : start + dx * 0.0042;
          nv = clamp(nv, limits[0], limits[1]);
          state.vehicle[key] = parseFloat(nv.toFixed(3));
          recompute();
        }
        function up() { h.classList.remove('drag'); h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); }
        h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      });
    });
  }

  function openShare() {
    const m = $('#shareModal'); if (!m) return;
    const qr = $('#shareQr'); if (qr) { qr.classList.remove('show'); qr.innerHTML = ''; }
    const hint = $('#shareHint'); if (hint) hint.textContent = '选择平台分享，或复制链接发送给好友';
    m.classList.add('show'); m.setAttribute('aria-hidden', 'false');
  }
  function closeShare() { const m = $('#shareModal'); if (!m) return; m.classList.remove('show'); m.setAttribute('aria-hidden', 'true'); }
  function doShare() { openShare(); }
  function fallbackCopy(txt, cb) {
    try { const ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); cb(); }
    catch (e) { toast('复制失败，请手动复制：' + txt); }
  }
  function copyShareLink() {
    const url = location.href, done = () => { toast('链接已复制，可粘贴分享给好友'); const hint = $('#shareHint'); if (hint) hint.textContent = '链接已复制：' + url; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(() => fallbackCopy(url, done));
    else fallbackCopy(url, done);
  }
  function handleShare(kind) {
    const url = location.href, title = 'EVLAB 电耗实验室', desc = '他们都不告诉你的，我来说！— 纯电能耗实时模拟';
    if (kind === 'copy') { copyShareLink(); return; }
    if (kind === 'weibo') { window.open('https://service.weibo.com/share/share.php?url=' + encodeURIComponent(url) + '&title=' + encodeURIComponent(desc + ' · ' + title), '_blank', 'noopener'); return; }
    if (kind === 'qq') { window.open('https://connect.qq.com/widget/shareqq/index.html?url=' + encodeURIComponent(url) + '&title=' + encodeURIComponent(title) + '&summary=' + encodeURIComponent(desc), '_blank', 'noopener'); return; }
    if (kind === 'wechat') {
      const qr = $('#shareQr'), hint = $('#shareHint');
      if (qr) { qr.innerHTML = '<img alt="微信扫码分享" src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=' + encodeURIComponent(url) + '"><span>微信扫一扫打开本页，或点击「复制链接」后在微信中粘贴</span>'; qr.classList.add('show'); }
      if (hint) hint.textContent = '微信扫码打开本页，或复制链接到微信粘贴';
    }
  }
  function openMsg() {
    const m = $('#msgModal'); if (!m) return;
    let saved = 0; try { saved = (JSON.parse(localStorage.getItem('evlab_messages') || '[]') || []).length; } catch (e) { /* ignore */ }
    $('#msgHint').textContent = (saved ? '本机已保存 ' + saved + ' 条留言 · ' : '') + '三项均为必填';
    m.classList.add('show'); m.setAttribute('aria-hidden', 'false');
    setTimeout(() => { const t = $('#msgName'); if (t) t.focus(); }, 60);
  }
  function closeMsg() { const m = $('#msgModal'); if (!m) return; m.classList.remove('show'); m.setAttribute('aria-hidden', 'true'); }
  function sendMsg() {
    const name = ($('#msgName').value || '').trim(), contact = ($('#msgContact').value || '').trim(), text = ($('#msgText').value || '').trim();
    if (!name) { toast('请填写称呼'); const el = $('#msgName'); if (el) el.focus(); return; }
    if (!contact) { toast('请填写微信 / 邮箱'); const el = $('#msgContact'); if (el) el.focus(); return; }
    if (!text) { toast('请填写留言内容'); const el = $('#msgText'); if (el) el.focus(); return; }
    const rec = { at: new Date().toISOString(), name, contact, text };
    try { const arr = JSON.parse(localStorage.getItem('evlab_messages') || '[]'); arr.unshift(rec); localStorage.setItem('evlab_messages', JSON.stringify(arr.slice(0, 50))); } catch (e) { /* ignore */ }
    const btn = $('#msgSend'), oldTxt = btn ? btn.textContent : '留言', hint = $('#msgHint');
    if (btn) { btn.disabled = true; btn.textContent = '发送中…'; }
    if (hint) hint.textContent = '正在发送留言…';
    const finish = (ok, reason) => {
      if (btn) { btn.disabled = false; btn.textContent = oldTxt || '留言'; }
      if (ok) { closeMsg(); toast('留言已发送至站长邮箱'); return; }
      const full = '称呼：' + name + '\n联系方式：' + contact + '\n留言内容：' + text + '\n页面：' + location.href;
      try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(full).catch(() => { }); } catch (e) { /* ignore */ }
      if (hint) hint.textContent = '自动发送失败（' + (reason || '网络受限') + '）：留言已保存到本机并复制到剪贴板，请发送至 zhaoxiwei@sina.com';
      toast('发送失败：留言已复制，请发至 zhaoxiwei@sina.com');
    };
    const ctrl = new AbortController(), timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { } }, 6000);
    fetch('https://formsubmit.co/ajax/f2b3d74c36a4ed9118338bf4bb9e4066', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, signal: ctrl.signal,
      body: JSON.stringify({ name: name, contact: contact, message: text, _subject: 'EVLAB 站长留言 · ' + name, _template: 'table', 页面: location.href, 时间: new Date().toLocaleString('zh-CN') })
    }).then(r => r.json()).then(j => { clearTimeout(timer); finish(!!(j && (j.success === true || j.success === 'true')), '返回异常'); })
      .catch(err => { clearTimeout(timer); finish(false, err && err.name === 'AbortError' ? '请求超时' : '网络受限'); });
  }

  // ---------------- scenarios（图七 暗卡 7 行） ----------------
  function buildScenarios() {
    const row = $('#scenarioRow'); row.innerHTML = ''; scenarioEls = [];
    VL.SCENARIOS.forEach((sc, i) => {
      const b = document.createElement('button'); b.className = 'atlas-row'; b.dataset.sc = sc.id;
      const col = VL.THERMAL_COLORS[sc.thermal] || '#9aa096';
      b.innerHTML = '<span class="ar-idx">' + String(i + 1).padStart(2, '0') + '</span>' +
        '<div class="ar-main"><div class="ar-name"><i style="background:' + col + '"></i>' + sc.name + '</div><div class="ar-sub">' + sc.sub + '</div></div>' +
        '<div class="ar-bar"><i data-bar></i></div>' +
        '<div class="ar-cons"><span data-v>—</span><small>kWh/100km</small></div>' +
        '<div class="ar-range">续航<b data-r>—</b>km</div>';
      b.title = sc.sub;
      b.onclick = () => applyScenario(sc);
      row.appendChild(b); scenarioEls.push({ el: b, sc: sc, v: $('[data-v]', b), r: $('[data-r]', b), bar: $('[data-bar]', b) });
    });
  }
  function isScenarioActive(sc) {
    return state.mode === 'cycle' && state.cycle === sc.cycle && state.temp === sc.temp && state.humidity === sc.humidity &&
      state.altitude === sc.altitude && state.wind === sc.wind && state.slope === sc.slope && state.payload === sc.payload &&
      state.style === 'normal' && state.hvacSet === 22 && state.hvacOn === true && state.batteryTempMode === 'auto' && !state.preheat;
  }
  function applyScenario(sc) {
    state.mode = 'cycle'; state.cycle = sc.cycle; state.temp = sc.temp; state.humidity = sc.humidity; state.altitude = sc.altitude;
    state.wind = sc.wind; state.slope = sc.slope; state.payload = sc.payload; state.style = 'normal';
    state.hvacSet = 22; state.hvacOn = true; state.batteryTempMode = 'auto'; state.preheat = false;
    recompute();
    toast('已载入场景：' + sc.name + '（' + sc.sub + '）');
  }
  function updateAtlas() {
    const vals = [];
    scenarioEls.forEach(o => { const r = VL.scenarioResult(state, specs, o.sc); vals.push(r); });
    let mx = 1; vals.forEach(r => { if (r.cons > mx) mx = r.cons; });
    scenarioEls.forEach((o, i) => {
      const r = vals[i];
      o.v.textContent = r.cons.toFixed(1);
      o.r.textContent = Math.round(r.range);
      if (o.bar) o.bar.style.width = clamp(r.cons / mx * 100, 8, 100).toFixed(1) + '%';
      o.el.classList.toggle('on', isScenarioActive(o.sc));
    });
  }

  // ---------------- header / panels ----------------
  function updateHeader() {
    const r = current.res, p = presetOf();
    const isSteady = state.mode === 'steady';
    const modeLabel = isSteady ? '定速 ' + state.speed + ' km/h' : VL.CYCLES[state.cycle].name;
    const cm = VL.CHARGE_METHODS[state.chargeMethod] || VL.CHARGE_METHODS.home;
    $('#heroCons').textContent = r.cons.toFixed(1);
    $('#heroSub').textContent = p.name + ' · ' + modeLabel + ' · ' + state.temp + '°C';
    $('#resCtx').textContent = p.name + ' · ' + modeLabel + ' · ' + state.temp + '°C / ' + state.humidity + '% / ' + state.altitude + 'm';
    $('#resCons').textContent = r.cons.toFixed(1);
    $('#resRange').textContent = Math.round(r.range);
    $('#resCost').textContent = r.cost100.toFixed(1);
    $('#resConsSub').textContent = modeLabel + ' · 均速 ' + r.avgSpeed.toFixed(0) + ' km/h';
    $('#resRangeSub').textContent = '可用 ' + r.usable.toFixed(1) + ' kWh · ' + state.temp + '°C / ' + state.humidity + '% / ' + state.altitude + 'm';
    $('#resCostSub').textContent = '¥' + state.price.toFixed(2) + '/kWh · ' + cm.name + ' η ' + Math.round(cm.eff * 100) + '% · 每公里 ¥' + r.costKm.toFixed(3);
    $('#scMode').textContent = modeLabel;
    $('#scCons').textContent = r.cons.toFixed(1);
    $('#scRange').textContent = Math.round(r.range);
    $('#scMeta').textContent = 'Cd ' + specs.cd.toFixed(3) + ' · A ' + specs.area.toFixed(2) + ' m² · ' + fmtInt(specs.curbMass) + ' kg';
    $('#dockCons').textContent = r.cons.toFixed(1);
    $('#dockRange').textContent = Math.round(r.range);
    $('#stRho').textContent = r.rho.toFixed(2);
    $('#stHvac').textContent = r.hvacKW.toFixed(2);
    $('#flowCons').textContent = r.cons.toFixed(1);
    $('#traceCard').classList.toggle('steady', isSteady);
    if (isSteady) {
      $('#traceEn').textContent = 'SPEED → CONSUMPTION';
      $('#traceTitle').textContent = '速度—电耗曲线';
      $('#traceChip').textContent = '定速 ' + state.speed + ' km/h';
      $('#tracePlayTag').textContent = '实时响应';
      $('#liveLabel').textContent = '设定车速';
      $('#liveSpeedBig').textContent = state.speed;
      const n = r.instPower.length, pw = Math.max(0, r.instPower[n - 1]);
      const aeroPct = r.posTotal > 0.01 ? r.comp.aero / r.posTotal * 100 : 0;
      $('#stL1').textContent = '设定车速'; $('#stV1').textContent = state.speed; $('#stU1').textContent = 'km/h';
      $('#stL2').textContent = '瞬时功率'; $('#stV2').textContent = pw.toFixed(1); $('#stU2').textContent = 'kW';
      $('#stL3').textContent = '风阻占比'; $('#stV3').textContent = aeroPct.toFixed(0); $('#stU3').textContent = '%';
      $('#stL4').textContent = '等速续航'; $('#stV4').textContent = Math.round(r.range); $('#stU4').textContent = 'km';
    } else {
      $('#traceEn').textContent = 'SPEED TRACE';
      $('#traceTitle').textContent = '工况速度曲线';
      $('#traceChip').textContent = VL.CYCLES[state.cycle].name;
      $('#tracePlayTag').textContent = '×8 时移';
      $('#liveLabel').textContent = '实时车速';
      $('#stL1').textContent = '时长'; $('#stV1').textContent = fmtDur(r.dur); $('#stU1').textContent = '';
      $('#stL2').textContent = '均速'; $('#stV2').textContent = r.avgSpeed.toFixed(1); $('#stU2').textContent = 'km/h';
      $('#stL3').textContent = '极速'; $('#stV3').textContent = r.maxSpeed.toFixed(1); $('#stU3').textContent = 'km/h';
      $('#stL4').textContent = '里程'; $('#stV4').textContent = r.distKm.toFixed(1); $('#stU4').textContent = 'km';
    }
    $('#flowNote').textContent = '轮端净需求拆分；驱动效率 ' + (r.etaDrive * 100).toFixed(1) + '%，制动回收效率 ' + (r.etaRegen * 100).toFixed(0) + '%（随电池温度变化）· 内阻损耗 = I²R(Tb) 热损耗，低温内阻升高时计入电耗；低温最大可用电量下降只影响续航，不计入电耗（温度回升后可恢复）' + (r.comp.accel < -0.02 ? ' · 加速 / 爬坡为负值表示下坡势能收益' : '') + (state.mode === 'steady' && Math.abs(state.slope) < 0.05 ? ' · 定速巡航速度不变、加速度为 0，故无加速能耗；设置坡度后计入爬坡能耗' : '');
    updateDimsLabels();
  }

  function updateBatteryPanel() {
    const r = current.res;
    const setSeg = (sel, attr, val) => $$(sel + ' button').forEach(b => b.classList.toggle('on', b.dataset[attr] === val));
    setSeg('#btypeSeg', 'btype', state.batteryType);
    setSeg('#tireTypeSeg', 'tire', state.tire);
    setSeg('#chargeMethodSeg', 'cm', state.chargeMethod);
    $('#btypeFoot').innerHTML = (state.batteryType === 'lfp'
      ? '<b>LFP：</b>基准可用 100%、耐高温、低温衰减与回收受限更明显'
      : '<b>NMC：</b>基准可用 100%、低温保持率更好、高温衰减略高') + '；低温容量下降只影响可用电量，内阻热损耗计入电耗';
    $('#tireTypeNow').textContent = specs.tireSpec + ' · ' + VL.TIRES[state.tire].name + ' · 基准 Crr ' + VL.TIRES[state.tire].crr.toFixed(4);
    const cm = VL.CHARGE_METHODS[state.chargeMethod] || VL.CHARGE_METHODS.home;
    $('#chargeMethodNow').textContent = cm.name + ' ' + cm.sub + ' · 充电效率 η ' + Math.round(cm.eff * 100) + '% · 含损耗百公里电费 ¥' + r.cost100.toFixed(2);

    const pb = $('#preheatCard'), pn = $('#preheatNote'), ps = $('#preheatState');
    pb.classList.toggle('on', state.preheat);
    $('#preheatToggle').classList.toggle('on', state.preheat);
    $('#preheatToggle').setAttribute('aria-checked', state.preheat ? 'true' : 'false');
    ps.classList.toggle('on', state.preheat);
    ps.innerHTML = state.preheat ? '<b>已开启</b>' : '已关闭';
    const ti = VL.batteryThermalInfo(state.vehicle.battery, state.batteryType || 'lfp'), Cb = ti.kWhPerK, t0 = r.batteryTempStart;
    const heatInfo = '电池包约 ' + Math.round(ti.massKg) + ' kg · 比热 ' + ti.cp.toFixed(2) + ' kJ/(kg·K) · 热容 ' + Cb.toFixed(3) + ' kWh/K';
    const maxE = VL.HEATER_POWER * VL.HEATER_MAX_SEC / 3600, maxRise = maxE / Cb;
    const tFull = (VL.HEATER_TARGET - t0) * Cb / VL.HEATER_POWER * 3600;
    const foldTxt = r.heaterEnergy > 0.005 && r.distKm > 0 ? ' · 已计入百公里电耗（按本次工况里程 ' + r.distKm.toFixed(1) + ' km 折合 +' + (r.heaterEnergy / r.distKm * 100).toFixed(1) + ' kWh/100km）' : '';
    if (state.preheat) {
      if (t0 >= VL.HEATER_TARGET) pn.innerHTML = '电池 ' + t0.toFixed(0) + '°C 已达 25°C 目标，<b>预热器不启动</b>，不额外耗电。' + heatInfo;
      else if (r.preheatReachSec >= 0) {
        pn.innerHTML = '已开启 · 2.0 kW 加热 · 预热第 <b>' + fmtHMS3(r.preheatReachSec) + '</b> 达到 25°C 后停止 · 预热耗电 <b>' + r.heaterEnergy.toFixed(2) + ' kWh</b> · 电池 <b>' + t0.toFixed(0) + '°C → 25°C</b> · ' + heatInfo + ' · 可用电量 <b>' + r.usablePctStart.toFixed(0) + '% → 100%</b>（行程平均 ' + r.usablePctAvg.toFixed(0) + '%）' + foldTxt;
      } else {
        pn.innerHTML = '已开启 · 2.0 kW 加热 · 30 分钟上限 · 预热耗电 <b>' + r.heaterEnergy.toFixed(2) + ' kWh</b> · 电池 <b>' + t0.toFixed(0) + '°C → ' + r.batteryTempEnd.toFixed(1) + '°C</b>（2 kW×30 分钟最多升温 ' + maxRise.toFixed(1) + '°C；升至 25°C 理论需 ' + fmtHMS3(tFull) + '）· ' + heatInfo + ' · 可用电量 <b>' + r.usablePctStart.toFixed(0) + '% → ' + r.usablePctEnd.toFixed(0) + '%</b>（行程平均 ' + r.usablePctAvg.toFixed(0) + '%）' + foldTxt;
      }
    } else if (t0 < VL.HEATER_TARGET) {
      pn.innerHTML = '关闭中 · 若开启：2.0 kW 加热 30 分钟耗电 ' + maxE.toFixed(2) + ' kWh，约升温 ' + maxRise.toFixed(1) + '°C（' + t0.toFixed(0) + '°C → ' + (t0 + maxRise).toFixed(1) + '°C，未达 25°C 则 30 分钟后停止；升至 25°C 理论需 ' + fmtHMS3(tFull) + '）· ' + heatInfo + ' · 本次行程电池约 ' + t0.toFixed(0) + ' → ' + r.batteryTempEnd.toFixed(0) + '°C，可用电量 ' + r.usablePctStart.toFixed(0) + '% → ' + r.usablePctEnd.toFixed(0) + '%（行程平均 ' + r.usablePctAvg.toFixed(0) + '%）';
    } else pn.innerHTML = '当前电池 ' + t0.toFixed(0) + '°C 已高于 25°C，无需预热。' + heatInfo;

    const usablePct = r.usable / state.vehicle.battery * 100;
    $('#batterySummary').innerHTML =
      '电池 <b>' + state.vehicle.battery.toFixed(1) + ' kWh</b> · ' + VL.BATTERY_NAMES[state.batteryType] +
      ' · 电池温度 <b>' + r.batteryTempStart.toFixed(0) + '°C → ' + r.batteryTempEnd.toFixed(0) + '°C</b>' +
      ' · 可用电量（按温度曲线逐秒积分）<span class="hl"><b>' + r.usable.toFixed(1) + ' kWh（行程平均 ' + usablePct.toFixed(0) + '% · 起 ' + r.usablePctStart.toFixed(0) + '% → 末 ' + r.usablePctEnd.toFixed(0) + '%）</b></span>' +
      ' · SOH <b>' + r.soh.toFixed(0) + '%</b>' +
      ' · 实际滚阻 <b>' + specs.crrEff.toFixed(4) + '</b>（胎压 ' + specs.tirePressure.toFixed(1) + ' bar，系数 ×' + specs.pressureFactor.toFixed(3) + '）' +
      ' · 电价 <b>' + state.price.toFixed(2) + ' 元/kWh</b>';
  }

  const COMP_COLORS = { aero: '#1b1e1a', roll: '#c9bfa8', accel: '#f0a23a', aux: '#f26a3a', preheat: '#b23a48', drive: '#5a6b7d', ohmic: '#8a5a9e' };
  const COMP_NAMES = { aero: '空气阻力', roll: '滚动阻力', accel: '加速 / 爬坡', aux: '空调与电器', preheat: '电池预热', drive: '驱动损耗', ohmic: '内阻损耗' };
  const COMP_ICONS = {
    aero: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9h4.5a2.2 2.2 0 1 0-2-3"/><path d="M1.5 12h5.5M4 6h2.5"/><path d="M7.5 14.5h7.5l2.2-2.6V9.6h-3.2"/><circle cx="9.6" cy="15.2" r="1.3"/><circle cx="14.3" cy="15.2" r="1.3"/></svg>',
    roll: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="11" cy="10" r="5.2"/><circle cx="11" cy="10" r="1.9"/><path d="M11 4.8v2M11 13.2v2M5.8 10h2M14.2 10h2"/><path d="M2 6.5h2.4M1.4 10h2.8M2 13.5h2.4"/></svg>',
    accel: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 16.5h16"/><path d="M3 16.5L15.5 5"/><path d="M11 5h4.5v4.5"/><path d="M3.5 12.5h4"/></svg>',
    aux: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M10 2.2v15.6M2.6 6.2l14.8 7.6M17.4 6.2L2.6 13.8"/><path d="M7.8 3.4L10 5.6l2.2-2.2M7.8 16.6L10 14.4l2.2 2.2"/></svg>',
    preheat: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 13V7.5A2 2 0 0 1 6.5 5.5h7a2 2 0 0 1 2 2V13"/><path d="M2 16h16M7 13v3M13 13v3"/><path d="M8 8.2c0 .9.7 1.1.7 1.9M11.3 8.2c0 .9.7 1.1.7 1.9"/></svg>',
    drive: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="10" cy="10" r="3"/><path d="M10 2.2v2.4M10 15.4v2.4M2.2 10h2.4M15.4 10h2.4M4.5 4.5l1.7 1.7M13.8 13.8l1.7 1.7M15.5 4.5l-1.7 1.7M6.2 13.8l-1.7 1.7"/></svg>',
    ohmic: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9.5h2.8l1.1-2.5 2 5 2-7 2 8.4 1.5-3.9h4.6"/><path d="M4.5 16.4c1.1-.9 2.2-.9 3.3 0s2.2.9 3.3 0 2.2-.9 3.3 0 2.2.9 3.3 0"/></svg>'
  };
  const REGEN_ICON = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.4" y="6" width="12.2" height="8" rx="1.6"/><path d="M17 8.6v2.8"/><path d="M7.2 10.6l2.6-2.6v5.2l2.6-2.6"/><path d="M4.8 10h1.8"/></svg>';
  function updateDrivePanel() {
    const r = current.res;
    const setSeg = (sel, attr, val) => $$(sel + ' button').forEach(b => b.classList.toggle('on', b.dataset[attr] === val));
    setSeg('#modeSeg', 'mode', state.mode);
    setSeg('#styleSeg', 'style', state.style);
    const cdef = VL.CYCLES[state.cycle];
    const famId = cdef && cdef.family ? cdef.family : null;
    if (famId && famId !== stdSubFam) renderStdSubs(famId);
    $$('#stdTabs button').forEach(b => b.classList.toggle('on', b.dataset.fam === famId));
    $$('#stdSubs button').forEach(b => b.classList.toggle('on', b.dataset.cycle === state.cycle));
    $$('#cycleChoices button').forEach(b => b.classList.toggle('on', b.dataset.cycle === state.cycle));
    $('#cycleBox').style.display = state.mode === 'cycle' ? '' : 'none';
    $('#steadyBox').style.display = state.mode === 'steady' ? '' : 'none';
    $('#hvacToggle').classList.toggle('on', state.hvacOn);

    // energy flow
    const c = r.comp, pos = Math.max(0.01, r.posTotal), order = ['aero', 'roll', 'accel', 'aux', 'preheat', 'drive', 'ohmic'];
    const bar = $('#compBar'); bar.innerHTML = '';
    order.forEach(k => {
      const v = Math.max(0, c[k]); if (v < 0.02) return;
      const d = document.createElement('div'); d.className = 'comp-seg';
      d.style.background = COMP_COLORS[k]; d.style.flexGrow = String(v / pos); d.style.flexBasis = '0';
      bar.appendChild(d);
    });
    const regenPct = r.regenAbs / (pos + r.regenAbs) * 100;
    $('#regenFill').style.width = clamp(regenPct * 1.6, 0, 100).toFixed(0) + '%';
    $('#regenVal').textContent = '-' + r.regenAbs.toFixed(1);
    const lg = $('#compLegend'); lg.innerHTML = '';
    order.forEach(k => {
      const v = c[k]; if (Math.abs(v) < 0.02) return;
      const row = document.createElement('div'); row.className = 'flow-row';
      const nm = (k === 'accel' && v < -0.02) ? '加速 / 爬坡（下坡收益）' : COMP_NAMES[k];
      const pct = pos > 1 ? (Math.round(v / pos * 100) + '%') : (v < -0.02 ? '收益' : '—');
      row.innerHTML = '<i class="fr-ico" style="color:' + COMP_COLORS[k] + '">' + COMP_ICONS[k] + '</i><span class="fr-name">' + nm + '</span><b class="fr-val">' + v.toFixed(1) + '</b><span class="fr-pct">' + pct + '</span>';
      lg.appendChild(row);
    });
    const rrow = document.createElement('div'); rrow.className = 'flow-row';
    const rpct = pos > 1 ? ('-' + Math.round(r.regenAbs / pos * 100) + '%') : '—';
    rrow.innerHTML = '<i class="fr-ico" style="color:#9ec92a">' + REGEN_ICON + '</i><span class="fr-name">制动回收</span><b class="fr-val">-' + r.regenAbs.toFixed(1) + '</b><span class="fr-pct">' + rpct + '</span>';
    lg.appendChild(rrow);
  }

  function updateWheelPanel() {
    $$('#wheelChoices button').forEach(b => b.classList.toggle('on', b.dataset.wheelstyle === state.wheelStyle));
    $$('#stepChoices button').forEach(b => b.classList.toggle('on', b.dataset.sidestep === state.sideStep));
    $('#wheelFoot').innerHTML = '低风阻：Cd −0.005、滚阻 ×0.985<br>多幅：Cd +0.004、滚阻 ×1.008<br>当前 <b>' + VL.WHEEL_STYLES[state.wheelStyle].name + '</b>';
    $('#stepFoot').innerHTML = '固定：+18 kg、Cd +0.010；电动：+28 kg、Cd +0.003（可收回）<br>当前 <b>' + VL.SIDE_STEPS[state.sideStep].name + '</b>';
    if ($('#extraFoot')) {
      const exOn = ['roofRails', 'rearBox', 'rugged'].filter(k => state.extras[k]).map(k => k === 'roofRails' ? '行李架' : k === 'rearBox' ? '外挂盒' : '越野包围');
      $('#extraFoot').innerHTML = '车顶行李架 Cd +0.010 / +12 kg · 尾部外挂盒 Cd +0.016 / +25 kg · 越野包围 Cd +0.012 / +80 kg<br>当前 <b>' + (exOn.length ? exOn.join('、') : '未选装') + '</b> · 相对默认 Cd <b>+' + (specs.extrasCd || 0).toFixed(3) + '</b> / <b>+' + (specs.extrasMass || 0) + ' kg</b>';
    }
    $('#aeroDerived').innerHTML =
      '<div class="sub-label">选装派生汇总 <em>DERIVED</em></div>' +
      '<div class="kv-line"><span>最终风阻系数 Cd</span><b class="hl">' + specs.cd.toFixed(3) + '</b></div>' +
      '<div class="kv-line"><span>基础 ' + specs.cdBase.toFixed(3) + ' · 轮毂 ' + fmtSigned(specs.wheelCd, 3) + ' · 踏板 ' + fmtSigned(specs.stepCd, 3) + '</span><b>CdA ' + specs.cdA.toFixed(3) + ' m²</b></div>' +
      '<div class="kv-line"><span>实际滚阻系数（胎压 × 轮毂）</span><b>' + specs.crrEff.toFixed(4) + '</b></div>' +
      '<div class="kv-line"><span>整备质量（含踏板 +' + (specs.stepMass || 0) + ' / 外饰 +' + (specs.extrasMass || 0) + ' kg）</span><b>' + specs.curbMass + ' kg</b></div>' +
      '<div class="kv-line"><span>外饰套件风阻（相对默认，行李架 / 外挂盒 / 越野包围）</span><b>Cd ' + fmtSigned(specs.extrasCd || 0, 3) + '</b></div>' +
      '<div class="kv-line"><span>轮胎规格 · 类型 · 建议胎压</span><b>' + specs.tireSpec + ' · ' + VL.TIRES[state.tire].name + ' · ' + specs.recPressure.toFixed(1) + ' bar</b></div>' +
      '<div class="kv-line"><span>迎风面积 · 轮毂尺寸</span><b>' + specs.area.toFixed(2) + ' m² · ' + specs.rimSize + ' 英寸</b></div>';
  }

  function refreshChips() {
    const st = state.shape.style;
    $$('#styleChoices button').forEach(b => b.classList.toggle('on', b.dataset.styleId === st));
    $$('#extraChips .t-chip').forEach(b => b.classList.toggle('on', !!state.extras[b.dataset.extra]));
    $$('#paintDots .pdot').forEach(b => b.classList.toggle('on', b.dataset.paint === state.paint));
    const pt = VL.PAINT_MAP[state.paint] || VL.PAINTS[0];
    $('#paintNow').innerHTML = '当前车漆：<b>' + pt.name + '</b> · 金属漆面实时渲染';
    const p = presetOf();
    $('#specNote').innerHTML = '带「自动」标签的数值由外型、电池与车漆/套件实时派生；直接输入或点击 − / + 即可改为「手动」锁定，点击 ↺ 可恢复自动。↺ 全部恢复自动派生可一次清除全部手动覆盖。当前车型：' + p.name + (p.estimated ? '（部分参数为同级估算）' : '（公开参数校准）');
  }

  function updateAdvisor() {
    const tips = VL.buildAdvisor(state, specs, current);
    $('#advisorList').innerHTML = tips.map((t, i) => '<div class="ac-item"><h5><i>' + String(i + 1).padStart(2, '0') + '</i>' + t.t + '</h5><p>' + t.d + '</p></div>').join('');
  }

  // ---------------- stage & dims ----------------
  function initStage() {
    const cv = $('#stage'); if (!cv || !VL.Car3D) return;
    stageReady = VL.Car3D.init(cv, { onFrame: function (box) { lastBox = box; positionDims(box); } });
    if (stageReady) {
      const p = presetOf();
      VL.Car3D.setModel({ name: (p && p.name) || '', cat: (p && p.cat) || '', segment: (p && p.segment) || '', specs: specs, paint: state.paint, wheelStyle: state.wheelStyle, sideStep: state.sideStep, extras: state.extras, shape: state.shape, fit: true });
      VL.Car3D.setSpeed(0);
    }
  }
  function updateStage(fit) {
    if (!stageReady) return;
    const p = presetOf();
    VL.Car3D.setModel({ name: (p && p.name) || '', cat: (p && p.cat) || '', segment: (p && p.segment) || '', specs: specs, paint: state.paint, wheelStyle: state.wheelStyle, sideStep: state.sideStep, extras: state.extras, shape: state.shape, fit: !!fit });
  }
  function updateDimsLabels() {
    if (!specs) return;
    [['handleL', 'L'], ['handleW', 'W'], ['handleH', 'H']].forEach(([id, k]) => {
      const el = document.getElementById(id); if (!el) return;
      const mm = Math.round(specs[k] * 1000), val = el.querySelector('.h-val');
      if (val) val.textContent = fmtInt(mm);
      el.setAttribute('aria-valuenow', mm);
    });
  }
  function positionDims(box) {
    if (!box || !box.box || !$('#pillH')) return;
    const w = box.w, h = box.h, B = box.box;
    if (B.x1 <= B.x0) return;
    const ph = $('#pillH'), pw = $('#pillW'), pl = $('#pillL'), wb = $('#wbLabel');
    ph.style.left = (w < 600 ? clamp((B.x0 + B.x1) / 2, w * 0.58, w - 56) : clamp((B.x0 + B.x1) / 2, 70, w - 70)) + 'px';
    ph.style.top = clamp(B.y0 - 22, 54, h - 30) + 'px';
    pw.style.left = clamp(B.x0 - 6, 62, w - 62) + 'px';
    pw.style.top = clamp((B.y0 + B.y1) / 2, 60, h - 60) + 'px';
    pl.style.left = clamp(B.x1 + 6, 62, w - 62) + 'px';
    pl.style.top = clamp(B.y1 - 18, 60, h - 60) + 'px';
    wb.style.left = clamp((B.x0 + B.x1) / 2, 70, w - 70) + 'px';
    wb.style.top = clamp(B.y1 + 20, 60, h - 26) + 'px';
  }

  // ---------------- charts ----------------
  function prepTrace() {
    const tr = current.trace, N = 280, v = [];
    let maxV = 1;
    for (let k = 0; k < N; k++) {
      const idx = Math.round(k / (N - 1) * (tr.v.length - 1));
      v.push(tr.v[idx]); if (tr.v[idx] > maxV) maxV = tr.v[idx];
    }
    traceData = { v: v, maxV: Math.max(40, Math.ceil(maxV / 20) * 20), dur: tr.dur };
  }
  function prepSweep() {
    sweepPts = [];
    for (let sp = 20; sp <= 180; sp += 5) {
      const r = VL.simulateSteady(state, specs, sp);
      sweepPts.push({ sp: sp, cons: r.cons });
    }
  }
  function sizeCharts() {
    const tc = $('#traceChart');
    chartDpr = Math.min(window.devicePixelRatio || 1, 2);
    if (tc) {
      const r = tc.getBoundingClientRect();
      if (r.width > 10) {
        traceCssW = r.width; traceCssH = r.height;
        const w = Math.round(r.width * chartDpr), h = Math.round(r.height * chartDpr);
        if (tc.width !== w || tc.height !== h) { tc.width = w; tc.height = h; }
      }
    }
  }
  function drawTrace() {
    const cv = $('#traceChart'); if (!cv || !traceData) return;
    if (state.mode === 'steady') { drawSteadyChart(); return; }
    const ctx = cv.getContext('2d'); const w = traceCssW, h = traceCssH;
    if (w < 20 || cv.width < 10) return;
    ctx.setTransform(chartDpr, 0, 0, chartDpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const padL = 2, padR = 4, padT = 12, padB = 16, iw = w - padL - padR, ih = h - padT - padB;
    // dashed grid
    ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
    for (let k = 0; k <= 2; k++) { const y = padT + ih * k / 2; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); }
    ctx.setLineDash([]);
    const v = traceData.v, N = v.length, maxV = traceData.maxV;
    const X = i => padL + i / (N - 1) * iw, Y = val => padT + ih - Math.min(1, val / maxV) * ih;
    // fill
    ctx.beginPath(); ctx.moveTo(X(0), padT + ih);
    for (let i = 0; i < N; i++) ctx.lineTo(X(i), Y(v[i]));
    ctx.lineTo(X(N - 1), padT + ih); ctx.closePath();
    const g = ctx.createLinearGradient(0, padT, 0, padT + ih);
    g.addColorStop(0, 'rgba(214,255,79,.26)'); g.addColorStop(1, 'rgba(214,255,79,.01)');
    ctx.fillStyle = g; ctx.fill();
    // line
    ctx.beginPath();
    for (let i = 0; i < N; i++) { const x = X(i), y = Y(v[i]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    ctx.strokeStyle = '#d6ff4f'; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
    // baseline
    ctx.strokeStyle = 'rgba(255,255,255,.14)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(padL, padT + ih); ctx.lineTo(w - padR, padT + ih); ctx.stroke();
    // playhead
    const pi = clamp(Math.round(playT * (N - 1)), 0, N - 1), px = X(pi), py = Y(v[pi]);
    ctx.strokeStyle = 'rgba(255,255,255,.32)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, padT - 4); ctx.lineTo(px, padT + ih); ctx.stroke();
    ctx.save(); ctx.shadowColor = 'rgba(214,255,79,.9)'; ctx.shadowBlur = 10;
    ctx.fillStyle = '#d6ff4f'; ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // tiny axis labels
    ctx.font = '8px "IBM Plex Mono", monospace'; ctx.fillStyle = 'rgba(255,255,255,.34)';
    ctx.textAlign = 'left'; ctx.fillText('0', padL, h - 4);
    ctx.textAlign = 'right'; ctx.fillText(traceData.maxV + ' km/h', w - padR, h - 4);
  }
  // 图六：定速巡航时右侧显示「速度—电耗曲线」（U 形），替代平直的速度曲线
  function drawSteadyChart() {
    const cv = $('#traceChart'); if (!cv || !sweepPts.length) return;
    const ctx = cv.getContext('2d'); const w = traceCssW, h = traceCssH;
    if (w < 20 || cv.width < 10) return;
    ctx.setTransform(chartDpr, 0, 0, chartDpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const padL = 4, padR = 10, padT = 16, padB = 20, iw = w - padL - padR, ih = h - padT - padB;
    let mn = 1e9, mx = -1e9; sweepPts.forEach(p => { if (p.cons < mn) mn = p.cons; if (p.cons > mx) mx = p.cons; });
    const curC = current ? current.res.cons : mn;
    if (curC < mn) mn = curC; if (curC > mx) mx = curC;
    const y0 = Math.max(0, mn - 1.5), y1 = mx + 1.5, rng = Math.max(1, y1 - y0);
    const X = sp => padL + (sp - 20) / 160 * iw, Y = c => padT + ih - (clamp(c, y0, y1) - y0) / rng * ih;
    ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
    for (let k = 0; k <= 2; k++) { const y = padT + ih * k / 2; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); }
    ctx.setLineDash([]);
    // fill + line
    ctx.beginPath();
    sweepPts.forEach((p, i) => { const x = X(p.sp), y = Y(p.cons); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.lineTo(X(180), padT + ih); ctx.lineTo(X(20), padT + ih); ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + ih);
    grad.addColorStop(0, 'rgba(214,255,79,.22)'); grad.addColorStop(1, 'rgba(214,255,79,.01)');
    ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath();
    sweepPts.forEach((p, i) => { const x = X(p.sp), y = Y(p.cons); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.strokeStyle = '#d6ff4f'; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
    // current marker
    const cx = X(clamp(state.speed, 20, 180)), cy = Y(curC);
    ctx.strokeStyle = 'rgba(255,255,255,.34)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(cx, padT - 4); ctx.lineTo(cx, padT + ih); ctx.stroke(); ctx.setLineDash([]);
    ctx.save(); ctx.shadowColor = 'rgba(214,255,79,.9)'; ctx.shadowBlur = 12;
    ctx.fillStyle = '#d6ff4f'; ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#d6ff4f'; ctx.beginPath(); ctx.arc(cx, cy, 1.8, 0, Math.PI * 2); ctx.fillStyle = '#0f1512'; ctx.fill();
    // labels
    ctx.font = '8px "IBM Plex Mono", monospace'; ctx.fillStyle = 'rgba(255,255,255,.36)'; ctx.textAlign = 'center';
    [20, 60, 100, 140, 180].forEach(sp => ctx.fillText(String(sp), X(sp), h - 5));
    ctx.textAlign = cx > w - 88 ? 'right' : 'left';
    ctx.fillStyle = 'rgba(214,255,79,.92)';
    const lx = clamp(cx + (cx > w - 88 ? -8 : 8), padL + 2, w - padR - 2);
    ctx.fillText(curC.toFixed(1) + ' kWh/100km', lx, clamp(cy - 10, padT + 2, padT + ih - 6));
  }

  // ---------------- live playback (随速动态显示) ----------------
  function tick(ts) {
    requestAnimationFrame(tick);
    if (document.hidden || !current) return;
    const dt = Math.min(0.06, (ts - lastTs) / 1000 || 0.016); lastTs = ts;
    const r = current.res;
    const pb = VL.TripPlayback, dockEl = $('#dock');
    const tripShow = dockMode === 'trip' && pb && (pb.active || pb.hold);
    if (tripShow) {
      liveSpeed = pb.speed || 0; livePower = pb.power || 0;
      if (stageReady && Math.abs(liveSpeed - lastStageSpeed) > 0.08) { lastStageSpeed = liveSpeed; VL.Car3D.setSpeed(liveSpeed); }
      lastLiveKey = 'pb';
      if (dockEl) dockEl.classList.add('show-scrub');
      const scrub = $('#dockScrub');
      if (scrub && document.activeElement !== scrub && pb.active && !pb.paused) {
        scrub.value = Math.round((pb.progress || 0) * 1000);
        scrub.style.setProperty('--p', ((pb.progress || 0) * 100).toFixed(1) + '%');
      }
      if (ts - lastDockTs > 90) {
        lastDockTs = ts;
        $('#dockCons').textContent = (pb.cons || 0).toFixed(1);
        $('#dockRange').textContent = Math.max(0, Math.round(pb.range || 0));
        $('#dockSpeed').textContent = Math.round(liveSpeed);
        $('#dockPower').textContent = (livePower || 0).toFixed(1);
      }
      return;
    } else if (lastLiveKey.indexOf('pb') === 0) {
      lastLiveKey = '';
      if (dockEl) dockEl.classList.remove('show-scrub');
    }
    // 不在「工况速度曲线」或「行程规划」区域：工具条保持初始状态（最大续航、车速 0、瞬时功率 0）
    if (dockMode !== 'lab') {
      if (lastLiveKey !== 'idle') {
        lastLiveKey = 'idle';
        $('#dockCons').textContent = r.cons.toFixed(1);
        $('#dockRange').textContent = Math.round(r.range);
        $('#dockSpeed').textContent = '0';
        $('#dockPower').textContent = '0.0';
        const scs = $('#scSpeed'); if (scs) scs.textContent = '0';
        const scp = $('#scPower'); if (scp) scp.textContent = '0.0';
        const lsb = $('#liveSpeedBig'); if (lsb) lsb.textContent = '0';
      }
      if (stageReady && lastStageSpeed > 0.08) { lastStageSpeed = 0; VL.Car3D.setSpeed(0); }
      return;
    }
    if (state.mode === 'cycle') {
      playT = (playT + dt / 12.5) % 1;
      const n = r.instPower.length, idx = Math.min(n - 1, Math.floor(playT * (n - 1)));
      liveIdx = idx;
      liveSpeed = current.trace.v[idx];
      livePower = Math.max(0, r.instPower[idx]);
    } else {
      const n = r.instPower.length; liveIdx = n - 1;
      playT = 0.62;
      liveSpeed = state.speed;
      livePower = Math.max(0, r.instPower[n - 1]);
    }
    if (stageReady && Math.abs(liveSpeed - lastStageSpeed) > 0.08) { lastStageSpeed = liveSpeed; VL.Car3D.setSpeed(liveSpeed); }
    const sp = Math.round(liveSpeed), pw = livePower.toFixed(1);
    const key = sp + '|' + pw;
    if (key !== lastLiveKey && (ts - lastDockTs) > 95) {
      lastDockTs = ts; lastLiveKey = key;
      $('#dockCons').textContent = r.cons.toFixed(1);
      $('#dockRange').textContent = Math.round(r.range);
      $('#dockSpeed').textContent = sp;
      $('#dockPower').textContent = pw;
      $('#scSpeed').textContent = sp;
      $('#scPower').textContent = pw;
      $('#liveSpeedBig').textContent = sp;
    }
    drawTrace();
  }

  // ---------------- garage / import / export（图九 暗卡） ----------------
  function modeLabelOf(st) {
    return st.mode === 'steady' ? '定速 ' + st.speed + ' km/h' : VL.CYCLES[st.cycle].name;
  }
  function saveCurrent() {
    const p = presetOf();
    const modeTxt = state.mode === 'steady' ? '定速' + state.speed + 'km/h' : VL.CYCLES[state.cycle].name;
    const name = p.name + ' · ' + modeTxt + ' · ' + state.temp + '°C';
    const entry = {
      id: Date.now(), name: name, at: new Date().toISOString(), car: p.name,
      modeTxt: modeTxt, batt: (state.batteryType === 'lfp' ? 'LFP' : 'NMC'), temp: state.temp,
      cons: +current.res.cons.toFixed(1), range: Math.round(current.res.range),
      soh: Math.round(current.res.soh), price: state.price,
      state: JSON.parse(JSON.stringify(state))
    };
    garage.unshift(entry); if (garage.length > 24) garage.length = 24;
    saveGarage(); renderGarage();
    toast('已保存方案：' + name);
  }
  function renderGarage() {
    const list = $('#garageList'); if (!list) return;
    const cnt = $('#garageCount'); if (cnt) cnt.textContent = garage.length + ' 个方案';
    if (!garage.length) { list.innerHTML = '<div class="garage-empty">暂无保存的方案 · 调好参数后点击「保存当前方案」</div>'; return; }
    list.innerHTML = '';
    garage.forEach(g => {
      const el = document.createElement('div'); el.className = 'garage-item';
      const d = new Date(g.at), ds = (d.getMonth() + 1) + '-' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      const meta = [g.car || '', g.modeTxt || '', g.batt || '', g.temp != null ? '电池 ' + g.temp + '°C' : ''].filter(Boolean).join(' · ');
      el.innerHTML = '<div class="gi-top"><div class="gi-name">' + g.name + '</div><div class="gi-date">' + ds + '</div></div>' +
        '<div class="gi-meta">' + meta + '</div>' +
        '<div class="gi-stats"><span>电耗 <b>' + (g.cons != null ? g.cons : '—') + '</b><em>kWh/100km</em></span><span>续航 <b>' + (g.range != null ? g.range : '—') + '</b><em>km</em></span></div>' +
        '<div class="gi-btns"><button data-act="load">载入方案</button><button data-act="del">删除</button></div>';
      el.querySelector('[data-act="load"]').onclick = () => {
        state = normalizeState(g.state); recompute({ fit: true }); renderLibrary(); toast('已载入方案：' + g.name);
      };
      el.querySelector('[data-act="del"]').onclick = () => { garage = garage.filter(x => x.id !== g.id); saveGarage(); renderGarage(); toast('已删除方案'); };
      list.appendChild(el);
    });
  }
  function downloadJSON(bundle, name) {
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function exportJSON() {
    const p = presetOf(), d = new Date(), ds = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const bundle = { app: 'EVLAB', schema: 'evlab-ev-sim', version: 5, exportedAt: new Date().toISOString(), state: state };
    downloadJSON(bundle, 'evlab-' + p.name.replace(/[\s/]+/g, '-') + '-' + ds + '.json');
    toast('已导出当前方案 JSON');
  }
  function exportAll() {
    const d = new Date(), ds = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const bundle = { app: 'EVLAB', schema: 'evlab-ev-sim', version: 5, exportedAt: new Date().toISOString(), state: state, garage: garage };
    downloadJSON(bundle, 'evlab-all-' + ds + '.json');
    toast('已导出全部方案（' + garage.length + ' 个）');
  }
  function importJSON(e) {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = function () {
      try {
        const obj = JSON.parse(rd.result);
        const st = obj && obj.state ? obj.state : obj;
        if (!st || typeof st !== 'object' || !st.vehicle) throw new Error('缺少 state.vehicle');
        state = normalizeState(st);
        if (obj && Array.isArray(obj.garage)) { garage = obj.garage.concat(garage).slice(0, 24); saveGarage(); renderGarage(); }
        recompute({ fit: true }); renderLibrary();
        toast('已导入方案：' + presetOf().name);
      } catch (err) { toast('导入失败：' + (err && err.message ? err.message : 'JSON 格式不正确')); }
      e.target.value = '';
    };
    rd.readAsText(f);
  }

  // ---------------- main recompute ----------------
  function recompute(o) {
    o = o || {};
    specs = VL.deriveSpecs(state);
    current = VL.computeAll(state, specs);
    updateStage(o.fit);
    updateHeader();
    updateBatteryPanel();
    updateDrivePanel();
    updateWheelPanel();
    updateAtlas();
    updateModelSelected();
    refreshChips();
    refreshRows();
    prepTrace();
    prepSweep();
    sizeCharts();
    drawTrace();
    scheduleSave();
    VL.getState = () => state; VL.getSpecs = () => specs; VL.getCurrent = () => current; VL.recompute = recompute;
    syncFloatButtons(); computeDockMode();
    try { document.dispatchEvent(new CustomEvent('evlab:recompute', { detail: { state: state, specs: specs, current: current } })); } catch (e) { /* ignore */ }
  }

  // ---------------- boot ----------------
  function boot() {
    state = loadState();
    garage = loadGarage();
    specs = VL.deriveSpecs(state);
    current = VL.computeAll(state, specs);

    buildAllRows();
    buildModelControls();
    buildStaticControls();
    buildScenarios();
    renderLibrary();
    renderGarage();

    // 默认展示「热门」分类下的小米 SU7；载入其它车型时定位到对应分组
    const p = presetOf();
    if (p.name === '小米SU7') { libGroup = 'hot'; libSeg.hot = 'hot'; }
    else { const grpKey = p.cat === 'sedan' ? 'sedan' : p.cat === 'suv' ? 'suv' : 'mpv'; libGroup = grpKey; libSeg[grpKey] = p.segId; }
    renderLibrary();

    initStage();
    sizeCharts();
    window.addEventListener('resize', function () { sizeCharts(); drawTrace(); });
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(function () { sizeCharts(); drawTrace(); });
      ro.observe($('#traceChart').parentElement);
    }

    recompute();
    lastTs = performance.now();
    requestAnimationFrame(tick);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();






