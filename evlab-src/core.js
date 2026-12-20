
/* ============================================================
   EVLAB · core.js (v4.3)
   2026-11 Yiche BEV segment library, SOH / mileage / age,
   100% usable baseline, wheel & tire options, running boards,
   preheat-to-25°C trip-horizon simulation
   ============================================================ */
(function () {
  'use strict';
  const VL = (window.VL = window.VL || {});
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  VL.clamp = clamp; VL.lerp = lerp; VL.smoothstep = smoothstep;
  VL.fmtInt = n => Math.round(n).toLocaleString('en-US');
  VL.fmt1 = n => (Math.round(n * 10) / 10).toFixed(1);
  VL.fmt2 = n => (Math.round(n * 100) / 100).toFixed(2);
  VL.hexToLinear = function (hex) {
    const h = hex.replace('#', '');
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  };
  function pchip(keys) {
    const n = keys.length, xs = keys.map(k => k[0]), ys = keys.map(k => k[1]), h = [], d = [];
    for (let i = 0; i < n - 1; i++) { h[i] = xs[i + 1] - xs[i]; d[i] = (ys[i + 1] - ys[i]) / h[i]; }
    const m = new Array(n).fill(0); m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] <= 0) m[i] = 0;
      else { const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1]; m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]); }
    }
    return function (x) {
      if (x <= xs[0]) return ys[0]; if (x >= xs[n - 1]) return ys[n - 1];
      let lo = 0, hi = n - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
      const t = (x - xs[lo]) / h[lo], t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      return h00 * ys[lo] + h10 * h[lo] * m[lo] + h01 * ys[lo + 1] + h11 * h[lo] * m[lo + 1];
    };
  }
  VL.pchip = pchip;

  VL.ETA_DRIVE = 0.865;
  VL.REGEN_BASE = 0.60;
  VL.AUX_BASE = 0.42;
  VL.HEATER_POWER = 2.0;      // kW
  VL.HEATER_TARGET = 25;      // °C
  VL.HEATER_MAX_SEC = 1800;   // 单次预热最长 30 分钟
  // 电池包热容：按电池容量估算电池包质量 × 等效比热容（LFP 7.0 kg/kWh、1.05 kJ/(kg·K)；NMC 5.6 kg/kWh、1.00 kJ/(kg·K)），并计入壳体/冷却系统 10%
  VL.batteryThermalInfo = function (batteryKWh, btype) {
    const lfp = btype === 'lfp';
    const kgPerKWh = lfp ? 7.0 : 5.6, cp = lfp ? 1.05 : 1.00, packFactor = 1.10;
    const massKg = batteryKWh * kgPerKWh, kWhPerK = Math.max(0.03, massKg * cp * packFactor / 3600);
    return { massKg: massKg, cp: cp, packFactor: packFactor, kWhPerK: kWhPerK };
  };
  VL.batteryThermalKWhPerK = function (batteryKWh, btype) { return VL.batteryThermalInfo(batteryKWh, btype).kWhPerK; };
  // 电池行驶自发热功率（W）：低温内阻升高；按本站电池热容（约 0.216 kWh/K）折算，
  // 使 −5°C / 120 km/h / 3h 温升约 +5.6K、0°C 约 +4.9K，与豆包集中热容模型结果一致
  VL.batterySelfHeatW = function (Tb) {
    if (Tb <= 0) return clamp(385 + (0 - Tb) * 10, 330, 700);
    if (Tb < 5) return 385 - Tb * 11;
    return 330;
  };
  // 低温下电池等效内阻倍率（Arrhenius 近似：25°C=1，0°C≈2.36×，−15°C≈4.31×，−20°C≈5.45×）
  VL.batteryRFactor = function (Tb) {
    const T = clamp(Tb, -40, 60) + 273.15;
    return clamp(Math.exp(2800 * (1 / T - 1 / 298.15)), 0.55, 8);
  };
  // 25°C 电池包内阻 Ω（与充电模型同口径：100 kWh 普通 ≈0.020 Ω、闪充 ×0.45，容量越大内阻越小）
  VL.batteryPackR25 = function (batteryKWh, flash) {
    return 0.020 * (100 / Math.max(20, batteryKWh)) * (flash ? 0.45 : 1);
  };
  // 行驶内阻热损耗 kW：I = |Pbatt| / Vpack，Q = I²·R(Tb)；这部分能量变成热，计入百公里电耗
  VL.batteryOhmicKW = function (PbattKW, Tb, batteryKWh, bType, flash) {
    const Vpack = bType === 'lfp' ? 350 : 380;
    const I = Math.abs(PbattKW) * 1000 / Vpack;
    return I * I * VL.batteryPackR25(batteryKWh, flash) * VL.batteryRFactor(Tb) / 1000;
  };
  VL.DEFAULT_PRICE = 1.00;

  VL.PAINTS = [
    { id: 'lava', name: '熔岩橙', hex: '#ff5a1f', metal: 0.52, rough: 0.32, clear: 1.0, env: 0.98 },
    { id: 'bayblue', name: '海湾蓝', hex: '#2e6f9e', metal: 0.68, rough: 0.28, clear: 1.0, env: 1.00 },
    { id: 'moss', name: '旷野绿', hex: '#4f604b', metal: 0.58, rough: 0.30, clear: 1.0, env: 0.96 },
    { id: 'ice', name: '冰川蓝', hex: '#8fb6c9', metal: 0.72, rough: 0.27, clear: 1.0, env: 0.95 },
    { id: 'white', name: '极地白', hex: '#e4e2da', metal: 0.22, rough: 0.34, clear: 1.0, env: 0.82 },
    { id: 'silver', name: '钛金灰', hex: '#9a9e99', metal: 0.80, rough: 0.27, clear: 1.0, env: 0.92 },
    { id: 'ocean', name: '深海蓝', hex: '#25465f', metal: 0.76, rough: 0.28, clear: 1.0, env: 1.02 },
    { id: 'graphite', name: '曜石黑', hex: '#23282b', metal: 0.72, rough: 0.30, clear: 1.0, env: 1.04 },
    { id: 'sand', name: '奶咖米', hex: '#d3c4a6', metal: 0.34, rough: 0.33, clear: 1.0, env: 0.88 },
    { id: 'rose', name: '樱花粉', hex: '#e3b3ad', metal: 0.38, rough: 0.32, clear: 1.0, env: 0.9 }
  ];
  VL.PAINT_MAP = {}; VL.PAINTS.forEach(p => { VL.PAINT_MAP[p.id] = p; });

  VL.STYLES = {
    eco: { name: '平顺', accel: 0.78, speed: 0.95, decel: 0.90 },
    normal: { name: '标准', accel: 1.00, speed: 1.00, decel: 1.00 },
    sport: { name: '激进', accel: 1.32, speed: 1.055, decel: 1.08 }
  };
  VL.TIRES = {
    low: { name: '低滚阻', crr: 0.0095, desc: '低滚阻节能胎' },
    comfort: { name: '舒适静音', crr: 0.0108, desc: '舒适静音胎' },
    sport: { name: '高性能', crr: 0.0128, desc: '高性能运动胎' },
    winter: { name: '冬季胎', crr: 0.0145, desc: '低温抓地胎（滚阻最高）' }
  };
  VL.WHEEL_STYLES = { aero: { name: '低风阻轮毂', cd: -0.005, crr: 0.985 }, multi: { name: '多幅轮毂', cd: 0.004, crr: 1.008 } };
  VL.SIDE_STEPS = { none: { name: '无踏板', mass: 0, cd: 0 }, fixed: { name: '固定踏板', mass: 18, cd: 0.010 }, electric: { name: '电动踏板', mass: 28, cd: 0.003 } };
  VL.BATTERY_NAMES = { lfp: '磷酸铁锂 LFP', nmc: '三元锂 NMC' };

  VL.STYLE_ORDER = ['sleek', 'sedan', 'sport', 'shooting', 'hatch', 'mini', 'suv', 'boxy', 'mpv'];
  VL.STYLE_TRAITS = {
    sleek: { name: '低趴轿跑', tailH: 0.60, roofStart: 0.34, roofEnd: 0.535, roofEdge: 0.975, roofEdge2: 0.99, cowlH: 0.655, hoodH: 0.635, noseH: 0.405, fastback: 0.88, hood: 0.31, tumble: 0.24, boxU: 3.7, boxL: 4.6, tailW: 0.84, noseW: 0.72, wheelDiaRatio: 0.50, clearanceRatio: 0.095, trackRatio: 0.862, wbRatio: 0.60, cdBase: 0.205, hlBase: 0.291, wlBase: 0.393, lowerTaper: 0.055, ramps: [0.20, 0.16] },
    sedan: { name: '流线轿车', tailH: 0.64, roofStart: 0.29, roofEnd: 0.555, roofEdge: 0.97, roofEdge2: 0.985, cowlH: 0.67, hoodH: 0.665, noseH: 0.45, fastback: 0.58, hood: 0.30, tumble: 0.23, boxU: 4.0, boxL: 4.8, tailW: 0.86, noseW: 0.75, wheelDiaRatio: 0.49, clearanceRatio: 0.09, trackRatio: 0.864, wbRatio: 0.605, cdBase: 0.235, hlBase: 0.31, wlBase: 0.39, lowerTaper: 0.055, ramps: [0.20, 0.16] },
    sport: { name: '运动轿跑', tailH: 0.59, roofStart: 0.35, roofEnd: 0.545, roofEdge: 0.975, roofEdge2: 0.988, cowlH: 0.65, hoodH: 0.625, noseH: 0.395, fastback: 0.94, hood: 0.32, tumble: 0.25, boxU: 3.5, boxL: 4.5, tailW: 0.86, noseW: 0.76, wheelDiaRatio: 0.522, clearanceRatio: 0.087, trackRatio: 0.844, wbRatio: 0.584, cdBase: 0.22, hlBase: 0.278, wlBase: 0.396, lowerTaper: 0.055, ramps: [0.18, 0.15] },
    shooting: { name: '猎装', tailH: 0.68, roofStart: 0.23, roofEnd: 0.555, roofEdge: 0.97, roofEdge2: 0.985, cowlH: 0.69, hoodH: 0.685, noseH: 0.48, fastback: 0.72, hood: 0.305, tumble: 0.20, boxU: 4.4, boxL: 4.9, tailW: 0.88, noseW: 0.78, wheelDiaRatio: 0.475, clearanceRatio: 0.093, trackRatio: 0.85, wbRatio: 0.604, cdBase: 0.245, hlBase: 0.313, wlBase: 0.402, lowerTaper: 0.05, ramps: [0.15, 0.13] },
    hatch: { name: '两厢掀背', tailH: 0.78, roofStart: 0.14, roofEnd: 0.64, roofEdge: 0.98, roofEdge2: 0.985, cowlH: 0.76, hoodH: 0.75, noseH: 0.56, fastback: 0.18, hood: 0.22, tumble: 0.15, boxU: 5.2, boxL: 5.4, tailW: 0.93, noseW: 0.86, wheelDiaRatio: 0.43, clearanceRatio: 0.09, trackRatio: 0.86, wbRatio: 0.62, cdBase: 0.29, hlBase: 0.36, wlBase: 0.42, lowerTaper: 0.035, ramps: [0.10, 0.09] },
    mini: { name: '微型车', tailH: 0.86, roofStart: 0.10, roofEnd: 0.68, roofEdge: 0.985, roofEdge2: 0.985, cowlH: 0.82, hoodH: 0.80, noseH: 0.62, fastback: 0.05, hood: 0.16, tumble: 0.10, boxU: 6.0, boxL: 5.8, tailW: 0.95, noseW: 0.90, wheelDiaRatio: 0.38, clearanceRatio: 0.09, trackRatio: 0.86, wbRatio: 0.61, cdBase: 0.33, hlBase: 0.43, wlBase: 0.41, lowerTaper: 0.03, ramps: [0.07, 0.06] },
    suv: { name: '城市 SUV', tailH: 0.70, roofStart: 0.25, roofEnd: 0.575, roofEdge: 0.965, roofEdge2: 0.985, cowlH: 0.70, hoodH: 0.70, noseH: 0.50, fastback: 0.48, hood: 0.30, tumble: 0.19, boxU: 4.6, boxL: 5.0, tailW: 0.89, noseW: 0.80, wheelDiaRatio: 0.45, clearanceRatio: 0.103, trackRatio: 0.852, wbRatio: 0.60, cdBase: 0.285, hlBase: 0.355, wlBase: 0.405, lowerTaper: 0.045, ramps: [0.15, 0.12] },
    boxy: { name: '硬派方盒', tailH: 0.86, roofStart: 0.16, roofEnd: 0.665, roofEdge: 0.975, roofEdge2: 0.985, cowlH: 0.80, hoodH: 0.80, noseH: 0.66, fastback: 0.08, hood: 0.285, tumble: 0.115, boxU: 6.2, boxL: 6.2, tailW: 0.95, noseW: 0.88, wheelDiaRatio: 0.43, clearanceRatio: 0.131, trackRatio: 0.862, wbRatio: 0.585, cdBase: 0.36, hlBase: 0.373, wlBase: 0.399, lowerTaper: 0.025, ramps: [0.09, 0.08] },
    mpv: { name: '纯电 MPV', tailH: 0.88, roofStart: 0.09, roofEnd: 0.70, roofEdge: 0.985, roofEdge2: 0.99, cowlH: 0.84, hoodH: 0.83, noseH: 0.68, fastback: 0.05, hood: 0.18, tumble: 0.11, boxU: 6.6, boxL: 6.4, tailW: 0.96, noseW: 0.92, wheelDiaRatio: 0.42, clearanceRatio: 0.095, trackRatio: 0.88, wbRatio: 0.60, cdBase: 0.29, hlBase: 0.36, wlBase: 0.40, lowerTaper: 0.025, ramps: [0.08, 0.07] }
  };
  VL.STYLE_SHAPES = {};
  VL.STYLE_ORDER.forEach(id => { const t = VL.STYLE_TRAITS[id]; VL.STYLE_SHAPES[id] = { style: id, fastback: t.fastback, hood: t.hood, tumble: t.tumble }; });

  // ---------- 2026-11 Yiche BEV retail ranking (segments) ----------
  const YD = [{"g":"sedan","s":"微型车","items":[["宏光MINIEV",28711,"4.48-5.48万"],["奔腾小马",12522,"3.79-5.49万"],["熊猫",6775,"4.69-5.09万"],["smart精灵#2",2359,"10.29万"],["长安Lumin",1402,"4.49-6.19万"],["拾月",1274,"4.79-6.99万"],["易至EV2",661,"4.19-4.49万"],["埃尚",402,"3.98-5.28万"],["凌宝Uni",145,"3.48-4.18万"],["凌宝BOX",112,"4.19-6.19万"]]},{"g":"sedan","s":"小型车","items":[["星愿",58527,"6.48-9.48万"],["海豚",17902,"9.98-12.58万"],["缤果Pro",16713,"5.68-7.38万"],["奇瑞QQ3EV",14275,"5.89-8.89万"],["极狐 贝塔T1",13144,"5.20-13.58万"],["海鸥",11695,"6.59-9.99万"],["firefly萤火虫",10367,"11.98-15.03万"],["零跑A05",9204,"6.39-9.09万"],["缤果S",7252,"6.68-8.98万"],["长城欧拉好猫",2257,"6.98-9.98万"]]},{"g":"sedan","s":"紧凑型车","items":[["MG4",13782,"6.88-10.28万"],["小鹏MONA M03",6037,"11.98-15.18万"],["零跑B01",5156,"9.58-14.97万"],["AION RT",4930,"9.98-12.88万"],["零跑Lafa5",3467,"9.78-13.18万"],["秦PLUS",2198,"7.98-17.98万"],["AION UT",1749,"6.98-10.18万"],["荣威D6",1600,"9.98-11.98万"],["比亚迪e5",1346,"22.065-23.065万"],["AION S",1248,"12.58-15.68万"]]},{"g":"sedan","s":"中型车","items":[["Model 3",19252,"23.55-33.95万"],["MG 07",11743,"10.89-15.99万"],["极狐 贝塔S3",7119,"6.48-16.28万"],["海豹06",6531,"9.68-15.59万"],["深蓝L06",4931,"11.79-16.49万"],["极狐 阿尔法S5",4084,"10.48-17.38万"],["秦MAX",3801,"9.99-14.688万"],["捷达M6",3646,"7.98-9.98万"],["极氪007GT",3455,"20.39-24.39万"],["银河A7 EV",3165,"11.28-15.08万"]]},{"g":"sedan","s":"中大型车","items":[["小米SU7",11605,"21.99-30.39万"],["银河TT",10491,"13.99-19.59万"],["方程S",5032,"18.99-23.99万"],["海豹08",3257,"19.69-23.99万"],["海豹07",2479,"13.99-20.18万"],["尚界Z7",2263,"21.98-29.98万"],["领克10",2098,"17.58-24.99万"],["日产N7",1803,"11.99-15.89万"],["铂智7",1607,"16.98-22.98万"],["腾势Z9GT",1576,"26.98-36.98万"]]},{"g":"sedan","s":"大型车","items":[["大汉",3012,"23.59-27.59万"],["仰望U7",73,"65.80-88.80万"],["蔚来ET9",65,"76.80-83.80万"],["尊界S800",22,"72.80-138.80万"]]},{"g":"suv","s":"小型SUV","items":[["元UP",35836,"7.48-13.48万"],["零跑A10",24036,"6.58-9.28万"],["smart精灵#1",3046,"15.29-17.29万"],["宝骏悦也Plus",325,"7.68-11.68万"],["沃尔沃EX30",178,"20.38-26.38万"],["纳米06",116,"8.99-11.99万"]]},{"g":"suv","s":"紧凑型SUV","items":[["长安启源Q05",20384,"7.99-11.49万"],["元PLUS",18650,"11.99-14.99万"],["零跑B10",14178,"9.98-14.98万"],["AION i60",14028,"10.28-14.28万"],["小鹏MONA L03",12905,"12.38-15.68万"],["海狮05",11423,"9.79-16.38万"],["深蓝S05",10762,"11.99-17.99万"],["铂智3X",9251,"10.98-15.98万"],["银河E5",6933,"10.78-17.98万"],["钛3",4192,"14.38-16.98万"]]},{"g":"suv","s":"中型SUV","items":[["Model Y",35339,"26.35-36.90万"],["海狮06",14369,"12.99-19.98万"],["小鹏MONA L05",13277,"14.48-17.68万"],["零跑C10",11317,"12.58-14.28万"],["ID.AURA T6",11010,"12.99-16.69万"],["长安启源Q06",10313,"13.99-16.99万"],["宋Ultra",6651,"12.99-17.99万"],["极氪7X",5950,"22.98-26.98万"],["零跑C11",4080,"14.38-15.98万"],["深蓝S07",3585,"15.59-17.69万"]]},{"g":"suv","s":"中大型SUV","items":[["理想i6",21854,"24.98-26.98万"],["钛7",12234,"17.98-23.98万"],["极狐 阿尔法T7",9789,"13.68-17.28万"],["小米YU7",9105,"23.35-38.99万"],["北汽星钽5X",3843,"12.99-17.49万"],["问界M6",3611,"22.98-29.98万"],["海狮08",3591,"22.99-27.99万"],["零跑C16",3300,"14.58-16.98万"],["小鹏G9L",2748,"24.18-31.98万"],["岚图追光S",2600,"22.99-27.99万"],["唐L EV",0,"23.98-28.58万"]]},{"g":"suv","s":"大型SUV","items":[["大唐",10018,"23.99-30.99万"],["蔚来ES8",7499,"38.28-45.88万"],["蔚来ES9",6406,"49.80-62.80万"],["理想i9",4099,"36.98万"],["乐道L80",2638,"24.28-27.98万"],["问界M8",2409,"37.98-49.98万"],["乐道L90",1943,"26.58-29.98万"],["问界M9",1719,"47.98-65.98万"],["小鹏GX",1445,"27.98-35.98万"],["享界G9",1433,"42.98-54.98万"]]},{"g":"mpv","s":"MPV","items":[["理想MEGA",3621,"50.98万"],["星光730新能源",1922,"10.38-15.58万"],["岚图梦想家",1758,"32.99-70.99万"],["极氪009",1103,"43.98-139.90万"],["腾势D9",1046,"32.98-46.98万"],["零跑D99",324,"24.98-33.98万"],["瑞风E3",233,"13.49-20.88万"],["享界V8",198,"31.98-42.98万"],["锐胜王牌M7新能源",193,"8.28-24.98万"],["大家7",186,"18.99-21.69万"]]}];
  const SEG_DEF = {
    '微型车': { id: 'micro', group: 'sedan', style: 'mini', L: 3.25, W: 1.52, H: 1.58, wb: 2.05, batt: 20, motor: 35, curb: 850, cd: 0.35, rim: 14, tireW: 165, aspect: 60, pressure: 2.2, paint: 'white' },
    '小型车': { id: 'small', group: 'sedan', style: 'hatch', L: 4.05, W: 1.76, H: 1.56, wb: 2.62, batt: 42, motor: 80, curb: 1260, cd: 0.30, rim: 16, tireW: 185, aspect: 55, pressure: 2.3, paint: 'ice' },
    '紧凑型车': { id: 'compact', group: 'sedan', style: 'sedan', L: 4.60, W: 1.84, H: 1.49, wb: 2.76, batt: 58, motor: 140, curb: 1620, cd: 0.26, rim: 17, tireW: 215, aspect: 55, pressure: 2.4, paint: 'white' },
    '中型车': { id: 'mid', group: 'sedan', style: 'sleek', L: 4.86, W: 1.90, H: 1.47, wb: 2.90, batt: 72, motor: 200, curb: 1860, cd: 0.23, rim: 18, tireW: 235, aspect: 50, pressure: 2.5, paint: 'silver' },
    '中大型车': { id: 'large', group: 'sedan', style: 'sleek', L: 5.02, W: 1.96, H: 1.49, wb: 3.02, batt: 85, motor: 250, curb: 2060, cd: 0.22, rim: 19, tireW: 245, aspect: 45, pressure: 2.5, paint: 'bayblue' },
    '大型车': { id: 'full', group: 'sedan', style: 'sleek', L: 5.35, W: 2.00, H: 1.54, wb: 3.22, batt: 100, motor: 350, curb: 2450, cd: 0.21, rim: 20, tireW: 255, aspect: 45, pressure: 2.6, paint: 'graphite' },
    '小型SUV': { id: 'suvSmall', group: 'suv', style: 'suv', L: 4.25, W: 1.82, H: 1.63, wb: 2.65, batt: 48, motor: 110, curb: 1500, cd: 0.29, rim: 17, tireW: 215, aspect: 60, pressure: 2.4, paint: 'ice' },
    '紧凑型SUV': { id: 'suvCompact', group: 'suv', style: 'suv', L: 4.60, W: 1.89, H: 1.68, wb: 2.78, batt: 62, motor: 160, curb: 1760, cd: 0.28, rim: 18, tireW: 235, aspect: 55, pressure: 2.5, paint: 'silver' },
    '中型SUV': { id: 'suvMid', group: 'suv', style: 'suv', L: 4.82, W: 1.94, H: 1.68, wb: 2.92, batt: 78, motor: 220, curb: 2000, cd: 0.26, rim: 19, tireW: 245, aspect: 50, pressure: 2.6, paint: 'white' },
    '中大型SUV': { id: 'suvLarge', group: 'suv', style: 'suv', L: 5.00, W: 1.98, H: 1.74, wb: 3.02, batt: 92, motor: 300, curb: 2300, cd: 0.25, rim: 20, tireW: 255, aspect: 50, pressure: 2.6, paint: 'graphite' },
    '大型SUV': { id: 'suvFull', group: 'suv', style: 'suv', L: 5.26, W: 2.02, H: 1.80, wb: 3.15, batt: 105, motor: 380, curb: 2550, cd: 0.25, rim: 21, tireW: 265, aspect: 45, pressure: 2.7, paint: 'silver' },
    'MPV': { id: 'mpv', group: 'mpv', style: 'mpv', L: 5.20, W: 1.97, H: 1.85, wb: 3.10, batt: 92, motor: 220, curb: 2550, cd: 0.28, rim: 19, tireW: 235, aspect: 55, pressure: 2.7, paint: 'silver' }
  };
  // Known public-reference specs: [style, paint, L, W, H, wb, battery, motor, curb, cdKnown, batteryType, opts]
  const KS = {
    '宏光MINIEV': ['mini', 'white', 3.256, 1.510, 1.578, 2.190, 17.3, 30, 780, null, 'lfp', { wheelDia: 0.56 }],
    '熊猫': ['mini', 'white', 3.065, 1.522, 1.600, 2.015, 17.03, 30, 815, null, 'lfp', { wheelDia: 0.56 }],
    '长安Lumin': ['mini', 'sand', 3.270, 1.700, 1.545, 1.980, 28.08, 35, 930, null, 'lfp', { wheelDia: 0.56 }],
    '星愿': ['hatch', 'ice', 4.135, 1.805, 1.570, 2.650, 40.16, 85, 1285, null, 'lfp', { shape: { fastback: 0.10, hood: 0.17, tumble: 0.13 }, wheelDia: 0.64 }],
    '海豚': ['hatch', 'rose', 4.150, 1.770, 1.570, 2.700, 44.9, 70, 1405, null, 'lfp', { shape: { fastback: 0.20, hood: 0.21, tumble: 0.16 }, wheelDia: 0.64 }],
    '海鸥': ['hatch', 'bayblue', 3.780, 1.715, 1.540, 2.500, 38.88, 55, 1160, null, 'lfp', { shape: { fastback: 0.14, hood: 0.20, tumble: 0.14 }, wheelDia: 0.60 }],
    'firefly萤火虫': ['hatch', 'white', 4.003, 1.781, 1.557, 2.615, 42.1, 105, 1400, null, 'lfp', { wheelDia: 0.66 }],
    '缤果S': ['hatch', 'white', 4.265, 1.785, 1.600, 2.610, 41.9, 75, 1320, null, 'lfp', { wheelDia: 0.62 }],
    '缤果Pro': ['hatch', 'sand', 4.100, 1.780, 1.580, 2.600, 43.0, 75, 1300, null, 'lfp', { wheelDia: 0.63, est: true }],
    '极狐 贝塔T1': ['hatch', 'ice', 4.337, 1.860, 1.572, 2.770, 42.3, 70, 1350, null, 'lfp', { shape: { fastback: 0.22, hood: 0.20, tumble: 0.15 }, wheelDia: 0.65 }],
    '长城欧拉好猫': ['hatch', 'rose', 4.235, 1.825, 1.596, 2.650, 47.8, 105, 1500, null, 'lfp', { wheelDia: 0.66, est: true }],
    'MG4': ['hatch', 'lava', 4.395, 1.842, 1.551, 2.750, 53.95, 120, 1520, null, 'lfp', { shape: { fastback: 0.28, hood: 0.23, tumble: 0.18 }, wheelDia: 0.68 }],
    '小鹏MONA M03': ['sleek', 'silver', 4.780, 1.896, 1.445, 2.815, 51.8, 140, 1630, 0.194, 'lfp', { shape: { fastback: 0.82, hood: 0.31, tumble: 0.24 }, wheelDia: 0.69 }],
    '零跑B01': ['sleek', 'silver', 4.770, 1.880, 1.490, 2.735, 56.2, 132, 1660, null, 'lfp', { shape: { fastback: 0.76, hood: 0.30, tumble: 0.23 }, wheelDia: 0.69 }],
    '秦PLUS': ['sedan', 'white', 4.765, 1.837, 1.515, 2.718, 57.6, 100, 1650, null, 'lfp', { shape: { fastback: 0.52, hood: 0.29, tumble: 0.22 }, wheelDia: 0.68 }],
    'AION S': ['sedan', 'white', 4.768, 1.880, 1.545, 2.750, 60.0, 150, 1700, null, 'lfp', { wheelDia: 0.69, est: true }],
    'Model 3': ['sleek', 'white', 4.720, 1.848, 1.442, 2.875, 62.5, 194, 1760, 0.219, 'lfp', { shape: { fastback: 0.86, hood: 0.30, tumble: 0.25 }, wheelDia: 0.70 }],
    '海豹06': ['sedan', 'bayblue', 4.720, 1.880, 1.495, 2.820, 56.64, 110, 1730, null, 'lfp', { shape: { fastback: 0.66, hood: 0.30, tumble: 0.22 }, wheelDia: 0.69 }],
    '极狐 阿尔法S5': ['sleek', 'ice', 4.820, 1.930, 1.480, 2.900, 79.2, 200, 1950, 0.22, 'lfp', { wheelDia: 0.72, wheelStyle: 'multi' }],
    '极氪007GT': ['shooting', 'lava', 4.860, 1.900, 1.460, 2.920, 75.0, 310, 2100, 0.23, 'nmc', { wheelDia: 0.73, wheelStyle: 'multi' }],
    '小米SU7': ['sleek', 'bayblue', 4.997, 1.963, 1.455, 3.000, 73.6, 220, 1980, 0.195, 'lfp', { shape: { fastback: 0.88, hood: 0.31, tumble: 0.24 }, wheelDia: 0.705, note: '低趴溜背 · 海湾蓝' }],
    '腾势Z9GT': ['shooting', 'graphite', 5.190, 1.990, 1.500, 3.125, 100, 480, 2500, 0.22, 'nmc', { wheelDia: 0.75, wheelStyle: 'multi' }],
    '仰望U7': ['sleek', 'graphite', 5.270, 1.999, 1.517, 3.160, 135.5, 960, 2900, 0.195, 'nmc', { wheelDia: 0.77, wheelStyle: 'multi' }],
    '蔚来ET9': ['sleek', 'graphite', 5.325, 2.016, 1.620, 3.250, 100, 520, 2700, 0.22, 'nmc', { wheelDia: 0.78, wheelStyle: 'multi' }],
    '尊界S800': ['sleek', 'silver', 5.480, 2.000, 1.540, 3.370, 100, 390, 2600, 0.22, 'nmc', { wheelDia: 0.78, wheelStyle: 'multi' }],
    '元UP': ['suv', 'ice', 4.310, 1.830, 1.675, 2.620, 45.12, 70, 1500, null, 'lfp', { shape: { fastback: 0.36, hood: 0.28, tumble: 0.19 }, wheelDia: 0.68 }],
    'smart精灵#1': ['suv', 'white', 4.270, 1.822, 1.636, 2.750, 66.0, 200, 1800, 0.27, 'nmc', { wheelDia: 0.71 }],
    '沃尔沃EX30': ['suv', 'silver', 4.230, 1.837, 1.555, 2.650, 51.0, 200, 1800, 0.28, 'nmc', { wheelDia: 0.70 }],
    '元PLUS': ['suv', 'silver', 4.455, 1.875, 1.615, 2.720, 49.92, 150, 1625, null, 'lfp', { shape: { fastback: 0.42, hood: 0.28, tumble: 0.20 }, wheelDia: 0.70 }],
    '零跑B10': ['suv', 'silver', 4.510, 1.885, 1.685, 2.735, 56.2, 160, 1750, null, 'lfp', { wheelDia: 0.71, est: true }],
    '海狮05': ['suv', 'ice', 4.520, 1.860, 1.630, 2.720, 50.05, 140, 1650, null, 'lfp', { shape: { fastback: 0.46, hood: 0.29, tumble: 0.20 }, wheelDia: 0.70 }],
    '深蓝S05': ['suv', 'ice', 4.620, 1.900, 1.600, 2.880, 56.12, 175, 1770, null, 'lfp', { shape: { fastback: 0.62, hood: 0.29, tumble: 0.20 }, wheelDia: 0.73 }],
    '铂智3X': ['suv', 'silver', 4.600, 1.875, 1.645, 2.765, 50.03, 150, 1650, null, 'lfp', { wheelDia: 0.70 }],
    '银河E5': ['suv', 'white', 4.615, 1.901, 1.670, 2.750, 60.22, 160, 1700, null, 'lfp', { shape: { fastback: 0.46, hood: 0.29, tumble: 0.19 }, wheelDia: 0.72 }],
    '钛3': ['boxy', 'sand', 4.600, 1.900, 1.720, 2.745, 65.0, 200, 1900, null, 'lfp', { wheelDia: 0.74, extras: { roofRails: true, rearBox: true, rugged: true }, wheelStyle: 'multi', est: true }],
    'Model Y': ['suv', 'white', 4.797, 1.920, 1.624, 2.890, 62.5, 220, 1921, 0.23, 'lfp', { shape: { fastback: 0.62, hood: 0.29, tumble: 0.20 }, wheelDia: 0.73, note: '流线跨界 · 极地白' }],
    '海狮06': ['suv', 'ocean', 4.810, 1.920, 1.675, 2.820, 65.28, 170, 1850, null, 'lfp', { shape: { fastback: 0.52, hood: 0.30, tumble: 0.19 }, wheelDia: 0.73 }],
    '零跑C10': ['suv', 'silver', 4.739, 1.900, 1.680, 2.825, 69.9, 170, 1865, null, 'lfp', { wheelDia: 0.73 }],
    '极氪7X': ['suv', 'white', 4.825, 1.930, 1.666, 2.925, 75.0, 310, 2180, 0.247, 'lfp', { shape: { fastback: 0.50, hood: 0.30, tumble: 0.19 }, wheelDia: 0.76, wheelStyle: 'multi' }],
    '零跑C11': ['suv', 'white', 4.780, 1.905, 1.675, 2.930, 81.9, 200, 2050, 0.282, 'lfp', { wheelDia: 0.74 }],
    '深蓝S07': ['suv', 'ice', 4.750, 1.930, 1.625, 2.900, 70.0, 190, 1950, null, 'lfp', { wheelDia: 0.74, est: true }],
    '理想i6': ['suv', 'white', 4.950, 1.980, 1.700, 3.000, 87.3, 250, 2250, 0.23, 'lfp', { wheelDia: 0.76, wheelStyle: 'aero', est: true }],
    '钛7': ['boxy', 'moss', 4.999, 1.995, 1.865, 2.920, 85.0, 300, 2450, null, 'lfp', { wheelDia: 0.80, extras: { roofRails: true, rearBox: true, rugged: true }, wheelStyle: 'multi', shape: { fastback: 0.08, hood: 0.285, tumble: 0.115 }, est: true }],
    '小米YU7': ['suv', 'bayblue', 4.999, 1.996, 1.600, 3.000, 96.3, 235, 2200, 0.245, 'lfp', { shape: { fastback: 0.78, hood: 0.31, tumble: 0.22 }, wheelDia: 0.77, note: '轿跑 SUV · 海湾蓝' }],
    '零跑C16': ['suv', 'graphite', 4.915, 1.905, 1.770, 2.825, 74.9, 215, 2095, null, 'lfp', { shape: { fastback: 0.42, hood: 0.29, tumble: 0.18 }, wheelDia: 0.75 }],
    '蔚来ES8': ['suv', 'graphite', 5.280, 2.010, 1.750, 3.130, 102, 520, 2630, 0.25, 'nmc', { shape: { fastback: 0.40, hood: 0.30, tumble: 0.18 }, wheelDia: 0.79 }],
    '乐道L90': ['suv', 'silver', 5.145, 1.998, 1.766, 3.110, 85.0, 340, 2360, 0.25, 'lfp', { shape: { fastback: 0.38, hood: 0.28, tumble: 0.17 }, wheelDia: 0.79 }],
    '问界M9': ['suv', 'graphite', 5.230, 1.999, 1.800, 3.110, 100, 390, 2650, 0.26, 'nmc', { wheelDia: 0.80, wheelStyle: 'multi' }],
    '问界M8': ['suv', 'silver', 5.190, 1.990, 1.795, 3.105, 100, 387, 2600, 0.26, 'nmc', { wheelDia: 0.79, wheelStyle: 'multi' }],
    '理想MEGA': ['mpv', 'silver', 5.350, 1.965, 1.850, 3.300, 102.7, 400, 2785, 0.215, 'nmc', { wheelDia: 0.80, shape: { hood: 0.23, fastback: 0.28, tumble: 0.14 }, traits: { noseH: 0.56, hoodH: 0.80, cowlH: 0.82, roofEnd: 0.69, roofStart: 0.15, tailH: 0.86, boxU: 4.6, boxL: 5.2 } }],
    '星光730新能源': ['mpv', 'white', 4.910, 1.850, 1.770, 2.910, 54.5, 100, 1780, null, 'lfp', { wheelDia: 0.72 }],
    '岚图梦想家': ['mpv', 'silver', 5.315, 1.985, 1.820, 3.200, 108.7, 320, 2680, null, 'nmc', { wheelDia: 0.81 }],
    '极氪009': ['mpv', 'graphite', 5.217, 2.024, 1.812, 3.205, 116, 400, 2830, 0.27, 'nmc', { wheelDia: 0.80, wheelStyle: 'multi' }],
    '腾势D9': ['mpv', 'ocean', 5.250, 1.960, 1.920, 3.110, 103, 230, 2780, null, 'nmc', { wheelDia: 0.81 }],
    '大家7': ['mpv', 'silver', 4.907, 1.885, 1.768, 2.975, 77.0, 180, 2200, null, 'nmc', { wheelDia: 0.75 }],
    '锐胜王牌M7新能源': ['mpv', 'silver', 5.240, 1.870, 1.950, 3.200, 65.0, 90, 2050, null, 'lfp', { wheelDia: 0.74 }],
    '唐L EV': ['suv', 'graphite', 5.040, 1.996, 1.760, 2.950, 100.53, 500, 2675, 0.262, 'lfp', { wheelDia: 0.763, wheelStyle: 'multi', shape: { fastback: 0.46, hood: 0.30, tumble: 0.18 } }]
  };
  // 官方/公开渠道风阻系数 Cd：优先厂家官方发布，其次百度百科，再次公开汽车媒体（默认状态下显示值即该 Cd）
  const CD_DATA = {
    'smart精灵#2': 0.29,
    '易至EV2': 0.32,
    '星愿': 0.287,
    '海豚': 0.29,
    '奇瑞QQ3EV': 0.28,
    '海鸥': 0.28,
    'firefly萤火虫': 0.287,
    '零跑A05': 0.28,
    '缤果S': 0.306,
    '长城欧拉好猫': 0.294,
    'MG4': 0.27,
    '小鹏MONA M03': 0.194,
    '零跑B01': 0.197,
    'AION RT': 0.208,
    '零跑Lafa5': 0.256,
    '秦PLUS': 0.233,
    'AION UT': 0.32,
    '荣威D6': 0.27,
    'AION S': 0.211,
    'Model 3': 0.219,
    'MG 07': 0.23,
    '极狐 贝塔S3': 0.23,
    '海豹06': 0.219,
    '深蓝L06': 0.23,
    '极狐 阿尔法S5': 0.1925,
    '秦MAX': 0.212,
    '捷达M6': 0.208,
    '极氪007GT': 0.23,
    '银河A7 EV': 0.23,
    '小米SU7': 0.195,
    '银河TT': 0.22,
    '方程S': 0.22,
    '海豹08': 0.207,
    '海豹07': 0.217,
    '尚界Z7': 0.22,
    '领克10': 0.198,
    '日产N7': 0.208,
    '铂智7': 0.23,
    '腾势Z9GT': 0.23,
    '大汉': 0.197,
    '仰望U7': 0.195,
    '蔚来ET9': 0.243,
    '尊界S800': 0.206,
    '元UP': 0.3,
    '零跑A10': 0.28,
    'smart精灵#1': 0.29,
    '宝骏悦也Plus': 0.33,
    '沃尔沃EX30': 0.28,
    '纳米06': 0.28,
    '长安启源Q05': 0.265,
    '元PLUS': 0.29,
    '零跑B10': 0.265,
    'AION i60': 0.28,
    '小鹏MONA L03': 0.228,
    '海狮05': 0.28,
    '深蓝S05': 0.25,
    '铂智3X': 0.27,
    '银河E5': 0.269,
    '钛3': 0.29,
    'Model Y': 0.22,
    '海狮06': 0.28,
    '零跑C10': 0.268,
    'ID.AURA T6': 0.245,
    '长安启源Q06': 0.27,
    '宋Ultra': 0.28,
    '极氪7X': 0.247,
    '零跑C11': 0.28,
    '深蓝S07': 0.258,
    '理想i6': 0.231,
    '钛7': 0.29,
    '极狐 阿尔法T7': 0.251,
    '小米YU7': 0.245,
    '问界M6': 0.239,
    '海狮08': 0.26,
    '零跑C16': 0.298,
    '小鹏G9L': 0.238,
    '岚图追光S': 0.24,
    '大唐': 0.28,
    '蔚来ES8': 0.25,
    '蔚来ES9': 0.26,
    '理想i9': 0.215,
    '乐道L80': 0.25,
    '问界M8': 0.254,
    '乐道L90': 0.25,
    '问界M9': 0.249,
    '小鹏GX': 0.255,
    '享界G9': 0.279,
    '理想MEGA': 0.215,
    '星光730新能源': 0.276,
    '岚图梦想家': 0.281,
    '极氪009': 0.27,
    '腾势D9': 0.27,
    '零跑D99': 0.27,
    '享界V8': 0.226,
    '大家7': 0.268,
    '唐L EV': 0.262
  };
  // 厂家轮毂 / 轮胎规格 / 出厂建议胎压（bar）联动数据
  const TIRE_DATA = {
    '宏光MINIEV': { rim: 14, tireW: 165, pressureBar: 2.2, wheelDia: 0.560 },
    '星愿': { rim: 16, tireW: 185, pressureBar: 2.4, wheelDia: 0.640 },
    '海豚': { rim: 16, tireW: 195, pressureBar: 2.4, wheelDia: 0.640 },
    '海鸥': { rim: 15, tireW: 175, pressureBar: 2.3, wheelDia: 0.600 },
    '小鹏MONA M03': { rim: 18, tireW: 215, pressureBar: 2.5, wheelDia: 0.690 },
    'Model 3': { rim: 18, tireW: 235, pressureBar: 2.9, wheelDia: 0.669 },
    '海豹06': { rim: 17, tireW: 225, pressureBar: 2.5, wheelDia: 0.680 },
    '极狐 阿尔法S5': { rim: 19, tireW: 245, pressureBar: 2.6, wheelDia: 0.720 },
    '极氪007GT': { rim: 20, tireW: 245, pressureBar: 2.6, wheelDia: 0.729 },
    '小米SU7': { rim: 19, tireW: 245, pressureBar: 2.5, wheelDia: 0.703 },
    '腾势Z9GT': { rim: 20, tireW: 245, pressureBar: 2.6, wheelDia: 0.730 },
    '仰望U7': { rim: 21, tireW: 255, pressureBar: 2.7, wheelDia: 0.755 },
    '蔚来ET9': { rim: 21, tireW: 255, pressureBar: 2.6, wheelDia: 0.765 },
    '尊界S800': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.745 },
    '元UP': { rim: 17, tireW: 215, pressureBar: 2.5, wheelDia: 0.680 },
    '元PLUS': { rim: 17, tireW: 215, pressureBar: 2.5, wheelDia: 0.690 },
    '银河E5': { rim: 18, tireW: 225, pressureBar: 2.5, wheelDia: 0.710 },
    '钛3': { rim: 18, tireW: 235, pressureBar: 2.6, wheelDia: 0.740 },
    'Model Y': { rim: 19, tireW: 255, pressureBar: 2.9, wheelDia: 0.712 },
    '海狮06': { rim: 19, tireW: 235, pressureBar: 2.5, wheelDia: 0.720 },
    '零跑C10': { rim: 18, tireW: 235, pressureBar: 2.5, wheelDia: 0.720 },
    '极氪7X': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.760 },
    '零跑C11': { rim: 19, tireW: 245, pressureBar: 2.5, wheelDia: 0.740 },
    '理想i6': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.760 },
    '钛7': { rim: 20, tireW: 265, pressureBar: 2.6, wheelDia: 0.790 },
    '小米YU7': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.763 },
    '零跑C16': { rim: 19, tireW: 245, pressureBar: 2.6, wheelDia: 0.750 },
    '蔚来ES8': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.780 },
    '乐道L90': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.780 },
    '问界M9': { rim: 21, tireW: 265, pressureBar: 2.6, wheelDia: 0.800 },
    '问界M8': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.790 },
    '理想MEGA': { rim: 19, tireW: 255, pressureBar: 2.8, wheelDia: 0.763 },
    '岚图梦想家': { rim: 19, tireW: 255, pressureBar: 2.8, wheelDia: 0.780 },
    '极氪009': { rim: 19, tireW: 255, pressureBar: 2.8, wheelDia: 0.780 },
    '腾势D9': { rim: 18, tireW: 235, pressureBar: 2.8, wheelDia: 0.720 },
    '大家7': { rim: 18, tireW: 235, pressureBar: 2.7, wheelDia: 0.730 },
    '唐L EV': { rim: 20, tireW: 255, pressureBar: 2.6, wheelDia: 0.763 }
  };
  // 2026 款在售「最长续航版本」参数（逐车抓取自懂车帝/易车公开车型库，按 CLTC 纯电续航最高版本选取）
  const TRIM_DATA = {
    "宏光MINIEV": {"version": "2026款 第五代 301km 磷酸铁锂 四门版 进阶款", "range": 301, "battery": 25.1, "motor": 30, "curb": 860, "btype": "lfp", "L": 3.268, "W": 1.52, "H": 1.575, "wb": 2.19, "track": 1.286, "clearance": 0.12, "rim": 13, "tireW": 155, "chargePeak": 55, "taper": 0.96, "price": "4.98万", "aspect": 70, "chargeMinutes": 35.0, "chargeFrom": 30, "chargeTo": 80},
    "奔腾小马": {"version": "2027款 328km 橙意马 五门版", "range": 328, "battery": 27.19, "motor": 30, "curb": 885, "btype": "lfp", "L": 3.35, "W": 1.54, "H": 1.6, "wb": 2.215, "track": 1.31, "clearance": 0.13, "rim": 13, "tireW": 155, "chargePeak": 60, "taper": 0.96, "price": "4.99万", "aspect": 70, "chargeMinutes": 34.8, "chargeFrom": 30, "chargeTo": 80},
    "熊猫": {"version": "2026款 210km 熊猫卡丁宁德版", "range": 210, "battery": 17.2, "motor": 30, "curb": 815, "btype": "lfp", "L": 3.15, "W": 1.54, "H": 1.685, "wb": 2.015, "track": 1.313, "clearance": 0.125, "rim": 14, "tireW": 155, "chargePeak": 50, "taper": 0.96, "price": "4.99万", "aspect": 65, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "smart精灵#2": {"version": "2026款 Premium豪华版", "range": 410, "battery": 35.8, "motor": 60, "curb": 1130, "btype": "lfp", "L": 2.751, "W": 1.669, "H": 1.555, "wb": 1.875, "track": 1.462, "clearance": 0.12, "rim": 16, "tireW": 185, "chargePeak": 79, "taper": 0.96, "price": "10.29万", "aspect": 50, "chargeMinutes": 20.0, "chargeFrom": 10, "chargeTo": 80},
    "长安Lumin": {"version": "2026款 宝藏版 301km 臻爱米（宁德）", "range": 301, "battery": 28.08, "motor": 35, "curb": 930, "btype": "lfp", "L": 3.293, "W": 1.7, "H": 1.545, "wb": 1.98, "track": 1.478, "clearance": 0.125, "rim": 14, "tireW": 165, "chargePeak": 62, "taper": 0.96, "price": "5.89万", "aspect": 70, "chargeMinutes": 35.0, "chargeFrom": 30, "chargeTo": 80},
    "拾月": {"version": "2026款  Mate 405km国轩 踏浪版", "range": 405, "battery": 39.33, "motor": 40, "curb": 1212, "btype": "lfp", "L": 3.72, "W": 1.7, "H": 1.599, "wb": 2.52, "track": 1.458, "clearance": null, "rim": 15, "tireW": 165, "chargePeak": 87, "taper": 0.96, "price": "6.99万", "aspect": 65, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "易至EV2": {"version": "2027款 舒适型", "range": 201, "battery": 15.88, "motor": 30, "curb": 890, "btype": "lfp", "L": 3.5, "W": 1.646, "H": 1.46, "wb": 2.34, "track": 1.42, "clearance": null, "rim": 14, "tireW": 165, "chargePeak": 50, "taper": 0.96, "price": "4.19万", "aspect": 65, "chargeMinutes": 35.0, "chargeFrom": 30, "chargeTo": 80},
    "埃尚": {"version": "2026款 潮趣版", "range": 220, "battery": 17.65, "motor": 35, "curb": 890, "btype": "lfp", "L": 3.285, "W": 1.708, "H": 1.55, "wb": 1.98, "track": 1.496, "clearance": null, "rim": 14, "tireW": 165, "chargePeak": 50, "taper": 0.96, "price": "3.98万", "aspect": 70},
    "凌宝Uni": {"version": "2025款 微甜版", "range": 121, "battery": 11.52, "motor": 20, "curb": 710, "btype": "lfp", "L": 2.93, "W": 1.517, "H": 1.62, "wb": 1.94, "track": 1.29, "clearance": 0.148, "rim": 12, "tireW": 145, "chargePeak": 50, "taper": 0.96, "price": "3.48万", "aspect": 70},
    "凌宝BOX": {"version": "2025款 金芒版", "range": 320, "battery": 31.2, "motor": 35, "curb": 1015, "btype": "lfp", "L": 3.584, "W": 1.475, "H": 1.666, "wb": 2.455, "track": 1.298, "clearance": 0.14, "rim": 14, "tireW": 165, "chargePeak": 69, "taper": 0.96, "price": "6.19万", "aspect": 65, "chargeMinutes": 40.0, "chargeFrom": 30, "chargeTo": 80},
    "星愿": {"version": "2026款 480km 探索版", "range": 480, "battery": 47.14, "motor": 85, "curb": 1330, "btype": "lfp", "L": 4.135, "W": 1.805, "H": 1.57, "wb": 2.65, "track": 1.565, "clearance": null, "rim": 16, "tireW": 205, "chargePeak": 104, "taper": 0.96, "price": "8.68万", "aspect": 60, "chargeMinutes": 19.0, "chargeFrom": 30, "chargeTo": 80},
    "海豚": {"version": "2025款 智驾版 520KM骑士版", "range": 520, "battery": 60.48, "motor": 150, "curb": 1600, "btype": "lfp", "L": 4.28, "W": 1.77, "H": 1.57, "wb": 2.7, "track": 1.53, "clearance": null, "rim": 17, "tireW": 205, "chargePeak": 133, "taper": 0.96, "price": "12.58万", "aspect": 50, "chargeMinutes": 25.0, "chargeFrom": 30, "chargeTo": 80},
    "缤果Pro": {"version": "2026款 403km 尊享款", "range": 403, "battery": 37.9, "motor": 65, "curb": 1270, "btype": "lfp", "L": 4.05, "W": 1.758, "H": 1.58, "wb": 2.56, "track": 1.515, "clearance": null, "rim": 16, "tireW": 195, "chargePeak": 83, "taper": 0.96, "price": "6.48万", "aspect": 60, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "奇瑞QQ3EV": {"version": "2026款 420热爱版", "range": 420, "battery": 41.28, "motor": 90, "curb": 1360, "btype": "lfp", "L": 4.195, "W": 1.811, "H": 1.573, "wb": 2.7, "track": 1.562, "clearance": 0.128, "rim": 16, "tireW": 205, "chargePeak": 91, "taper": 0.96, "price": "6.89万", "aspect": 60, "chargeMinutes": 16.5, "chargeFrom": 30, "chargeTo": 80},
    "极狐 贝塔T1": {"version": "2026款 550PRO", "range": 550, "battery": 55.6, "motor": 95, "curb": 1540, "btype": "lfp", "L": 4.375, "W": 1.86, "H": 1.572, "wb": 2.77, "track": 1.605, "clearance": null, "rim": 17, "tireW": 215, "chargePeak": 122, "taper": 0.96, "price": "7.78万", "aspect": 55, "chargeMinutes": 21.9, "chargeFrom": 30, "chargeTo": 80},
    "海鸥": {"version": "2027款 自在版", "range": 420, "battery": 39.2, "motor": 95, "curb": 1255, "btype": "lfp", "L": 4.205, "W": 1.81, "H": 1.57, "wb": 2.65, "track": 1.57, "clearance": null, "rim": 16, "tireW": 205, "chargePeak": 86, "taper": 0.96, "price": "7.59万", "aspect": 60, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "firefly萤火虫": {"version": "2026款 560km 自在版", "range": 560, "battery": 60.0, "motor": 120, "curb": 1492, "btype": "nmc", "L": 4.003, "W": 1.781, "H": 1.557, "wb": 2.615, "track": 1.536, "clearance": 0.142, "rim": 18, "tireW": 215, "chargePeak": 180, "taper": 1.04, "price": "13.68万", "aspect": 50, "chargeMinutes": 33.0, "chargeFrom": 10, "chargeTo": 80},
    "零跑A05": {"version": "2027款 510悦享版", "range": 510, "battery": 53.0, "motor": 90, "curb": 1420, "btype": "lfp", "L": 4.2, "W": 1.8, "H": 1.56, "wb": 2.605, "track": 1.525, "clearance": null, "rim": 16, "tireW": 205, "chargePeak": 117, "taper": 0.96, "price": "7.59万", "aspect": 55, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "缤果S": {"version": "2026款 525km 旗舰款", "range": 525, "battery": 52.9, "motor": 75, "curb": 1395, "btype": "lfp", "L": 4.265, "W": 1.785, "H": 1.6, "wb": 2.61, "track": 1.515, "clearance": 0.14, "rim": 16, "tireW": 205, "chargePeak": 116, "taper": 0.96, "price": "8.98万", "aspect": 60, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "长城欧拉好猫": {"version": "2025款 430km 豪华型", "range": 430, "battery": 45.9, "motor": 126, "curb": 1570, "btype": "lfp", "L": 4.242, "W": 1.825, "H": 1.632, "wb": 2.65, "track": 1.567, "clearance": 0.12, "rim": 18, "tireW": 225, "chargePeak": 101, "taper": 0.96, "price": "9.38万", "aspect": 55, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "MG4": {"version": "2026款 改款 530 智趣版", "range": 530, "battery": 53.9, "motor": 120, "curb": 1485, "btype": "lfp", "L": 4.395, "W": 1.842, "H": 1.551, "wb": 2.75, "track": 1.547, "clearance": 0.118, "rim": 17, "tireW": 205, "chargePeak": 119, "taper": 0.96, "price": "9.68万", "aspect": 50, "chargeMinutes": 21.0, "chargeFrom": 30, "chargeTo": 80},
    "小鹏MONA M03": {"version": "2026款 640 超长续航 Plus版", "range": 640, "battery": 62.2, "motor": 160, "curb": 1739, "btype": "lfp", "L": 4.785, "W": 1.896, "H": 1.445, "wb": 2.815, "track": 1.628, "clearance": 0.122, "rim": 18, "tireW": 215, "chargePeak": 137, "taper": 0.96, "price": "12.98万", "aspect": 50, "chargeMinutes": 26.0, "chargeFrom": 30, "chargeTo": 80},
    "零跑B01": {"version": "2027款 670悦享版", "range": 670, "battery": 69.7, "motor": 185, "curb": 1745, "btype": "lfp", "L": 4.77, "W": 1.88, "H": 1.49, "wb": 2.735, "track": 1.6, "clearance": 0.116, "rim": 18, "tireW": 225, "chargePeak": 153, "taper": 0.96, "price": "10.98万", "aspect": 45, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "AION RT": {"version": "2027款 710智豪版", "range": 710, "battery": 70.1, "motor": 165, "curb": 1730, "btype": "lfp", "L": 4.865, "W": 1.875, "H": 1.52, "wb": 2.775, "track": 1.604, "clearance": 0.12, "rim": 17, "tireW": 215, "chargePeak": 154, "taper": 0.96, "price": "11.98万", "aspect": 55, "chargeMinutes": 24.0, "chargeFrom": 30, "chargeTo": 80},
    "零跑Lafa5": {"version": "2027款 640 Pro", "range": 640, "battery": 69.7, "motor": 185, "curb": 1750, "btype": "lfp", "L": 4.43, "W": 1.88, "H": 1.51, "wb": 2.735, "track": 1.609, "clearance": null, "rim": 19, "tireW": 225, "chargePeak": 153, "taper": 0.96, "price": "11.18万", "aspect": 45, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "秦PLUS": {"version": "2025款 智驾版 510KM 进取型", "range": 510, "battery": 57.6, "motor": 100, "curb": 1614, "btype": "lfp", "L": 4.795, "W": 1.837, "H": 1.515, "wb": 2.718, "track": 1.58, "clearance": null, "rim": 17, "tireW": 215, "chargePeak": 127, "taper": 0.96, "price": "9.98万", "aspect": 55, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "AION UT": {"version": "2027款 530 宁德版", "range": 530, "battery": 56.684, "motor": 100, "curb": 1600, "btype": "lfp", "L": 4.27, "W": 1.85, "H": 1.575, "wb": 2.75, "track": 1.6, "clearance": null, "rim": 16, "tireW": 215, "chargePeak": 125, "taper": 0.96, "price": "8.68万", "aspect": 60, "chargeMinutes": 24.0, "chargeFrom": 30, "chargeTo": 80},
    "荣威D6": {"version": "2026款 520km 舒享版", "range": 520, "battery": 53.95, "motor": 120, "curb": 1485, "btype": "lfp", "L": 4.792, "W": 1.828, "H": 1.496, "wb": 2.75, "track": 1.547, "clearance": 0.117, "rim": 17, "tireW": 205, "chargePeak": 119, "taper": 0.96, "price": "11.48万", "aspect": 50, "chargeMinutes": 21.0, "chargeFrom": 30, "chargeTo": 80},
    "比亚迪e5": {"version": "2026款 530KM 出租版", "range": 530, "battery": 57.6, "motor": 100, "curb": 1595, "btype": "lfp", "L": 4.805, "W": 1.837, "H": 1.53, "wb": 2.718, "track": 1.58, "clearance": null, "rim": 16, "tireW": 225, "chargePeak": 127, "taper": 0.96, "price": "13.08万", "aspect": 60, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "AION S": {"version": "2024款 MAX 80 星耀版 三元锂", "range": 610, "battery": 67.9, "motor": 150, "curb": 1660, "btype": "nmc", "L": 4.863, "W": 1.89, "H": 1.515, "wb": 2.76, "track": 1.601, "clearance": null, "rim": 17, "tireW": 215, "chargePeak": 204, "taper": 1.04, "price": "14.99万", "aspect": 55, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "Model 3": {"version": "2027款 长续航后轮驱动版", "range": 830, "battery": 78.4, "motor": 225, "curb": 1760, "btype": "nmc", "L": 4.72, "W": 1.848, "H": 1.442, "wb": 2.875, "track": 1.584, "clearance": 0.138, "rim": 18, "tireW": 235, "chargePeak": 235, "taper": 1.04, "price": "25.95万", "aspect": 45, "chargeFrom": 20, "chargeTo": 80},
    "MG 07": {"version": "2026款 845 激光雷达版", "range": 845, "battery": 91.0, "motor": 235, "curb": 1863, "btype": "nmc", "L": 4.886, "W": 1.9, "H": 1.485, "wb": 2.825, "track": 1.642, "clearance": 0.128, "rim": 19, "tireW": 235, "chargePeak": 273, "taper": 1.04, "price": "14.99万", "aspect": 45, "chargeMinutes": 12.0, "chargeFrom": 30, "chargeTo": 80},
    "极狐 贝塔S3": {"version": "2026款 660 ULTRA", "range": 660, "battery": 65.8, "motor": 159, "curb": 1700, "btype": "lfp", "L": 4.916, "W": 1.9, "H": 1.48, "wb": 2.876, "track": 1.653, "clearance": 0.129, "rim": 18, "tireW": 215, "chargePeak": 145, "taper": 0.96, "price": "11.28万", "aspect": 50, "chargeMinutes": 21.0, "chargeFrom": 30, "chargeTo": 80},
    "海豹06": {"version": "2027款 630智享型", "range": 630, "battery": 64.315, "motor": 240, "curb": 1795, "btype": "lfp", "L": 4.87, "W": 1.89, "H": 1.495, "wb": 2.82, "track": 1.62, "clearance": null, "rim": 17, "tireW": 225, "chargePeak": 141, "taper": 0.96, "price": "13.29万", "aspect": 55, "chargeMinutes": 9.0, "chargeFrom": 10, "chargeTo": 97},
    "深蓝L06": {"version": "2027款 670Max", "range": 670, "battery": 68.82, "motor": 200, "curb": 1785, "btype": "lfp", "L": 4.83, "W": 1.905, "H": 1.48, "wb": 2.9, "track": 1.64, "clearance": null, "rim": 18, "tireW": 225, "chargePeak": 151, "taper": 0.96, "price": "12.79万", "aspect": 50, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "极狐 阿尔法S5": {"version": "2027款 750Max激光神行版", "range": 750, "battery": 74.4, "motor": 227, "curb": 1995, "btype": "lfp", "L": 4.886, "W": 1.93, "H": 1.48, "wb": 2.9, "track": 1.649, "clearance": 0.124, "rim": 19, "tireW": 245, "chargePeak": 164, "taper": 0.96, "price": "14.48万", "aspect": 45, "chargeMinutes": 9.0, "chargeFrom": 30, "chargeTo": 80},
    "秦MAX": {"version": "2026款 630KM超越型", "range": 630, "battery": 64.315, "motor": 240, "curb": 1795, "btype": "lfp", "L": 4.866, "W": 1.88, "H": 1.495, "wb": 2.82, "track": 1.62, "clearance": null, "rim": 17, "tireW": 225, "chargePeak": 141, "taper": 0.96, "price": "13.29万", "aspect": 55, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "捷达M6": {"version": "2027款 555 Max", "range": 555, "battery": 51.9, "motor": 145, "curb": 1628, "btype": "lfp", "L": 4.806, "W": 1.868, "H": 1.5, "wb": 2.82, "track": 1.623, "clearance": null, "rim": 18, "tireW": 215, "chargePeak": 114, "taper": 0.96, "price": "8.98万", "aspect": 50, "chargeMinutes": 25.0, "chargeFrom": 30, "chargeTo": 80},
    "极氪007GT": {"version": "2026款 长续航后驱Max版 103kWh", "range": 880, "battery": 103.0, "motor": 370, "curb": 2210, "btype": "nmc", "L": 4.858, "W": 1.9, "H": 1.46, "wb": 2.925, "track": 1.643, "clearance": null, "rim": 19, "tireW": 245, "chargePeak": 309, "taper": 1.04, "price": "22.39万", "aspect": 45, "chargeMinutes": 10.0, "chargeFrom": 10, "chargeTo": 80},
    "银河A7 EV": {"version": "2026款 550km 尊享版", "range": 550, "battery": 58.05, "motor": 160, "curb": 1633, "btype": "lfp", "L": 4.935, "W": 1.905, "H": 1.5, "wb": 2.845, "track": 1.64, "clearance": 0.125, "rim": 17, "tireW": 215, "chargePeak": 128, "taper": 0.96, "price": "11.28万", "aspect": 60, "chargeMinutes": 20.0, "chargeFrom": 30, "chargeTo": 80},
    "小米SU7": {"version": "2026款 后驱Pro版", "range": 902, "battery": 96.3, "motor": 235, "curb": 2180, "btype": "lfp", "L": 4.997, "W": 1.963, "H": 1.445, "wb": 3.0, "track": 1.688, "clearance": 0.134, "rim": 19, "tireW": 245, "chargePeak": 212, "taper": 0.96, "price": "24.99万", "aspect": 45, "chargeMinutes": 21.0, "chargeFrom": 10, "chargeTo": 80},
    "银河TT": {"version": "2026款 725 后驱旗舰", "range": 725, "battery": 75.2, "motor": 245, "curb": 1980, "btype": "lfp", "L": 4.999, "W": 1.919, "H": 1.479, "wb": 2.92, "track": 1.647, "clearance": null, "rim": 19, "tireW": 245, "chargePeak": 165, "taper": 0.96, "price": "16.99万", "aspect": 45, "chargeMinutes": 11.6, "chargeFrom": 10, "chargeTo": 80},
    "方程S": {"version": "2026款 900KM 云辇A后驱版", "range": 900, "battery": 92.093, "motor": 300, "curb": 2140, "btype": "lfp", "L": 5.06, "W": 1.967, "H": 1.458, "wb": 2.96, "track": 1.688, "clearance": null, "rim": 19, "tireW": 245, "chargePeak": 203, "taper": 0.96, "price": "20.99万", "aspect": 45, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "海豹08": {"version": "2026款 905KM旗舰型", "range": 905, "battery": 92.093, "motor": 320, "curb": 2160, "btype": "lfp", "L": 5.15, "W": 1.999, "H": 1.505, "wb": 3.03, "track": 1.722, "clearance": null, "rim": 19, "tireW": 245, "chargePeak": 203, "taper": 0.96, "price": "21.69万", "aspect": 45, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "海豹07": {"version": "2027款 775KM尊享型", "range": 775, "battery": 76.744, "motor": 245, "curb": 1975, "btype": "lfp", "L": 5.08, "W": 1.96, "H": 1.495, "wb": 2.96, "track": 1.69, "clearance": null, "rim": 18, "tireW": 245, "chargePeak": 169, "taper": 0.96, "price": "14.99万", "aspect": 50, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "尚界Z7": {"version": "2026款 Max+", "range": 905, "battery": 100.0, "motor": 264, "curb": 2210, "btype": "nmc", "L": 5.036, "W": 1.976, "H": 1.445, "wb": 3.0, "track": 1.718, "clearance": 0.132, "rim": 19, "tireW": 245, "chargePeak": 300, "taper": 1.04, "price": "24.98万", "aspect": 50, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "领克10": {"version": "2026款 816 兆瓦智充Ultra", "range": 816, "battery": 95.0, "motor": 370, "curb": 2317, "btype": "lfp", "L": 5.05, "W": 1.966, "H": 1.468, "wb": 3.005, "track": 1.708, "clearance": null, "rim": 19, "tireW": 245, "chargePeak": 209, "taper": 0.96, "price": "20.59万", "aspect": 50, "chargeMinutes": 5.5, "chargeFrom": 10, "chargeTo": 80},
    "日产N7": {"version": "2026款 625 Pro 黑骑士", "range": 635, "battery": 73.0, "motor": 200, "curb": 1949, "btype": "lfp", "L": 4.967, "W": 1.895, "H": 1.492, "wb": 2.915, "track": 1.639, "clearance": 0.123, "rim": 19, "tireW": 235, "chargePeak": 161, "taper": 0.96, "price": "14.89万", "aspect": 45, "chargeMinutes": 14.0, "chargeFrom": 30, "chargeTo": 80},
    "铂智7": {"version": "2026款 710 Ultra激光雷达版", "range": 710, "battery": 88.13, "motor": 207, "curb": 2255, "btype": "lfp", "L": 5.13, "W": 1.965, "H": 1.491, "wb": 3.02, "track": 1.706, "clearance": null, "rim": 20, "tireW": 245, "chargePeak": 194, "taper": 0.96, "price": "22.98万", "aspect": 45, "chargeMinutes": 24.0, "chargeFrom": 30, "chargeTo": 80},
    "腾势Z9GT": {"version": "2026款 闪充旗舰型", "range": 1036, "battery": 122.5, "motor": 370, "curb": 2700, "btype": "lfp", "L": 5.18, "W": 1.99, "H": 1.49, "wb": 3.125, "track": 1.712, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 270, "taper": 0.96, "price": "29.98万", "aspect": 45, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "大汉": {"version": "2026款 1008KM后驱激光雷达尊享型", "range": 1008, "battery": 102.3, "motor": 370, "curb": 2260, "btype": "lfp", "L": 5.256, "W": 1.999, "H": 1.51, "wb": 3.13, "track": 1.72, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 225, "taper": 0.96, "price": "23.59万", "aspect": 45, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "仰望U7": {"version": "2026款 五座豪华版", "range": 1006, "battery": 150.01, "motor": 960, "curb": 3120, "btype": "lfp", "L": 5.265, "W": 1.998, "H": 1.517, "wb": 3.16, "track": 1.714, "clearance": null, "rim": 21, "tireW": 275, "chargePeak": 330, "taper": 0.96, "price": "65.8万", "aspect": 40, "chargeMinutes": 24.0, "chargeFrom": 10, "chargeTo": 97},
    "蔚来ET9": {"version": "2025款 102kWh", "range": 650, "battery": 102.0, "motor": 520, "curb": 2700, "btype": "nmc", "L": 5.325, "W": 2.017, "H": 1.621, "wb": 3.25, "track": 1.744, "clearance": 0.2, "rim": 22, "tireW": 255, "chargePeak": 306, "taper": 1.04, "price": "76.8万", "aspect": 45, "chargeFrom": 10, "chargeTo": 80},
    "尊界S800": {"version": "2026款 纯电 Grand Design 典藏大观 4座", "range": 780, "battery": 120.0, "motor": 390, "curb": 2870, "btype": "nmc", "L": 5.48, "W": 2.0, "H": 1.542, "wb": 3.37, "track": 1.723, "clearance": null, "rim": 21, "tireW": 265, "chargePeak": 360, "taper": 1.04, "price": "138.8万", "aspect": 40, "chargeMinutes": 20.0, "chargeFrom": 10, "chargeTo": 80},
    "元UP": {"version": "2027款 飞驰版 501KM超越型", "range": 501, "battery": 51.13, "motor": 70, "curb": 1560, "btype": "lfp", "L": 4.31, "W": 1.83, "H": 1.675, "wb": 2.62, "track": 1.57, "clearance": null, "rim": 17, "tireW": 215, "chargePeak": 112, "taper": 0.96, "price": "9.48万", "aspect": 60, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "零跑A10": {"version": "2026款 505悦享版", "range": 505, "battery": 53.0, "motor": 90, "curb": 1460, "btype": "lfp", "L": 4.27, "W": 1.81, "H": 1.635, "wb": 2.605, "track": 1.525, "clearance": null, "rim": 18, "tireW": 215, "chargePeak": 117, "taper": 0.96, "price": "7.68万", "aspect": 50, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "smart精灵#1": {"version": "2026款 灵动新奢版", "range": 570, "battery": 66.0, "motor": 250, "curb": 1800, "btype": "nmc", "L": 4.27, "W": 1.822, "H": 1.636, "wb": 2.75, "track": 1.587, "clearance": 0.16, "rim": 19, "tireW": 235, "chargePeak": 198, "taper": 1.04, "price": "19.99万", "aspect": 45, "chargeMinutes": 30.0, "chargeFrom": 10, "chargeTo": 80},
    "宝骏悦也Plus": {"version": "2026款 501km旗舰版", "range": 501, "battery": 54.0, "motor": 75, "curb": 1410, "btype": "lfp", "L": 3.996, "W": 1.76, "H": 1.726, "wb": 2.56, "track": 1.518, "clearance": null, "rim": 16, "tireW": 205, "chargePeak": 119, "taper": 0.96, "price": "9.58万", "aspect": 60, "chargeMinutes": 30.0, "chargeFrom": 30, "chargeTo": 80},
    "沃尔沃EX30": {"version": "2026款 后驱长续航版Ultra", "range": 590, "battery": 66.0, "motor": 200, "curb": 1770, "btype": "nmc", "L": 4.233, "W": 1.838, "H": 1.555, "wb": 2.65, "track": 1.593, "clearance": null, "rim": 19, "tireW": 245, "chargePeak": 198, "taper": 1.04, "price": "23.28万", "aspect": 45, "chargeMinutes": 28.0, "chargeFrom": 10, "chargeTo": 80},
    "纳米06": {"version": "2026款 智趣版 471 Air", "range": 471, "battery": 51.87, "motor": 135, "curb": 1550, "btype": "lfp", "L": 4.306, "W": 1.868, "H": 1.63, "wb": 2.715, "track": 1.582, "clearance": null, "rim": 17, "tireW": 215, "chargePeak": 114, "taper": 0.96, "price": "9.99万", "aspect": 60, "chargeMinutes": 18.0, "chargeFrom": 30, "chargeTo": 80},
    "长安启源Q05": {"version": "2027款 506 乐享版", "range": 506, "battery": 51.9, "motor": 120, "curb": 1515, "btype": "lfp", "L": 4.435, "W": 1.855, "H": 1.6, "wb": 2.735, "track": 1.585, "clearance": null, "rim": 17, "tireW": 225, "chargePeak": 114, "taper": 0.96, "price": "8.99万", "aspect": 60, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "元PLUS": {"version": "2026款 630KM 超越型", "range": 630, "battery": 68.547, "motor": 240, "curb": 1840, "btype": "lfp", "L": 4.665, "W": 1.895, "H": 1.675, "wb": 2.77, "track": 1.617, "clearance": null, "rim": 19, "tireW": 235, "chargePeak": 151, "taper": 0.96, "price": "14.29万", "aspect": 50, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "零跑B10": {"version": "2027款 610悦享版", "range": 610, "battery": 69.7, "motor": 185, "curb": 1795, "btype": "lfp", "L": 4.515, "W": 1.885, "H": 1.655, "wb": 2.735, "track": 1.61, "clearance": 0.14, "rim": 18, "tireW": 225, "chargePeak": 153, "taper": 0.96, "price": "11.58万", "aspect": 50, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "AION i60": {"version": "2027款 700 长续航版", "range": 700, "battery": 77.65, "motor": 165, "curb": 1885, "btype": "lfp", "L": 4.685, "W": 1.854, "H": 1.66, "wb": 2.775, "track": 1.603, "clearance": 0.14, "rim": 18, "tireW": 215, "chargePeak": 171, "taper": 0.96, "price": "12.98万", "aspect": 55, "chargeMinutes": 22.0, "chargeFrom": 30, "chargeTo": 80},
    "小鹏MONA L03": {"version": "2026款 纯电 650 Plus", "range": 650, "battery": 69.0, "motor": 183, "curb": 1920, "btype": "lfp", "L": 4.65, "W": 1.92, "H": 1.6, "wb": 2.85, "track": 1.649, "clearance": null, "rim": 18, "tireW": 225, "chargePeak": 152, "taper": 0.96, "price": "13.38万", "aspect": 60, "chargeMinutes": 15.8, "chargeFrom": 30, "chargeTo": 80},
    "海狮05": {"version": "2026款 630智航版", "range": 630, "battery": 68.55, "motor": 240, "curb": 1840, "btype": "lfp", "L": 4.62, "W": 1.86, "H": 1.63, "wb": 2.77, "track": 1.565, "clearance": null, "rim": 18, "tireW": 235, "chargePeak": 151, "taper": 0.96, "price": "14.59万", "aspect": 50, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "深蓝S05": {"version": "2027款 620智臻版", "range": 620, "battery": 68.82, "motor": 200, "curb": 1856, "btype": "lfp", "L": 4.62, "W": 1.9, "H": 1.6, "wb": 2.88, "track": 1.633, "clearance": null, "rim": 18, "tireW": 225, "chargePeak": 151, "taper": 0.96, "price": "13.99万", "aspect": 60, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "铂智3X": {"version": "2026款 610 Max", "range": 610, "battery": 67.92, "motor": 165, "curb": 1835, "btype": "lfp", "L": 4.6, "W": 1.85, "H": 1.645, "wb": 2.765, "track": 1.6, "clearance": 0.14, "rim": 19, "tireW": 225, "chargePeak": 149, "taper": 0.96, "price": "15.98万", "aspect": 45, "chargeMinutes": 24.0, "chargeFrom": 30, "chargeTo": 80},
    "银河E5": {"version": "2027款 635 智充探索+版", "range": 635, "battery": 70.01, "motor": 245, "curb": 1830, "btype": "lfp", "L": 4.63, "W": 1.92, "H": 1.67, "wb": 2.745, "track": 1.625, "clearance": null, "rim": 18, "tireW": 225, "chargePeak": 154, "taper": 0.96, "price": "13.58万", "aspect": 55},
    "钛3": {"version": "2026款 620KM 后驱闪充版", "range": 620, "battery": 75.6, "motor": 240, "curb": 2080, "btype": "lfp", "L": 4.605, "W": 1.9, "H": 1.72, "wb": 2.745, "track": 1.642, "clearance": null, "rim": 18, "tireW": 235, "chargePeak": 166, "taper": 0.96, "price": "15.38万", "aspect": 60, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "Model Y": {"version": "2027款 长续航后轮驱动版", "range": 821, "battery": 78.4, "motor": 225, "curb": 1891, "btype": "nmc", "L": 4.797, "W": 1.92, "H": 1.624, "wb": 2.89, "track": 1.636, "clearance": 0.138, "rim": 19, "tireW": 255, "chargePeak": 235, "taper": 1.04, "price": "28.85万", "aspect": 45, "chargeFrom": 20, "chargeTo": 80},
    "海狮06": {"version": "2026款 710远航版", "range": 710, "battery": 82.73, "motor": 270, "curb": 2080, "btype": "lfp", "L": 4.81, "W": 1.92, "H": 1.675, "wb": 2.82, "track": 1.653, "clearance": null, "rim": 19, "tireW": 235, "chargePeak": 182, "taper": 0.96, "price": "16.89万", "aspect": 55, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "小鹏MONA L05": {"version": "2027款 纯电 635 Max", "range": 635, "battery": 71.1, "motor": 183, "curb": 1995, "btype": "lfp", "L": 4.87, "W": 1.93, "H": 1.636, "wb": 2.94, "track": 1.649, "clearance": null, "rim": 18, "tireW": 225, "chargePeak": 156, "taper": 0.96, "price": "16.48万", "aspect": 60, "chargeMinutes": 15.8, "chargeFrom": 30, "chargeTo": 80},
    "零跑C10": {"version": "2027款 纯电版 660智享版", "range": 660, "battery": 81.9, "motor": 230, "curb": 2040, "btype": "lfp", "L": 4.749, "W": 1.9, "H": 1.68, "wb": 2.825, "track": 1.623, "clearance": 0.15, "rim": 18, "tireW": 235, "chargePeak": 180, "taper": 0.96, "price": "13.28万", "aspect": 55, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "ID.AURA T6": {"version": "2026款 660 Pro", "range": 660, "battery": 77.5, "motor": 170, "curb": 2126, "btype": "lfp", "L": 4.811, "W": 1.879, "H": 1.648, "wb": 2.836, "track": 1.592, "clearance": 0.146, "rim": 19, "tireW": 255, "chargePeak": 170, "taper": 0.96, "price": "13.99万", "aspect": 50, "chargeMinutes": 22.0, "chargeFrom": 30, "chargeTo": 80},
    "长安启源Q06": {"version": "2027款 700 智享型", "range": 700, "battery": 80.02, "motor": 245, "curb": 2020, "btype": "lfp", "L": 4.837, "W": 1.97, "H": 1.67, "wb": 2.94, "track": 1.713, "clearance": null, "rim": 19, "tireW": 245, "chargePeak": 176, "taper": 0.96, "price": "15.99万", "aspect": 55, "chargeMinutes": 9.0, "chargeFrom": 30, "chargeTo": 80},
    "宋Ultra": {"version": "2026款 710KM超越型", "range": 710, "battery": 82.7, "motor": 270, "curb": 2050, "btype": "lfp", "L": 4.85, "W": 1.91, "H": 1.67, "wb": 2.84, "track": 1.639, "clearance": null, "rim": 19, "tireW": 235, "chargePeak": 182, "taper": 0.96, "price": "16.99万", "aspect": 50, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "极氪7X": {"version": "2026款 103kWh后驱 Max版", "range": 802, "battery": 103.0, "motor": 370, "curb": 2350, "btype": "nmc", "L": 4.825, "W": 1.93, "H": 1.666, "wb": 2.925, "track": 1.651, "clearance": 0.197, "rim": 19, "tireW": 255, "chargePeak": 309, "taper": 1.04, "price": "24.98万", "aspect": 50, "chargeMinutes": 10.0, "chargeFrom": 10, "chargeTo": 80},
    "零跑C11": {"version": "2027款 纯电版 640智享版", "range": 640, "battery": 81.9, "motor": 220, "curb": 2110, "btype": "lfp", "L": 4.78, "W": 1.905, "H": 1.658, "wb": 2.93, "track": 1.6, "clearance": 0.152, "rim": 20, "tireW": 255, "chargePeak": 180, "taper": 0.96, "price": "14.38万", "aspect": 45, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "深蓝S07": {"version": "2026款 725智行AI激光版", "range": 725, "battery": 86.7, "motor": 210, "curb": 2120, "btype": "lfp", "L": 4.75, "W": 1.93, "H": 1.625, "wb": 2.9, "track": 1.645, "clearance": null, "rim": 19, "tireW": 235, "chargePeak": 191, "taper": 0.96, "price": "16.59万", "aspect": 55, "chargeMinutes": 9.0, "chargeFrom": 30, "chargeTo": 80},
    "理想i6": {"version": "2026款 两驱 标准版", "range": 780, "battery": 96.0, "motor": 250, "curb": 2395, "btype": "lfp", "L": 4.95, "W": 1.935, "H": 1.655, "wb": 3.0, "track": 1.658, "clearance": 0.154, "rim": 20, "tireW": 255, "chargePeak": 211, "taper": 0.96, "price": "24.98万", "aspect": 50},
    "钛7": {"version": "2026款 755KM后驱闪充版", "range": 755, "battery": 105.7, "motor": 300, "curb": 2500, "btype": "lfp", "L": 4.999, "W": 1.995, "H": 1.865, "wb": 2.92, "track": 1.71, "clearance": null, "rim": 19, "tireW": 255, "chargePeak": 233, "taper": 0.96, "price": "20.98万", "aspect": 55, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "极狐 阿尔法T7": {"version": "2026款 纯电 715 MAX", "range": 715, "battery": 84.8, "motor": 227, "curb": 2050, "btype": "lfp", "L": 5.02, "W": 1.996, "H": 1.685, "wb": 3.04, "track": 1.706, "clearance": 0.145, "rim": 19, "tireW": 245, "chargePeak": 187, "taper": 0.96, "price": "15.38万", "aspect": 55, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "小米YU7": {"version": "2025款 后驱长续航版", "range": 835, "battery": 96.3, "motor": 235, "curb": 2315, "btype": "lfp", "L": 4.999, "W": 1.996, "H": 1.608, "wb": 3.0, "track": 1.702, "clearance": 0.15, "rim": 19, "tireW": 245, "chargePeak": 212, "taper": 0.96, "price": "25.35万", "aspect": 55, "chargeMinutes": 21.0, "chargeFrom": 10, "chargeTo": 80},
    "北汽星钽5X": {"version": "2027款 625km 标准版", "range": 625, "battery": 81.9, "motor": 227, "curb": 2135, "btype": "lfp", "L": 4.865, "W": 2.0, "H": 1.91, "wb": 2.875, "track": 1.729, "clearance": null, "rim": 19, "tireW": 255, "chargePeak": 180, "taper": 0.96, "price": "12.99万", "aspect": 60, "chargeMinutes": 14.5, "chargeFrom": 30, "chargeTo": 80},
    "问界M6": {"version": "2026款 纯电 Max+ 长续航版", "range": 715, "battery": 100.0, "motor": 227, "curb": 2395, "btype": "nmc", "L": 4.96, "W": 1.985, "H": 1.736, "wb": 2.95, "track": 1.707, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 300, "taper": 1.04, "price": "27.98万", "aspect": 50, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "海狮08": {"version": "2026款 900KM 5座 尊荣型", "range": 900, "battery": 115.072, "motor": 370, "curb": 2595, "btype": "lfp", "L": 5.115, "W": 1.999, "H": 1.8, "wb": 3.03, "track": 1.723, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 253, "taper": 0.96, "price": "23.99万", "aspect": 50, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "零跑C16": {"version": "2027款 纯电版 630尊享版 五座", "range": 630, "battery": 81.9, "motor": 230, "curb": 2160, "btype": "lfp", "L": 4.925, "W": 1.905, "H": 1.77, "wb": 2.825, "track": 1.625, "clearance": 0.175, "rim": 20, "tireW": 235, "chargePeak": 180, "taper": 0.96, "price": "15.28万", "aspect": 55, "chargeMinutes": 16.0, "chargeFrom": 30, "chargeTo": 80},
    "小鹏G9L": {"version": "2026款 纯电 755 四驱Ultra旗舰版", "range": 755, "battery": 110.0, "motor": 430, "curb": 2740, "btype": "nmc", "L": 5.12, "W": 1.999, "H": 1.782, "wb": 3.1, "track": 1.737, "clearance": 0.226, "rim": 20, "tireW": 255, "chargePeak": 330, "taper": 1.04, "price": "31.98万", "aspect": 50, "chargeMinutes": 11.7, "chargeFrom": 10, "chargeTo": 80},
    "岚图追光S": {"version": "2026款 四激光后驱Ultra", "range": 740, "battery": 98.0, "motor": 300, "curb": 2465, "btype": "lfp", "L": 5.05, "W": 1.998, "H": 1.656, "wb": 3.0, "track": 1.722, "clearance": null, "rim": 21, "tireW": 255, "chargePeak": 216, "taper": 0.96, "price": "25.59万", "aspect": 50, "chargeMinutes": 10.0, "chargeFrom": 20, "chargeTo": 80},
    "大唐": {"version": "2026款 950KM后驱激光雷达旗舰型", "range": 950, "battery": 130.1, "motor": 370, "curb": 2805, "btype": "lfp", "L": 5.263, "W": 1.999, "H": 1.79, "wb": 3.13, "track": 1.72, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 286, "taper": 0.96, "price": "26.99万", "aspect": 50, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "蔚来ES8": {"version": "2026款 五座行政豪华版", "range": 655, "battery": 102.0, "motor": 520, "curb": 2590, "btype": "nmc", "L": 5.28, "W": 2.01, "H": 1.8, "wb": 3.13, "track": 1.726, "clearance": 0.165, "rim": 21, "tireW": 265, "chargePeak": 306, "taper": 1.04, "price": "38.28万", "aspect": 45},
    "蔚来ES9": {"version": "2026款 行政豪华版 6座通道", "range": 620, "battery": 102.0, "motor": 520, "curb": 2845, "btype": "nmc", "L": 5.365, "W": 2.029, "H": 1.87, "wb": 3.25, "track": 1.744, "clearance": 0.166, "rim": 21, "tireW": 265, "chargePeak": 306, "taper": 1.04, "price": "49.8万", "aspect": 50},
    "理想i9": {"version": "2026款 Home", "range": 705, "battery": 101.0, "motor": 400, "curb": 2745, "btype": "nmc", "L": 5.225, "W": 1.97, "H": 1.752, "wb": 3.168, "track": 1.694, "clearance": null, "rim": 21, "tireW": 265, "chargePeak": 303, "taper": 1.04, "price": "36.98万", "aspect": 45},
    "乐道L80": {"version": "2026款 Pro", "range": 615, "battery": 85.0, "motor": 340, "curb": 2270, "btype": "nmc", "L": 5.145, "W": 1.998, "H": 1.766, "wb": 3.11, "track": 1.718, "clearance": 0.165, "rim": 20, "tireW": 255, "chargePeak": 255, "taper": 1.04, "price": "24.28万", "aspect": 55, "chargeMinutes": 25.0, "chargeFrom": 10, "chargeTo": 80},
    "问界M8": {"version": "2027款 纯电 后驱Ultra 五座", "range": 800, "battery": 120.0, "motor": 227, "curb": 2680, "btype": "nmc", "L": 5.19, "W": 1.999, "H": 1.795, "wb": 3.105, "track": 1.722, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 360, "taper": 1.04, "price": "44.98万", "aspect": 50, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "乐道L90": {"version": "2025款 六座版Pro", "range": 605, "battery": 85.0, "motor": 340, "curb": 2250, "btype": "nmc", "L": 5.145, "W": 1.998, "H": 1.786, "wb": 3.11, "track": 1.718, "clearance": 0.165, "rim": 20, "tireW": 255, "chargePeak": 255, "taper": 1.04, "price": "26.58万", "aspect": 55, "chargeMinutes": 25.0, "chargeFrom": 10, "chargeTo": 80},
    "问界M9": {"version": "2026款 纯电 Max+ 五座版", "range": 750, "battery": 120.0, "motor": 497, "curb": 2945, "btype": "nmc", "L": 5.285, "W": 2.026, "H": 1.845, "wb": 3.125, "track": 1.735, "clearance": null, "rim": 21, "tireW": 265, "chargePeak": 360, "taper": 1.04, "price": "49.98万", "aspect": 50, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "小鹏GX": {"version": "2026款 纯电 750四驱Ultra旗舰版", "range": 750, "battery": 110.0, "motor": 430, "curb": 2820, "btype": "nmc", "L": 5.265, "W": 1.999, "H": 1.8, "wb": 3.115, "track": 1.737, "clearance": null, "rim": 21, "tireW": 265, "chargePeak": 330, "taper": 1.04, "price": "35.98万", "aspect": 45, "chargeMinutes": 11.7, "chargeFrom": 10, "chargeTo": 80},
    "享界G9": {"version": "2026款 纯电 Ultra 五座版", "range": 728, "battery": 120.0, "motor": 437, "curb": 2848, "btype": "nmc", "L": 5.206, "W": 2.05, "H": 1.897, "wb": 3.16, "track": 1.75, "clearance": null, "rim": 20, "tireW": 275, "chargePeak": 360, "taper": 1.04, "price": "47.98万", "aspect": 55, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "理想MEGA": {"version": "2026款 Home", "range": 710, "battery": 108.0, "motor": 413, "curb": 2925, "btype": "nmc", "L": 5.355, "W": 1.965, "H": 1.85, "wb": 3.3, "track": 1.716, "clearance": null, "rim": 18, "tireW": 245, "chargePeak": 324, "taper": 1.04, "price": "50.98万", "aspect": 60, "chargeMinutes": 10.0, "chargeFrom": 10, "chargeTo": 80},
    "星光730新能源": {"version": "2026款 500km 尊享型", "range": 500, "battery": 60.0, "motor": 100, "curb": 1810, "btype": "lfp", "L": 4.91, "W": 1.85, "H": 1.77, "wb": 2.91, "track": 1.57, "clearance": 0.15, "rim": 17, "tireW": 215, "chargePeak": 132, "taper": 0.96, "price": "11.78万", "aspect": 55, "chargeMinutes": 20.0, "chargeFrom": 30, "chargeTo": 80},
    "岚图梦想家": {"version": "2026款 梦想家9 Ultra", "range": 701, "battery": 120.0, "motor": 475, "curb": 3020, "btype": "nmc", "L": 5.325, "W": 1.998, "H": 1.805, "wb": 3.2, "track": 1.708, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 360, "taper": 1.04, "price": "42.99万", "aspect": 50, "chargeMinutes": 20.0, "chargeFrom": 20, "chargeTo": 80},
    "极氪009": {"version": "2026款 七座 Ultra版 两驱", "range": 740, "battery": 108.0, "motor": 310, "curb": 2850, "btype": "nmc", "L": 5.217, "W": 2.024, "H": 1.812, "wb": 3.205, "track": 1.708, "clearance": 0.142, "rim": 19, "tireW": 255, "chargePeak": 324, "taper": 1.04, "price": "43.98万", "aspect": 50, "chargeMinutes": 11.5, "chargeFrom": 10, "chargeTo": 80},
    "腾势D9": {"version": "2026款 闪充尊贵型", "range": 800, "battery": 115.0, "motor": 340, "curb": 2915, "btype": "lfp", "L": 5.25, "W": 1.96, "H": 1.9, "wb": 3.11, "track": 1.675, "clearance": 0.14, "rim": 18, "tireW": 235, "chargePeak": 253, "taper": 0.96, "price": "36.98万", "aspect": 60, "chargeMinutes": 5.0, "chargeFrom": 10, "chargeTo": 70},
    "零跑D99": {"version": "2026款 纯电700尊享版", "range": 700, "battery": 115.0, "motor": 410, "curb": 2825, "btype": "lfp", "L": 5.28, "W": 1.995, "H": 1.9, "wb": 3.11, "track": 1.712, "clearance": 0.145, "rim": 19, "tireW": 235, "chargePeak": 253, "taper": 0.96, "price": "25.98万", "aspect": 55, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "瑞风E3": {"version": "2026款 商贸版", "range": 520, "battery": 76.5, "motor": 85, "curb": 2035, "btype": "lfp", "L": 5.145, "W": 1.765, "H": 1.9, "wb": 3.11, "track": 1.488, "clearance": 0.145, "rim": 15, "tireW": 195, "chargePeak": 168, "taper": 0.96, "price": "13.49万", "aspect": 70, "chargeMinutes": 42.0, "chargeFrom": 15, "chargeTo": 80},
    "享界V8": {"version": "2026款 纯电 Max后驱", "range": 830, "battery": 120.0, "motor": 227, "curb": 2760, "btype": "nmc", "L": 5.335, "W": 2.005, "H": 1.825, "wb": 3.25, "track": 1.727, "clearance": null, "rim": 19, "tireW": 255, "chargePeak": 360, "taper": 1.04, "price": "34.98万", "aspect": 55, "chargeMinutes": 15.0, "chargeFrom": 30, "chargeTo": 80},
    "锐胜王牌M7新能源": {"version": "2026款 505KM 旗舰型 7座", "range": 505, "battery": 81.0, "motor": 170, "curb": 2210, "btype": "lfp", "L": 5.24, "W": 1.87, "H": 1.95, "wb": 3.2, "track": 1.61, "clearance": 0.15, "rim": 17, "tireW": 215, "chargePeak": 178, "taper": 0.96, "price": "16.68万", "aspect": 60, "chargeMinutes": 50.0, "chargeFrom": 20, "chargeTo": 90},
    "大家7": {"version": "2025款 森林加长续航版", "range": 605, "battery": 90.0, "motor": 180, "curb": 2280, "btype": "nmc", "L": 4.907, "W": 1.885, "H": 1.768, "wb": 2.975, "track": 1.623, "clearance": null, "rim": 18, "tireW": 225, "chargePeak": 270, "taper": 1.04, "price": "25.98万", "aspect": 55},
    "唐L EV": {"version": "2025款 EV 670km 后驱激光雷达尊享型", "range": 670, "battery": 100.53, "motor": 500, "curb": 2675, "btype": "lfp", "L": 5.04, "W": 1.996, "H": 1.76, "wb": 2.95, "track": 1.716, "clearance": null, "rim": 20, "tireW": 255, "chargePeak": 1000, "taper": 0.96, "price": "23.98万", "aspect": 50, "chargeMinutes": 6.0, "chargeFrom": 10, "chargeTo": 70}
  };
  function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  const SEG_STYLE_OVERRIDE = { '紧凑型车': ['sedan', 'hatch'], '中型车': ['sleek', 'sedan'], '中大型车': ['sleek', 'shooting'], '中型SUV': ['suv'], '中大型SUV': ['suv'], 'MPV': ['mpv'] };

  VL.PRESETS = {}; VL.SEGMENTS = []; VL.LIB_TREE = { hot: { id: 'hot', name: '热门', segments: [{ id: 'hot', name: '热门参照', ids: ['su7', 'tai7', 'modely', 'mega', 'zeekr009'] }] }, sedan: { id: 'sedan', name: '轿车', segments: [] }, suv: { id: 'suv', name: 'SUV', segments: [] }, mpv: { id: 'mpv', name: 'MPV', segments: [] } };
  let seq = 0;
  YD.forEach(seg => {
    const def = SEG_DEF[seg.s]; if (!def) return;
    const segObj = { id: def.id, name: seg.s, group: seg.g, ids: [] };
    seg.items.forEach((it, idx) => {
      const name = it[0], sales = it[1], price = it[2] || '', rank = idx + 1, id = 'm' + (++seq);
      const known = KS[name];
      let style, paint, L, W, H, wb, battery, motor, curb, cdKnown, btype, opts;
      if (known) { style = known[0]; paint = known[1]; L = known[2]; W = known[3]; H = known[4]; wb = known[5]; battery = known[6]; motor = known[7]; curb = known[8]; cdKnown = known[9]; btype = known[10]; opts = Object.assign({}, known[11] || {}); }
      else {
        const h = hashStr(name), f = k => ((h >> k) & 15) / 15; // 0..1 deterministic
        style = def.style; if (seg.s === '紧凑型车' && (h % 3 === 0)) style = 'hatch'; if (seg.s === '中大型车' && (h % 4 === 0)) style = 'shooting';
        paint = ['white', 'silver', 'ice', 'bayblue', 'ocean', 'graphite', 'lava', 'moss'][h % 8];
        L = +(def.L * (0.97 + f(1) * 0.07)).toFixed(3); W = +(def.W * (0.98 + f(2) * 0.04)).toFixed(3); H = +(def.H * (0.97 + f(3) * 0.06)).toFixed(3);
        wb = +(L * (0.585 + f(4) * 0.03)).toFixed(3); battery = Math.round(def.batt * (0.85 + f(5) * 0.35)); motor = Math.round(def.motor * (0.85 + f(6) * 0.4) / 5) * 5;
        curb = Math.round(def.curb * (0.95 + f(7) * 0.12) / 10) * 10; cdKnown = null; btype = (seg.g === 'mpv' || def.id === 'full' || def.id === 'suvFull') ? 'nmc' : 'lfp'; opts = { est: true };
        if (seg.s === '大型车' || seg.s === '大型SUV') { btype = 'nmc'; }
      }
      if (CD_DATA[name] != null) cdKnown = CD_DATA[name];
      const tr = VL.STYLE_TRAITS[style];
      const trd = TRIM_DATA[name] || {};
      if (trd.L != null) L = trd.L; if (trd.W != null) W = trd.W; if (trd.H != null) H = trd.H; if (trd.wb != null) wb = trd.wb;
      if (trd.battery != null) battery = trd.battery; if (trd.motor != null) motor = trd.motor; if (trd.curb != null) curb = trd.curb; if (trd.btype) btype = trd.btype;
      const td = TIRE_DATA[name] || {};
      const rimSize = trd.rim != null ? trd.rim : (td.rim != null ? td.rim : (opts.rim != null ? opts.rim : (def.rim != null ? def.rim : 18)));
      const tireW = trd.tireW != null ? trd.tireW : (td.tireW != null ? td.tireW : (opts.tireW != null ? opts.tireW : (def.tireW || 235)));
      const pressureBar = trd.pressureBar != null ? trd.pressureBar : (td.pressureBar != null ? td.pressureBar : (opts.pressureBar != null ? opts.pressureBar : (def.pressure || 2.5)));
      const aspectDef = def.aspect || 50;
      const wheelDia = (trd.aspect != null && trd.rim != null && trd.tireW != null) ? +((trd.rim * 25.4 + 2 * trd.aspect / 100 * trd.tireW) / 1000).toFixed(3) : (trd.wheelDia != null ? trd.wheelDia : (td.wheelDia != null ? td.wheelDia : (opts.wheelDia != null ? opts.wheelDia : +((rimSize * 25.4 + 2 * aspectDef / 100 * tireW) / 1000).toFixed(3))));
      const estRange = Math.round((battery / (btype === 'lfp' ? 0.110 : 0.120)) / 5) * 5;
      const version = trd.version || '2026款 长续航版';
      const rangeCLTC = trd.range != null ? trd.range : estRange;
      const chargePeakKW = trd.chargePeak != null ? trd.chargePeak : Math.round(clamp(battery * (btype === 'lfp' ? 2.2 : 3.0), 50, 520));
      const flash = trd.chargeMinutes != null && trd.chargeMinutes <= 9 && trd.chargeFrom === 10 && (trd.chargeTo === 70 || trd.chargeTo === 97);
      const chargeTaper = flash ? 'flash' : (trd.taper != null ? trd.taper : (btype === 'lfp' ? 0.96 : 1.04));
      const shape = Object.assign({ style, fastback: tr.fastback, hood: tr.hood, tumble: tr.tumble, wbRatio: +(wb / L).toFixed(5), trackRatio: tr.trackRatio, clearanceRatio: tr.clearanceRatio, wheelDiaRatio: +(wheelDia / H).toFixed(5) }, opts.shape || {});
      if (opts.traits) shape.overrides = Object.assign({}, opts.traits);
      const extras = Object.assign({ roofRails: false, rearBox: false, rugged: false }, opts.extras || {});
      const tire = opts.tire || (btype === 'lfp' && curb > 2300 ? 'comfort' : 'low');
      const wheelStyle = opts.wheelStyle || (/GT|性能|领克|极氪|仰望|腾势|问界|理想|钛|smart|沃尔沃/.test(name) ? 'multi' : 'aero');
      const realTrack = trd.track != null ? trd.track : +(W * shape.trackRatio).toFixed(3);
      const realClear = trd.clearance != null ? trd.clearance : +(H * shape.clearanceRatio).toFixed(3);
      shape.trackRatio = +(realTrack / W).toFixed(5); shape.clearanceRatio = +(realClear / H).toFixed(5); shape.wbRatio = +(wb / L).toFixed(5);
      const vehicle = { L, W, H, wb, track: realTrack, clearance: realClear, wheelDia, rimSize, tireWidth: +(tireW / 1000).toFixed(4), cd: cdKnown != null ? cdKnown : 0.25, area: 0, curbMass: curb, battery, motorPower: motor, crr: VL.TIRES[tire].crr, tirePressure: pressureBar };
      const preset = {
        id, name, cat: seg.g, segment: seg.s, segId: def.id, rank, sales: sales || 0, price: trd.price || price, note: opts.note || '', paint, tire, batteryType: btype, wheelStyle,
        cdKnown: cdKnown != null, curbKnown: trd.curb != null || !!known, shape, extras, vehicle, recPressure: pressureBar, tireWidthMM: tireW,
        version: version, rangeCLTC: rangeCLTC, chargePeakKW: chargePeakKW, chargeTaper: chargeTaper, flash: flash,
        chargeMinutes: trd.chargeMinutes != null ? trd.chargeMinutes : null, chargeFrom: trd.chargeFrom != null ? trd.chargeFrom : null, chargeTo: trd.chargeTo != null ? trd.chargeTo : null,
        cltcCons: trd.cltcCons != null ? trd.cltcCons : null,
        overrides: { wb: false, track: false, clearance: false, wheelDia: false, cd: false, area: false, curbMass: false },
        estimated: cdKnown == null
      };
      VL.PRESETS[id] = preset; segObj.ids.push(id);
      if (seg.s === '中大型车' && name === '小米SU7') preset.id = id; // keep lookup below
    });
    VL.SEGMENTS.push(segObj); VL.LIB_TREE[def.group].segments.push(segObj);
  });
  // 自定义车型（可自由修改外观与全部参数）
  (function () {
    const v = { L: 4.900, W: 1.920, H: 1.460, wb: 2.950, track: 1.650, clearance: 0.135, wheelDia: 0.705, rimSize: 19, tireWidth: 0.245, cd: 0.22, area: 0, curbMass: 2000, battery: 80, motorPower: 250, crr: 0.0095, tirePressure: 2.5 };
    const sh = Object.assign({}, VL.STYLE_SHAPES.sleek, { wbRatio: +(v.wb / v.L).toFixed(5), trackRatio: +(v.track / v.W).toFixed(5), clearanceRatio: +(v.clearance / v.H).toFixed(5), wheelDiaRatio: +(v.wheelDia / v.H).toFixed(5) });
    VL.PRESETS.custom = {
      id: 'custom', name: '自定义车型', cat: 'custom', segment: '自定义', segId: 'custom', rank: 0, sales: 0, price: '', note: '自由定义外观与全部参数',
      paint: 'bayblue', tire: 'low', batteryType: 'lfp', wheelStyle: 'aero', cdKnown: false, shape: sh,
      extras: { roofRails: false, rearBox: false, rugged: false }, vehicle: v, recPressure: 2.5, tireWidthMM: 245,
      version: '自定义车型 · 自由参数', rangeCLTC: 725, chargePeakKW: 180, chargeTaper: 0.96, curbKnown: false,
      overrides: { wb: false, track: false, clearance: false, wheelDia: false, cd: false, area: false, curbMass: false }, estimated: true
    };
  })();
  // alias friendly ids for hot references
  const findId = nm => { for (const k in VL.PRESETS) if (VL.PRESETS[k].name === nm) return k; return null; };
  VL.LIB_TREE.hot.segments[0].ids = [findId('小米SU7'), findId('钛7'), findId('Model Y'), findId('理想MEGA'), findId('极氪009'), findId('Model 3'), findId('星愿'), findId('元UP'), findId('理想i6'), findId('零跑A10'), findId('元PLUS'), findId('海狮06'), findId('小鹏MONA L03'), findId('宋Ultra'), findId('唐L EV')].filter(Boolean).concat(['custom']);
  VL.PRESET_ORDER = Object.keys(VL.PRESETS);
  VL.DEFAULT_ID = findId('小米SU7') || VL.PRESET_ORDER[0];
  VL.findId = findId;

  // 充电方式与损耗（电网→电池效率）
  VL.CHARGE_METHODS = {
    home: { name: '家充交流', sub: '7 kW', eff: 0.90, power: 7 },
    ac: { name: '公共交流', sub: '7 kW', eff: 0.88, power: 7 },
    dc: { name: '直流快充', sub: '120 kW', eff: 0.93, power: 120 },
    super: { name: '超充', sub: '250 kW+', eff: 0.94, power: 250 },
    flash: { name: '闪充', sub: '1500 kW', eff: 0.94, power: 1500 },
    portable: { name: '随车充', sub: '3.5 kW', eff: 0.85, power: 3.5 }
  };

  VL.makeState = function (presetId) {
    const id = VL.PRESETS[presetId] ? presetId : VL.DEFAULT_ID;
    const p = VL.PRESETS[id];
    return {
      version: 5, preset: id, paint: p.paint, tire: p.tire, batteryType: p.batteryType || 'lfp', wheelStyle: p.wheelStyle || 'aero', sideStep: 'none',
      vehicle: Object.assign({}, p.vehicle), overrides: Object.assign({}, p.overrides), shape: Object.assign({}, p.shape), extras: Object.assign({}, p.extras),
      preheat: false, batteryTempMode: 'auto', batteryTemp: 20, usableMode: 'auto', usableManual: 0,
      odometer: 0, vehicleAge: 0, sohMode: 'auto', sohManual: 100, chargeMethod: 'dc',
      mode: 'cycle', cycle: 'cltc', speed: 100, style: 'normal',
      temp: 23, humidity: 50, altitude: 50, wind: 0, slope: 0, payload: 150, hvacSet: 22, hvacOn: false, price: 1.00
    };
  };

  // ---------- profile ----------
  const profileCache = new Map();
  function getProfile(shape) {
    shape = shape || VL.STYLE_SHAPES.sleek;
    const style = VL.STYLE_TRAITS[shape.style] ? shape.style : 'sleek', baseT = VL.STYLE_TRAITS[style];
    const ovKeys = shape.overrides ? Object.keys(shape.overrides).sort() : [], ovStr = ovKeys.map(k => k + ':' + shape.overrides[k]).join(',');
    const fb = clamp(shape.fastback != null ? +shape.fastback : baseT.fastback, 0, 1), hoodIn = clamp(shape.hood != null ? +shape.hood : baseT.hood, 0.12, 0.40), tumble = clamp(shape.tumble != null ? +shape.tumble : baseT.tumble, 0.05, 0.32);
    const key = style + '|' + fb.toFixed(3) + '|' + hoodIn.toFixed(3) + '|' + tumble.toFixed(3) + '|' + ovStr;
    if (profileCache.has(key)) return profileCache.get(key);
    const t = Object.assign({}, baseT, shape.overrides || {}), fbDelta = fb - t.fastback;
    const tailH = clamp(t.tailH - fbDelta * 0.11, 0.50, 0.93), roofStart = clamp(t.roofStart + fbDelta * 0.09, 0.06, 0.44), roofEnd = clamp(t.roofEnd, roofStart + 0.12, 0.78);
    const cowl = clamp(1 - hoodIn, roofEnd + 0.032, 0.90), hood = 1 - cowl, peakT = clamp((roofStart + roofEnd) / 2 + 0.02, roofStart + 0.05, roofEnd - 0.04);
    const roofEdge = t.roofEdge, roofEdge2 = t.roofEdge2, cowlH = t.cowlH, hoodH = t.hoodH, noseH = t.noseH;
    const topKeys = [[0, tailH], [0.03, Math.min(0.992, tailH + 0.012)], [Math.max(0.055, roofStart * 0.42), tailH + (roofEdge - tailH) * 0.22], [Math.max(0.08, roofStart * 0.72), tailH + (roofEdge - tailH) * 0.58], [roofStart, roofEdge], [peakT, 1.0], [roofEnd, roofEdge2], [roofEnd + (cowl - roofEnd) * 0.30, lerp(roofEdge2, cowlH, 0.34) + 0.018], [roofEnd + (cowl - roofEnd) * 0.66, lerp(roofEdge2, cowlH, 0.74) + 0.010], [cowl, cowlH], [cowl + hood * 0.28, hoodH], [cowl + hood * 0.62, lerp(hoodH, noseH, 0.28)], [1.0, noseH]];
    for (let i = 1; i < topKeys.length; i++) if (topKeys[i][0] <= topKeys[i - 1][0] + 0.003) topKeys[i][0] = topKeys[i - 1][0] + 0.003;
    topKeys[topKeys.length - 1][0] = 1.0;
    const top = pchip(topKeys), tailW = t.tailW, noseW = t.noseW;
    const width = pchip([[0, tailW], [0.03, Math.min(1, tailW + 0.055)], [0.10, Math.min(1, tailW + 0.11)], [0.22, 1.0], [0.58, 1.0], [0.72, 0.998], [0.84, 0.985], [0.93, lerp(0.975, noseW, 0.35)], [0.985, lerp(0.95, noseW, 0.85)], [1.0, noseW]]);
    const rearGlassStart = Math.max(0.04, roofStart - 0.20), sideRearStart = Math.max(rearGlassStart + 0.04, roofStart - 0.085), frontEnd = Math.min(roofEnd + 0.02, cowl - 0.025), bP = lerp(sideRearStart, frontEnd, 0.47);
    const topR = clamp(0.72 + (0.235 - tumble) * 0.95, 0.64, 0.92);
    const profile = { key, style, traits: t, fastback: fb, hoodIn, hood, tumble, tailH, roofStart, roofEnd, cowl, peakT, top, width, rearGlassStart, sideRearStart, frontEnd, bP, topR, boxU: t.boxU, boxL: t.boxL, lowerTaper: t.lowerTaper, ramps: t.ramps };
    profileCache.set(key, profile); return profile;
  }
  VL.getProfile = getProfile;
  function yTopAt(t, H, profile) { return H * profile.top(clamp(t, 0, 1)); }
  function yBottomAt(t, H, profile, clearance) { const r = profile.ramps, scale = 0.72 + 0.28 * H / 1.55; return clearance + r[0] * scale * Math.pow(1 - smoothstep(0, 0.11, t), 1.7) + r[1] * scale * Math.pow(smoothstep(0.89, 1.0, t), 1.7); }
  function bodyHalfWidthAt(t, y, dims, profile, clearance) {
    if (t <= 0 || t >= 1) return 0; const H = dims.H, yT = yTopAt(t, H, profile), yB = yBottomAt(t, H, profile, clearance); if (y <= yB || y >= yT) return 0;
    const w = 0.5 * dims.W * profile.width(t), v = (y - yB) / (yT - yB), nU = profile.boxU, nL = profile.boxL;
    if (v >= 0.5) { const u = (v - 0.5) * 2; return w * Math.pow(Math.max(0, 1 - Math.pow(u, nU)), 1 / nU) * (1 - profile.tumble * Math.pow(u, 1.6)); }
    const u = (0.5 - v) * 2; return w * Math.pow(Math.max(0, 1 - Math.pow(u, nL)), 1 / nL) * (1 - profile.lowerTaper * u * u);
  }
  function surfacePoint(t, phi, dims, profile, clearance) {
    const L = dims.L, H = dims.H; t = clamp(t, 0, 1); const x = -L / 2 + t * L, yT = yTopAt(t, H, profile), yB = yBottomAt(t, H, profile, clearance), w = 0.5 * dims.W * profile.width(t), yc = (yT + yB) / 2, hh = (yT - yB) / 2, s = Math.sin(phi), c = Math.cos(phi), nU = profile.boxU, nL = profile.boxL;
    let y, z; if (s >= 0) { const u = Math.pow(s, 2 / nU); y = yc + hh * u; z = Math.sign(c) * Math.pow(Math.abs(c), 2 / nU) * w * (1 - profile.tumble * Math.pow(u, 1.6)); } else { const u = Math.pow(-s, 2 / nL); y = yc - hh * u; z = Math.sign(c) * Math.pow(Math.abs(c), 2 / nL) * w * (1 - profile.lowerTaper * u * u); }
    return [x, y, z];
  }
  function computeFrontalArea(dims, profile, clearance) {
    const H = dims.H, S = 90, Y = 190, yMax = H + 0.02, dy = yMax / Y; let area = 0;
    for (let j = 0; j < Y; j++) { const y = (j + 0.5) * dy; let hw = 0; for (let i = 0; i < S; i++) { const z = bodyHalfWidthAt((i + 0.5) / S, y, dims, profile, clearance); if (z > hw) hw = z; } area += 2 * hw * dy; }
    return area;
  }
  VL.yTopAt = yTopAt; VL.yBottomAt = yBottomAt; VL.bodyHalfWidthAt = bodyHalfWidthAt; VL.surfacePoint = surfacePoint; VL.computeFrontalArea = computeFrontalArea;

  function pressureCrrFactor(kPa) { return clamp(Math.pow(250 / clamp(kPa, 150, 400), 0.6), 0.72, 1.45); }
  VL.pressureCrrFactor = pressureCrrFactor;
  function tempUsableFactor(type, tempC) {
    const lfp = type === 'lfp', coldRate = lfp ? 0.0075 : 0.0045, hotRate = lfp ? 0.0020 : 0.0030;
    return clamp(1 - Math.max(0, 12 - tempC) * coldRate - Math.max(0, tempC - 35) * hotRate, 0.45, 1);
  }
  VL.tempUsableFactor = tempUsableFactor;
  function sohAuto(state) {
    const age = Math.max(0, state.vehicleAge || 0), odo = Math.max(0, state.odometer || 0), lfp = (state.batteryType || 'lfp') === 'lfp';
    return clamp(100 - age * (lfp ? 0.26 : 0.30) - (odo / 10000) * (lfp ? 0.32 : 0.45), 60, 100);
  }
  VL.sohAuto = sohAuto;
  function currentSoh(state) { return state.sohMode === 'manual' ? clamp(state.sohManual, 50, 100) : sohAuto(state); }
  VL.currentSoh = currentSoh;
  function batteryUsableAuto(battery, type, tempC, soh) { return battery * (soh / 100) * tempUsableFactor(type, tempC); }
  VL.batteryUsableAuto = batteryUsableAuto;
  function regenTempFactor(tempC, type) { return clamp(1 - Math.max(0, 12 - tempC) * (type === 'lfp' ? 0.026 : 0.018), 0.35, 1); }

  function deriveSpecs(state) {
    const v = state.vehicle, ovr = state.overrides || {}, profile = getProfile(state.shape), t = profile.traits, extras = state.extras || {}, shape = state.shape || {};
    const L = v.L, W = v.W, H = v.H;
    const wbAuto = L * (shape.wbRatio != null ? shape.wbRatio : t.wbRatio), trackAuto = W * (shape.trackRatio != null ? shape.trackRatio : t.trackRatio), clearanceAuto = H * (shape.clearanceRatio != null ? shape.clearanceRatio : t.clearanceRatio), wheelDiaAuto = H * (shape.wheelDiaRatio != null ? shape.wheelDiaRatio : t.wheelDiaRatio);
    const wb = ovr.wb ? clamp(v.wb, 0.42 * L, 0.74 * L) : wbAuto, track = ovr.track ? clamp(v.track, 0.58 * W, 0.98 * W) : trackAuto, clearance = ovr.clearance ? clamp(v.clearance, 0.06, 0.38) : clearanceAuto, wheelDia = ovr.wheelDia ? clamp(v.wheelDia, 0.50, 1.02) : wheelDiaAuto;
    const shapeCdDelta = -0.45 * (profile.fastback - t.fastback) - 0.35 * (profile.tumble - t.tumble) - 0.12 * (profile.hood - t.hood);
    const cdAuto = clamp(t.cdBase * (1 + 1.15 * (H / L - t.hlBase) + 0.45 * (W / L - t.wlBase) + shapeCdDelta), 0.16, 0.55);
    const areaAuto = computeFrontalArea({ L, W, H }, profile, clearance) + 0.016, area = ovr.area ? clamp(v.area, 1.0, 5.0) : areaAuto;
    const sideStep = VL.SIDE_STEPS[state.sideStep] ? state.sideStep : 'none', stepDef = VL.SIDE_STEPS[sideStep];
    const wheelStyle = state.wheelStyle === 'multi' ? 'multi' : 'aero', wsDef = VL.WHEEL_STYLES[wheelStyle];
    const rimSize = clamp(v.rimSize != null ? v.rimSize : 18, 12, 23), rimDelta = rimSize - 18;
    const preP = VL.PRESETS[state.preset], knownCd = preP && preP.cdKnown ? clamp(preP.vehicle.cd, 0.15, 0.65) : null;
    // 已知官方 Cd 的车型：以该车型默认形态 / 轮毂 / 套件为基准计算增量，默认状态下显示值即官方 Cd，改动后才产生变化
    const baseShape = preP && preP.shape ? preP.shape : null;
    const shapeDeltaKnown = baseShape ? (-0.45 * (profile.fastback - baseShape.fastback) - 0.35 * (profile.tumble - baseShape.tumble) - 0.12 * (profile.hood - baseShape.hood)) : shapeCdDelta;
    const cdBase = ovr.cd ? clamp(v.cd * (1 + shapeCdDelta), 0.15, 0.65) : (knownCd != null ? clamp(knownCd * (1 + shapeDeltaKnown), 0.12, 0.70) : cdAuto);
    const extrasCd = (extras.roofRails ? 0.010 : 0) + (extras.rearBox ? 0.016 : 0) + (extras.rugged ? 0.012 : 0);
    const extrasMass = (extras.roofRails ? 12 : 0) + (extras.rearBox ? 25 : 0) + (extras.rugged ? 80 : 0);
    const baseExtras = preP && preP.extras ? preP.extras : {};
    const extrasCdRel = ((extras.roofRails ? 0.010 : 0) - (baseExtras.roofRails ? 0.010 : 0)) + ((extras.rearBox ? 0.016 : 0) - (baseExtras.rearBox ? 0.016 : 0)) + ((extras.rugged ? 0.012 : 0) - (baseExtras.rugged ? 0.012 : 0));
    const baseWs = preP && preP.wheelStyle ? VL.WHEEL_STYLES[preP.wheelStyle] : null;
    const baseRim = preP && preP.vehicle && preP.vehicle.rimSize != null ? preP.vehicle.rimSize : 18;
    const wheelCdRel = (baseWs ? wsDef.cd - baseWs.cd : wsDef.cd) + (baseWs ? rimSize - baseRim : rimDelta) * 0.0015;
    const wheelCd = knownCd != null ? wheelCdRel : (wsDef.cd + rimDelta * 0.0015);
    const cd = clamp(cdBase + (knownCd != null ? wheelCdRel : (wsDef.cd + rimDelta * 0.0015)) + stepDef.cd + (knownCd != null ? extrasCdRel : extrasCd), 0.14, 0.72);
    const curbAuto = preP && preP.curbKnown
      ? Math.round(preP.vehicle.curbMass + (v.battery - preP.vehicle.battery) * 6.0 + extrasMass)
      : Math.round(540 + 76 * L * W + 52 * H + v.battery * 6.0 + extrasMass);
    const curbBase = ovr.curbMass ? clamp(v.curbMass, 600, 4500) : curbAuto, curbMass = Math.round(curbBase + stepDef.mass + (ovr.curbMass ? extrasMass : 0));
    const tireWidth = clamp(v.tireWidth != null ? v.tireWidth : 0.235 * (wheelDia / 0.72), 0.145, 0.335);
    const tirePressure = clamp(v.tirePressure != null ? v.tirePressure : 2.5, 1.6, 3.8); // bar（厂家建议值）
    const crr = clamp(v.crr, 0.005, 0.03), pressureFactor = pressureCrrFactor(tirePressure * 100), crrEff = clamp(crr * pressureFactor * wsDef.crr * (1 + rimDelta * 0.012), 0.003, 0.04);
    const rimRatio = clamp((rimSize * 25.4) / (wheelDia * 1000), 0.48, 0.84);
    const twMM = clamp(Math.round(tireWidth * 1000 / 5) * 5, 145, 325), aspect = clamp(Math.round(((wheelDia * 1000 - rimSize * 25.4) / 2) / twMM * 100 / 5) * 5, 25, 80), tireSpec = twMM + '/' + aspect + ' R' + rimSize;
    const R = wheelDia / 2, halfTrack = track / 2, outerZ = halfTrack + tireWidth / 2, archZ = outerZ - 0.065, tF = 0.5 + wb / (2 * L), tR = 0.5 - wb / (2 * L);
    return {
      L, W, H, wb, track, clearance, wheelDia, wheelR: R, tireWidth, cd, cdBase, cdAuto, area, areaAuto, curbMass, curbBase, curbAuto, cdA: cd * area,
      tirePressure, pressureKPa: tirePressure * 100, recPressure: preP && preP.recPressure != null ? preP.recPressure : 2.5,
      crr, crrEff, pressureFactor, rimSize, rimRatio, wheelStyle, sideStep, stepMass: stepDef.mass, stepCd: stepDef.cd, wheelCd, extrasCd: knownCd != null ? extrasCdRel : extrasCd, extrasMass, tireSpec, profile,
      chargePeakKW: preP && preP.chargePeakKW ? preP.chargePeakKW : Math.round(clamp(v.battery * ((state.batteryType || 'lfp') === 'lfp' ? 2.2 : 3.0), 50, 520)),
      chargeTaper: preP && preP.chargeTaper != null ? preP.chargeTaper : ((state.batteryType || 'lfp') === 'lfp' ? 0.96 : 1.04),
      auto: { wb: wbAuto, track: trackAuto, clearance: clearanceAuto, wheelDia: wheelDiaAuto, cd: cdAuto, area: areaAuto, curbMass: curbAuto },
      geom: { wb, R, tireWidth, halfTrack, outerZ, archZ, tF, tR, frontAxleX: wb / 2, rearAxleX: -wb / 2, localF: 0.5 * W * profile.width(tF), localR: 0.5 * W * profile.width(tR) }
    };
  }
  VL.deriveSpecs = deriveSpecs;

  // ---------- cycles ----------
  VL.CUSTOM_ORDER = ['jam', 'mixed', 'suburb', 'highway'];
  VL.CYCLE_ORDER = ['cltc', 'wltp', 'epa', 'jam', 'mixed', 'suburb', 'highway'];
  VL.STD_FAMILIES = [
    { id: 'cltc', name: 'CLTC', desc: '中国轻型汽车测试循环', env: { temp: 23, humidity: 50, hvacOn: false, hvacSet: 22 }, envText: '23°C · 湿度 50% · 空调关闭', subs: [{ id: 'cltc', name: '综合' }, { id: 'cltc_low', name: '低速' }, { id: 'cltc_mid', name: '中速' }, { id: 'cltc_high', name: '高速' }] },
    { id: 'wltp', name: 'WLTP', desc: '全球统一轻型车测试循环', env: { temp: 23, humidity: 50, hvacOn: true, hvacSet: 22 }, envText: '23°C · 湿度 50% · 空调开启 22°C', subs: [{ id: 'wltp', name: '综合' }, { id: 'wltp_low', name: '低速' }, { id: 'wltp_mid', name: '中速' }, { id: 'wltp_high', name: '高速' }, { id: 'wltp_xhigh', name: '超高速' }] },
    { id: 'epa', name: 'EPA', desc: '美国 EPA 城市 55% + 高速 45%（能量加权）', env: { temp: 23, humidity: 50, hvacOn: true, hvacSet: 22 }, envText: '23°C · 湿度 50% · 空调开启 22°C', subs: [{ id: 'epa', name: '综合' }, { id: 'epa_city', name: '城市 UDDS' }, { id: 'epa_hwy', name: '高速 HWFET' }] }
  ];
  VL.CYCLES = {
    cltc: { name: 'CLTC', desc: '中国轻型汽车测试循环 · 1800s', family: 'cltc', env: VL.STD_FAMILIES[0].env, compose: ['cltc_low', 'cltc_mid', 'cltc_high'] },
    cltc_low: { name: 'CLTC 低速', desc: 'CLTC 低速段', family: 'cltc', env: VL.STD_FAMILIES[0].env, std: { dur: 674, avg: 18.6, max: 50, seed: 102 } },
    cltc_mid: { name: 'CLTC 中速', desc: 'CLTC 中速段', family: 'cltc', env: VL.STD_FAMILIES[0].env, std: { dur: 693, avg: 31.6, max: 71, seed: 103 } },
    cltc_high: { name: 'CLTC 高速', desc: 'CLTC 高速段', family: 'cltc', env: VL.STD_FAMILIES[0].env, std: { dur: 433, avg: 40.8, max: 114, seed: 104 } },
    wltp: { name: 'WLTP', desc: '全球统一轻型车测试循环 · 1800s', family: 'wltp', env: VL.STD_FAMILIES[1].env, compose: ['wltp_low', 'wltp_mid', 'wltp_high', 'wltp_xhigh'] },
    wltp_low: { name: 'WLTP 低速', desc: 'WLTP 低速段', family: 'wltp', env: VL.STD_FAMILIES[1].env, std: { dur: 589, avg: 18.9, max: 56.5, seed: 202 } },
    wltp_mid: { name: 'WLTP 中速', desc: 'WLTP 中速段', family: 'wltp', env: VL.STD_FAMILIES[1].env, std: { dur: 433, avg: 39.4, max: 76.6, seed: 203 } },
    wltp_high: { name: 'WLTP 高速', desc: 'WLTP 高速段', family: 'wltp', env: VL.STD_FAMILIES[1].env, std: { dur: 455, avg: 56.5, max: 97.4, seed: 204 } },
    wltp_xhigh: { name: 'WLTP 超高速', desc: 'WLTP 超高速段', family: 'wltp', env: VL.STD_FAMILIES[1].env, std: { dur: 323, avg: 91.7, max: 131.3, seed: 205 } },
    epa: { name: 'EPA', desc: 'EPA 城市 55% + 高速 45%', family: 'epa', env: VL.STD_FAMILIES[2].env, compose: ['epa_city', { id: 'epa_hwy', frac: 0.884 }] },
    epa_city: { name: 'EPA 城市', desc: 'EPA 城市循环', family: 'epa', env: VL.STD_FAMILIES[2].env, std: { dur: 1874, avg: 34.1, max: 91.2, seed: 302 } },
    epa_hwy: { name: 'EPA 高速', desc: 'EPA 高速循环', family: 'epa', env: VL.STD_FAMILIES[2].env, std: { dur: 765, avg: 77.4, max: 96.4, seed: 303 } },
    jam: { name: '城市拥堵', desc: '走走停停 · 低速蠕行', accel: 1.25, decel: 1.50, wave: 0, trips: [[32, 20, 7], [40, 26, 10], [26, 14, 5], [46, 30, 12], [34, 22, 8], [24, 12, 10], [38, 24, 8], [30, 18, 6]] },
    mixed: { name: '城市综合', desc: '通勤主干道 · 红绿灯', accel: 1.40, decel: 1.60, wave: 1.2, trips: [[48, 30, 6], [60, 40, 9], [42, 22, 5], [68, 46, 10], [52, 32, 6], [58, 38, 8], [46, 26, 5], [70, 48, 9], [54, 30, 6], [62, 36, 8]] },
    suburb: { name: '市郊快速', desc: '畅通环路 · 中高速', accel: 1.50, decel: 1.70, wave: 2.2, trips: [[74, 42, 4], [86, 58, 6], [68, 34, 3], [94, 64, 7], [80, 48, 4], [88, 54, 5]] },
    highway: { name: '高速巡航', desc: '长途高速 · 均速 105 km/h · 50 km', profile: 'highway', accel: 1.45, decel: 1.60, wave: 3.0, trips: [[108, 70, 3], [120, 96, 4], [100, 56, 2], [124, 108, 5], [112, 76, 3]] }
  };
  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  // 生成与目标均速/极速/时长一致的标准化工况速度序列（km/h）
  function buildStdProfile(dur, avgKmh, maxKmh, seed) {
    const rnd = mulberry32(seed || 1), ratio = clamp(avgKmh / maxKmh, 0.18, 0.92);
    const nTrips = ratio > 0.6 ? Math.max(2, Math.round(dur / (220 + 150 * (1 - ratio)))) : Math.max(2, Math.round(dur / (110 + 180 * (1 - ratio)))), trips = [];
    for (let i = 0; i < nTrips; i++) {
      const peak = ratio < 0.6 ? (0.18 + 0.62 * Math.pow(rnd(), 1.5)) : (0.88 + 0.14 * rnd());
      trips.push({ peak: peak, wob: 0.94 + 0.12 * rnd() });
    }
    trips[Math.floor(nTrips * 0.55)].peak = 1;
    trips.forEach(t => { if (t.peak > 0.86 && t.peak < 1) t.peak = 0.86; });
    const maxP = Math.max.apply(null, trips.map(t => t.peak)); trips.forEach(t => { t.peak /= maxP; });
    const T = dur / nTrips;
    const segs = trips.map(t => { const vp = t.peak * maxKmh / 3.6; return { vp, ta: Math.min(T * 0.3, Math.max(3, vp / 0.85)), td: Math.min(T * 0.28, Math.max(3, vp / 1.05)), wob: t.wob }; });
    function make(idleFrac) {
      const out = [];
      for (let i = 0; i < segs.length && out.length < dur; i++) {
        const s = segs[i], ta = Math.max(2, Math.round(s.ta)), td = Math.max(2, Math.round(s.td));
        const idle = Math.max(0, Math.round(T * idleFrac)), tc = Math.max(2, Math.round(T - ta - td - idle));
        for (let k = 0; k < idle && out.length < dur; k++) out.push(0);
        for (let k = 1; k <= ta && out.length < dur; k++) { const u = k / ta; out.push(s.vp * 3.6 * (3 * u * u - 2 * u * u * u)); }
        for (let k = 0; k < tc && out.length < dur; k++) out.push(s.vp * 3.6 * (0.94 + 0.05 * Math.sin(k * 0.35 + i * s.wob)));
        for (let k = 1; k <= td && out.length < dur; k++) { const u = k / td; out.push(s.vp * 3.6 * 0.94 * (1 - (3 * u * u - 2 * u * u * u))); }
      }
      while (out.length < dur) out.push(0);
      return out.slice(0, dur);
    }
    let lo = 0, hi = 0.86, best = make(0.3);
    for (let it = 0; it < 24; it++) {
      const mid = (lo + hi) / 2, arr = make(mid);
      let sum = 0; for (let i = 0; i < arr.length; i++) sum += arr[i];
      const avg = sum / arr.length;
      best = arr;
      if (avg > avgKmh) lo = mid; else hi = mid;
    }
    return best;
  }
  const traceCache = new Map();
  function getTrace(cycleId, styleId) {
    const c = VL.CYCLES[cycleId] || VL.CYCLES.mixed;
    if (c.profile === 'highway') {
      const key = 'highway'; if (traceCache.has(key)) return traceCache.get(key);
      const dur = 1714, maxV = 126.3, target = 105, arr = new Array(dur);
      for (let i = 0; i < dur; i++) arr[i] = 105 + 13 * Math.sin(2 * Math.PI * i / 230) + 6 * Math.sin(2 * Math.PI * i / 61 + 1.3) + 2.5 * Math.sin(2 * Math.PI * i / 19 + 0.6);
      let mn = Math.min.apply(null, arr), mx = Math.max.apply(null, arr), mean = arr.reduce((a, b) => a + b, 0) / dur;
      const k = (maxV - target) / Math.max(0.1, mx - target), off = target - mean;
      for (let i = 0; i < dur; i++) arr[i] = Math.max(82, Math.min(maxV, target + (arr[i] + off - target) * k));
      // 精确校正均值与极速
      for (let it = 0; it < 4; it++) {
        let m2 = arr.reduce((a, b) => a + b, 0) / dur, mx2 = Math.max.apply(null, arr);
        const kk = mx2 > target + 0.01 ? (maxV - target) / (mx2 - target) : 1;
        for (let i = 0; i < dur; i++) arr[i] = target + (arr[i] - m2) * kk;
        const d = target - arr.reduce((a, b) => a + b, 0) / dur;
        for (let i = 0; i < dur; i++) arr[i] = Math.max(80, Math.min(maxV, arr[i] + d));
      }
      const kmh = arr, vms = kmh.map(x => x / 3.6);
      let sum = 0, max = 0, dist = 0, minv = 1e9;
      for (let i = 0; i < dur; i++) { sum += kmh[i]; if (kmh[i] > max) max = kmh[i]; if (kmh[i] < minv) minv = kmh[i]; if (i > 0) dist += (kmh[i] + kmh[i - 1]) * 0.5 / 3.6; }
      const trace = { cycle: 'highway', style: 'normal', v: kmh, vms, dur, avg: sum / dur, max, min: minv, distKm: dist / 1000 };
      traceCache.set(key, trace); return trace;
    }
    if (c.compose) {
      const key = cycleId; if (traceCache.has(key)) return traceCache.get(key);
      let v = [];
      c.compose.forEach(it => { const id = typeof it === 'string' ? it : it.id; let arr = getTrace(id, 'normal').v; if (it && it.frac) arr = arr.slice(0, Math.max(10, Math.round(arr.length * it.frac))); v = v.concat(arr); });
      const kmh = v, vms = kmh.map(x => x / 3.6);
      let sum = 0, max = 0, dist = 0;
      for (let i = 0; i < kmh.length; i++) { sum += kmh[i]; if (kmh[i] > max) max = kmh[i]; if (i > 0) dist += (kmh[i] + kmh[i - 1]) * 0.5 / 3.6; }
      const trace = { cycle: cycleId, style: 'normal', v: kmh, vms, dur: kmh.length, avg: sum / kmh.length, max, distKm: dist / 1000, standard: true };
      traceCache.set(key, trace); return trace;
    }
    if (c.std) {
      const key = cycleId; if (traceCache.has(key)) return traceCache.get(key);
      const kmh = buildStdProfile(c.std.dur, c.std.avg, c.std.max, c.std.seed), vms = kmh.map(v => v / 3.6);
      let sum = 0, max = 0, dist = 0;
      for (let i = 0; i < kmh.length; i++) { sum += kmh[i]; if (kmh[i] > max) max = kmh[i]; if (i > 0) dist += (kmh[i] + kmh[i - 1]) * 0.5 / 3.6; }
      const trace = { cycle: cycleId, style: 'normal', v: kmh, vms, dur: kmh.length, avg: sum / kmh.length, max, distKm: dist / 1000, standard: true };
      traceCache.set(key, trace); return trace;
    }
    const key = cycleId + '|' + styleId; if (traceCache.has(key)) return traceCache.get(key);
    const st = VL.STYLES[styleId] || VL.STYLES.normal, out = [];
    for (const [peak0, cruise, idle] of c.trips) {
      const peak = peak0 * st.speed / 3.6; for (let i = 0; i < idle; i++) out.push(0);
      const nAcc = Math.max(2, Math.round(1.5 * peak / (c.accel * st.accel)));
      for (let i = 1; i <= nAcc; i++) { const u = i / nAcc; out.push(peak * (3 * u * u - 2 * u * u * u)); }
      const nCr = Math.max(1, Math.round(cruise));
      for (let i = 1; i <= nCr; i++) { let v = peak; if (c.wave) { const u = i / nCr; v += (c.wave / 3.6) * Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u); } out.push(v); }
      const nDec = Math.max(2, Math.round(1.5 * peak / (c.decel * st.decel)));
      for (let i = 1; i <= nDec; i++) { const u = i / nDec; out.push(peak * (1 - (3 * u * u - 2 * u * u * u))); }
    }
    for (let i = 0; i < 8; i++) out.push(0);
    const kmh = out.map(v => v * 3.6); let sum = 0, max = 0, dist = 0;
    for (let i = 0; i < kmh.length; i++) { sum += kmh[i]; if (kmh[i] > max) max = kmh[i]; if (i > 0) dist += (kmh[i] + kmh[i - 1]) * 0.5 / 3.6; }
    const trace = { cycle: cycleId, style: styleId, v: kmh, vms: out, dur: kmh.length, avg: sum / kmh.length, max, distKm: dist / 1000 };
    traceCache.set(key, trace); return trace;
  }
  VL.getTrace = getTrace;
  function steadyTrace(speedKmh, durOverride) {
    // 定速工况默认按 30 分钟（1800 秒）计算，使出发前一次性预热（最长 30 分钟）按同尺度里程折算
    const sp = Math.max(5, speedKmh), dur = durOverride || 1800, vms = new Array(dur).fill(sp / 3.6), v = new Array(dur).fill(sp);
    return { cycle: 'steady', style: 'normal', v, vms, dur, avg: sp, max: sp, distKm: (sp / 3.6) * dur / 1000 };
  }
  VL.steadyTrace = steadyTrace;

  // ---------- atmosphere / HVAC ----------
  function pressureAt(alt) { const x = Math.max(0.05, 1 - 2.25577e-5 * alt); return 101325 * Math.pow(x, 5.25588); }
  function airDensity(tempC, humidityPct, altM) { const T = tempC + 273.15, p = pressureAt(altM), es = 611.2 * Math.exp(17.62 * tempC / (243.12 + tempC)), pv = clamp(humidityPct, 0, 100) / 100 * es, pd = Math.max(0, p - pv); return pd / (287.058 * T) + pv / (461.495 * T); }
  VL.airDensity = airDensity; VL.pressureAt = pressureAt;
  function hvacInfo(temp, humidity, setpoint, on) {
    if (on === false) return { kw: 0, mode: 'off', cop: 0, therm: 0, sens: 0, latent: 0 };
    const sp = setpoint == null ? 22 : setpoint, rh = humidity == null ? 55 : humidity;
    if (temp < sp - 1) { const delta = sp - temp, sens = delta * 0.095 + 0.20 + 0.06, defrost = (rh > 65 && temp < 8) ? (rh - 65) / 100 * 0.55 : 0, therm = sens + defrost, cop = clamp(3.5 - 0.058 * delta, 1.55, 3.5); return { kw: therm / cop, mode: 'heating', cop, therm, sens, latent: defrost }; }
    if (temp > sp + 1) { const delta = temp - sp, sens = delta * 0.17 + 0.16 + 0.08, latent = Math.max(0, rh - 45) / 100 * 0.85, therm = sens + latent, cop = clamp(3.7 - 0.028 * delta, 2.1, 3.7); return { kw: therm / cop, mode: 'cooling', cop, therm, sens, latent }; }
    return { kw: rh > 72 ? 0.12 : 0.03, mode: 'vent', cop: 0, therm: 0, sens: 0, latent: 0 };
  }
  VL.hvacInfo = hvacInfo;

  // ---------- simulation ----------
  function simulateCore(trace, p) {
    const v = trace.vms, dt = 1, rho = airDensity(p.temp, p.humidity, p.altitude), g = 9.81, theta = Math.atan(p.slope / 100), mass = p.curbMass + p.payload;
    const hvac = hvacInfo(p.temp, p.humidity, p.hvacSet, p.hvacOn), bType = p.batteryType || 'lfp', Cb = VL.batteryThermalKWhPerK(p.battery, bType), flash = !!p.flash;
    let Tb = p.batteryTemp != null ? p.batteryTemp : p.temp; const TbStart = Tb;
    let Epos = 0, Eneg = 0, EnegBatt = 0, Eaux = 0, Eheater = 0, dist = 0, heaterTime = 0, heaterDist = 0, driveE = 0, ohmicE = 0;
    const parts = { aero: 0, roll: 0, accel: 0, grade: 0, gradeDown: 0 }, n = v.length, instPower = new Float32Array(n), instCons = new Float32Array(n);
    instPower[0] = VL.AUX_BASE; instCons[0] = -1;
    let usableFactorSum = 0, preheatReachSec = -1;
    // 电池预热为出发前的独立阶段：2.0 kW 加热，目标 25°C，最长 30 分钟（不随工况时长截断）
    if (p.preheat) {
      if (Tb >= VL.HEATER_TARGET) preheatReachSec = 0;
      else {
        for (let k = 1; k <= VL.HEATER_MAX_SEC && Tb < VL.HEATER_TARGET; k++) {
          const eStep = Math.min(VL.HEATER_POWER * dt / 3600, Math.max(0, VL.HEATER_TARGET - Tb) * Cb);
          if (eStep <= 0) break;
          Eheater += eStep; Eaux += eStep; heaterTime += dt; heaterDist = 0;
          Tb = Math.min(VL.HEATER_TARGET, Tb + eStep / Cb);
          Tb += (p.temp - Tb) * 25 * dt / (Cb * 3.6e6); // 预热期间驻车散热（UA=25 W/K）
          if (preheatReachSec < 0 && Tb >= VL.HEATER_TARGET - 1e-6) { preheatReachSec = k; break; }
        }
      }
    }
    for (let i = 1; i < n; i++) {
      const vm = (v[i - 1] + v[i]) / 2, a = (v[i] - v[i - 1]) / dt; dist += vm * dt;
      usableFactorSum += tempUsableFactor(bType, Tb);
      const auxKW = VL.AUX_BASE + hvac.kw; Eaux += auxKW * dt / 3600;
      let Pbatt = auxKW; const etaRegenStep = VL.REGEN_BASE * regenTempFactor(Tb, bType);
      // 低温下驱动效率下降（与行程规划同口径）：η = η0 × (1 − max(0, 12 − Tb) × 0.0035)
      const coldPenalty = Math.max(0, 12 - Tb) * 0.0035, etaStep = Math.max(0.68, VL.ETA_DRIVE * (1 - coldPenalty));
      if (vm > 0.01) {
        const vrel = vm + p.wind, Fa = 0.5 * rho * p.cd * p.area * vrel * Math.abs(vrel), Fr = mass * g * p.crr * Math.cos(theta), Fg = mass * g * Math.sin(theta), Fi = mass * a, F = Fa + Fr + Fg + Fi, E = F * vm * dt / 3.6e6;
        if (F > 0) { Epos += E; const p0 = Math.max(Fa, 0), p1 = Fr, p2 = Math.max(Fg, 0), p3 = Math.max(Fi, 0), s = p0 + p1 + p2 + p3 || 1; parts.aero += E * p0 / s; parts.roll += E * p1 / s; parts.grade += E * p2 / s; parts.accel += E * p3 / s; driveE += E * (1 / etaStep - 1); Pbatt = (F * vm / etaStep) / 1000 + auxKW; }
        else { const Pb = Math.max(F * vm, -150000); Eneg += -Pb * dt / 3.6e6; EnegBatt += (-Pb * dt / 3.6e6) * etaRegenStep; parts.gradeDown += mass * g * Math.sin(theta) * vm * dt / 3.6e6; Pbatt = (Pb * etaRegenStep) / 1000 + auxKW; }
      }
      // 电池内阻热损耗：I²R(Tb)，低温显著增大；这部分化学能变成热，计入电耗（温度回升后容量恢复不计入）
      const pOhm = VL.batteryOhmicKW(Pbatt, Tb, p.battery, bType, flash);
      ohmicE += pOhm * dt / 3600;
      const PbattChem = Pbatt + pOhm;
      if (vm > 0.01) { const kmh = vm * 3.6; instCons[i] = kmh >= 8 ? PbattChem / kmh * 100 : -1; }
      instPower[i] = PbattChem;
      // 电池热平衡：行驶自发热（含内阻热与电子件，低温内阻升高，约 300~400 W）− 环境散热 UA≈10 W/K − Tb>35°C 主动冷却 3 kW
      const UA = vm > 0.01 ? 10 : 25, chiller = Tb > 35 ? 3000 * clamp((Tb - 35) / 10, 0, 1) : 0;
      const qgen = vm > 0.01 ? VL.batterySelfHeatW(Tb) : 0;
      Tb += (qgen - (Tb - p.temp) * UA - chiller) * dt / (Cb * 3.6e6);
    }
    const distKm = dist / 1000, gross = Epos + driveE + Eaux, regenRaw = EnegBatt, etaDriveAvg = Epos > 0 ? Epos / Math.max(1e-6, Epos + driveE) : VL.ETA_DRIVE;
    return { distKm, Epos, Eneg, EnegBatt, Eaux, Eheater, parts, gross, regenRaw, ohmicE, driveE, auxKW: VL.AUX_BASE + hvac.kw, hvac, etaDrive: etaDriveAvg, etaRegenAvg: Eneg > 0 ? EnegBatt / Eneg : VL.REGEN_BASE, mass, rho, TbStart, TbEnd: Tb, Cb, instPower, instCons, heaterTime, heaterDistKm: heaterDist / 1000, usableFactorAvg: usableFactorSum / Math.max(1, n - 1), preheatReachSec };
  }
  function simulate(trace, p) {
    const base = simulateCore(trace, p); let regen = base.regenRaw, rawBatt = base.gross + base.ohmicE - regen;
    if (p.slope < -0.2) { const flatCore = simulateCore(trace, Object.assign({}, p, { slope: 0 })), flatBatt = flatCore.gross + flatCore.ohmicE - flatCore.regenRaw, floor = 0.25 * flatBatt; if (rawBatt < floor) regen = Math.max(0, base.gross + base.ohmicE - floor); rawBatt = base.gross + base.ohmicE - regen; }
    // 预热为一次行程一次的出发前耗电：计入总能耗与百公里电耗（能量流单独列「电池预热」）
    const cons = rawBatt / base.distKm * 100, k = 100 / base.distKm;
    const comp = { aero: base.parts.aero * k, roll: base.parts.roll * k, accel: (base.parts.accel + base.parts.grade + base.parts.gradeDown) * k, aux: (base.Eaux - base.Eheater) * k, preheat: base.Eheater * k, drive: base.driveE * k, ohmic: base.ohmicE * k, regen: -regen * k };
    const posTotal = comp.aero + comp.roll + comp.accel + comp.aux + comp.preheat + comp.drive + comp.ohmic;
    const soh = p.soh != null ? p.soh : 100;
    const usableFactorAvg = base.usableFactorAvg != null ? base.usableFactorAvg : tempUsableFactor(p.batteryType, base.TbEnd);
    const usableAuto = p.battery * (soh / 100) * usableFactorAvg;
    const usable = p.usableMode === 'manual' ? clamp(p.usableManual, 0, 200) * (soh / 100) * usableFactorAvg : usableAuto;
    const usableStart = p.battery * (soh / 100) * tempUsableFactor(p.batteryType, base.TbStart);
    const usableEnd = p.battery * (soh / 100) * tempUsableFactor(p.batteryType, base.TbEnd);
    const range = usable / Math.max(cons, 0.2) * 100, price = p.price != null ? p.price : VL.DEFAULT_PRICE, chargeEff = p.chargeEff != null ? p.chargeEff : 1;
    return {
      cons, range, usable, usableAuto, usableStart, usableEnd, usableFactorAvg, usablePctAvg: usableAuto / Math.max(0.1, p.battery * soh / 100) * 100, usablePctStart: usableStart / Math.max(0.1, p.battery * soh / 100) * 100, usablePctEnd: usableEnd / Math.max(0.1, p.battery * soh / 100) * 100, distKm: base.distKm, avgSpeed: trace.avg, maxSpeed: trace.max, dur: trace.dur, comp, posTotal, regenAbs: -comp.regen, instPower: base.instPower, instCons: base.instCons,
      hvacKW: base.hvac.kw, hvac: base.hvac, auxKW: base.auxKW, heaterEnergy: base.Eheater, heaterTimeSec: base.heaterTime, heaterDistKm: base.heaterDistKm,
      etaDrive: base.etaDrive, etaRegen: base.etaRegenAvg, mass: base.mass, rho: base.rho, pressure: pressureAt(p.altitude), batteryTempStart: base.TbStart, batteryTempEnd: base.TbEnd, batteryType: p.batteryType, preheat: p.preheat, usableManual: p.usableMode === 'manual',
      preheatReachSec: base.preheatReachSec, crrEff: p.crr, soh, cost100: cons * price / chargeEff, costKm: cons * price / chargeEff / 100, price, chargeEff
    };
  }
  VL.simulate = simulate;

  function simParams(state, specs) {
    const bTemp = state.batteryTempMode === 'manual' ? state.batteryTemp : state.temp, soh = currentSoh(state);
    const cm = VL.CHARGE_METHODS[state.chargeMethod] || VL.CHARGE_METHODS.home;
    return { curbMass: specs.curbMass, cd: specs.cd, area: specs.area, crr: specs.crrEff, battery: state.vehicle.battery, batteryType: state.batteryType || 'lfp', temp: state.temp, humidity: state.humidity, altitude: state.altitude, hvacSet: state.hvacSet, hvacOn: state.hvacOn, wind: state.wind, slope: state.slope, payload: state.payload, preheat: !!state.preheat, batteryTemp: bTemp, usableMode: state.usableMode || 'auto', usableManual: state.usableManual || 0, soh, price: state.price != null ? state.price : VL.DEFAULT_PRICE, chargeEff: cm.eff, flash: specs.chargeTaper === 'flash' };
  }
  function computeAll(state, specs) {
    const params = simParams(state, specs);
    const trace = state.mode === 'steady' ? steadyTrace(state.speed) : getTrace(state.cycle, state.style);
    const res = simulate(trace, params);
    res.preheatExtended = false;
    return { trace, baseTrace: trace, res, specs, params, mode: state.mode };
  }
  VL.computeAll = computeAll;
  function simulateSteady(state, specs, speedKmh) { const params = simParams(state, specs); const base = steadyTrace(speedKmh, 121); return simulate(base, params); }
  VL.simulateSteady = simulateSteady;

  // ---------- 行程规划：分段能耗 / 电池热模型 / 充电曲线 ----------
  // 单段稳态行驶：携带电池温度，随环境温度与负荷变化；低温影响驱动效率、回收与可用电量
  VL.tripSegment = function (seg, car) {
    const speed1 = Math.max(20, seg.speedKmh), speed2 = seg.speedEndKmh != null ? Math.max(20, seg.speedEndKmh) : speed1;
    const v1 = speed1 / 3.6, v2 = speed2 / 3.6, vAvg = (v1 + v2) / 2;
    const isRamp = seg.speedEndKmh != null && Math.abs(speed2 - speed1) > 0.05;
    const hours = seg.distKm / Math.max(5, vAvg * 3.6);
    const steps = isRamp ? Math.max(8, Math.min(60, Math.ceil(seg.distKm / 0.02))) : Math.max(3, Math.ceil(seg.distKm / 2));
    const dtH = hours / steps, dtS = dtH * 3600, rho = airDensity(seg.temp, seg.humidity, seg.altitude);
    const accel = hours > 0 ? (v2 - v1) / (hours * 3600) : 0; // m/s²，正=加速、负=减速回收
    const hvac = hvacInfo(seg.temp, seg.humidity, car.hvacSet, car.hvacOn), bType = car.batteryType || 'lfp';
    const coldEtaOff = !!car.coldEtaOff, regenColdOff = !!car.regenColdOff, flash = car.taperExp === 'flash';
    const Cb = VL.batteryThermalKWhPerK(car.battery, bType), Cj = Cb * 3.6e6, theta = Math.atan((seg.slopePct || 0) / 100), mass = car.mass;
    const dAlt = (seg.slopePct || 0) / 100 * seg.distKm * 1000; // 本段海拔变化（m），上坡为正
    const UA = 10; // 电池包对环境的等效散热系数 W/K（车底护板 + 气流冲刷，约 10 W/K）
    let preLeft = car.preheatLeft != null ? car.preheatLeft : (car.preheat ? VL.HEATER_MAX_SEC : 0);
    let Tb = seg.startTb != null ? seg.startTb : seg.temp, energy = 0, aeroE = 0, rollE = 0, accelE = 0, gradeE = 0, altE = 0, auxE = 0, heaterE = 0, regenE = 0, driveLoss = 0, ohmicE = 0;
    for (let i = 0; i < steps; i++) {
      let heaterKW = 0;
      if (car.preheat && Tb < VL.HEATER_TARGET && preLeft > 0) {
        const maxE = Math.min(VL.HEATER_POWER * dtH, VL.HEATER_POWER * preLeft / 3600), needE = Math.max(0, VL.HEATER_TARGET - Tb) * Cb;
        const eStep = Math.min(maxE, needE);
        if (eStep > 0) {
          Tb += eStep / Cb; heaterE += eStep;
          preLeft = Math.max(0, preLeft - eStep / VL.HEATER_POWER * 3600);
          heaterKW = eStep / dtH;
        }
      }
      const auxKW = VL.AUX_BASE + hvac.kw + heaterKW; auxE += auxKW * dtH;
      const v = isRamp ? v1 + (v2 - v1) * ((i + 0.5) / steps) : v1;
      const vrel = v + (seg.headwind || 0);
      const Fa = 0.5 * rho * car.cd * car.area * vrel * Math.abs(vrel), Fr = mass * 9.81 * car.crr * Math.cos(theta);
      const Fi = isRamp ? mass * accel : 0; // 变速段：惯性力（加速耗电、减速回收）
      const Pw = (Fa + Fr + Fi) * v / 1000; // kW 轮端（不含海拔势能）
      const coldPenalty = coldEtaOff ? 0 : Math.max(0, 12 - Tb) * 0.0035, eta = Math.max(0.68, VL.ETA_DRIVE * (1 - coldPenalty));
      const rtf = regenColdOff ? 1 : regenTempFactor(Tb, bType);
      const dEp = mass * 9.81 * dAlt / steps / 3.6e6; // 单步海拔势能（kWh 轮端，m·g·Δh）
      let stepE, lossHeat = 0;
      if (Pw >= 0) {
        const Ew = Pw * dtH, Ed = Ew / eta;
        driveLoss += Ed - Ew; stepE = Ed + auxKW * dtH;
        const pA = Math.max(Fa, 0), pR = Math.max(Fr, 0), pI = Math.max(Fi, 0), s = Math.max(1e-6, pA + pR + pI);
        aeroE += Ew * pA / s; rollE += Ew * pR / s; accelE += Ew * pI / s;
        lossHeat = (Ed - Ew) * 0.55;
        if (dEp >= 0) { const Ec = dEp / eta; altE += Ec; stepE += Ec; lossHeat += Ec * 0.015; }
        else { const Er = dEp * VL.REGEN_BASE * rtf * 0.92; altE += Er; stepE += Er; regenE += -Er; }
      } else {
        // Pw<0：轮端负功，按回收效率折减后应减少电池能耗（rg 为负值）
        const rg = Pw * dtH * VL.REGEN_BASE * rtf * 0.92;
        regenE += -rg; stepE = rg + auxKW * dtH;
        if (dEp >= 0) { const Ec = dEp / eta; altE += Ec; stepE += Ec; }
        else { const Er = dEp * VL.REGEN_BASE * rtf * 0.92; altE += Er; stepE += Er; regenE += -Er; }
      }
      // 电池内阻热损耗 I²R(Tb)：低温内阻升高，变成热的这部分化学能计入电耗（容量可逆下降只影响可用电量/续航，不计入电耗）
      const pBatt = dtH > 0 ? stepE / dtH : 0;
      const ohmStep = VL.batteryOhmicKW(pBatt, Tb, car.battery, bType, flash) * dtH;
      stepE += ohmStep; ohmicE += ohmStep;
      energy += stepE;
      lossHeat += Math.abs(stepE) * 0.012;
      // 电池热平衡：行驶自发热（约 300~400 W，低温内阻升高）− 环境散热 UA≈10 W/K − Tb>35°C 主动冷却（3 kW 按超温比例）
      const chiller = Tb > 35 ? 3000 * clamp((Tb - 35) / 10, 0, 1) * dtS : 0;
      Tb += (VL.batterySelfHeatW(Tb) * dtS - UA * (Tb - seg.temp) * dtS - chiller) / Cj;
      Tb = clamp(Tb, -35, 55);
    }
    return { energyKWh: energy, tbEnd: Tb, aeroKWh: aeroE, rollKWh: rollE, accelKWh: accelE, gradeKWh: gradeE, altKWh: altE, auxKWh: auxE, heaterKWh: heaterE, heaterSec: heaterE / VL.HEATER_POWER * 3600, regenKWh: regenE, driveLossKWh: driveLoss, ohmicKWh: ohmicE, auxKW: VL.AUX_BASE + hvac.kw, hvacKW: hvac.kw, hours };
  };

  // 充电功率曲线（按 SOC 分段线性；低功率交流桩几乎不衰减）
  // 比亚迪闪充车型：10→70% 5 分钟标定后，1500 kW 闪充下 10→97% 约 9 分钟（70% 后快速衰减）
  const FLASH_TAPER = [[0, 1], [50, 1], [65, 0.96], [70, 0.88], [78, 0.76], [84, 0.63], [90, 0.49], [95, 0.36], [97, 0.26], [100, 0.05]];
  function chargeTaper(soc, btype, taperExp) {
    const pts = taperExp === 'flash' ? FLASH_TAPER : (btype === 'lfp'
      ? [[0, 1], [55, 1], [70, 0.90], [82, 0.64], [90, 0.42], [95, 0.28], [100, 0.10]]
      : [[0, 1], [40, 1], [60, 0.85], [80, 0.50], [90, 0.28], [95, 0.16], [100, 0.06]]);
    let raw = pts[pts.length - 1][1];
    if (soc <= pts[0][0]) raw = pts[0][1];
    else for (let i = 1; i < pts.length; i++) { if (soc <= pts[i][0]) { const a = pts[i - 1], b = pts[i]; raw = lerp(a[1], b[1], (soc - a[0]) / (b[0] - a[0])); break; } }
    if (taperExp === 'flash') return clamp(raw, 0.005, 1);
    const e = taperExp != null ? taperExp : 1;
    return Math.pow(clamp(raw, 0.005, 1), e);
  }
  VL.chargeTaper = chargeTaper;
  function chargeTempFactor(Tb, btype) {
    let f = 1;
    if (Tb < 15) f = btype === 'lfp' ? clamp(0.58 + (Tb + 10) / 25 * 0.42, 0.52, 1) : clamp(0.72 + (Tb + 10) / 25 * 0.28, 0.68, 1);
    if (Tb > 40) f *= clamp(1 - (Tb - 40) * 0.03, 0.7, 1);
    return f;
  }
  VL.chargeTempFactor = chargeTempFactor;
  // 充电时间：电池侧能量 + 电网侧损耗 + 电池温升
  VL.chargeTime = function (batteryKWh, fromSoc, toSoc, btype, chargerKW, tempC, eff, taperExp, carPeakKW, ambientC) {
    const Cb = VL.batteryThermalKWhPerK(batteryKWh, btype), e = eff != null ? eff : 0.93;
    const peakCar = carPeakKW != null ? carPeakKW : chargerKW;
    const amb = ambientC != null ? ambientC : (tempC != null ? tempC : 20);
    let Tb = tempC != null ? tempC : 20, tbStart = Tb, tH = 0, grid = 0, batt = 0, loss = 0, peak = 0, curve = [];
    const lo = Math.min(fromSoc, toSoc), hi = Math.max(fromSoc, toSoc);
    const Cj = Cb * 3.6e6; // 电池热容 J/K
    const Vpack = btype === 'lfp' ? 350 : 380; // 电池包标称电压 V（LFP 350V / NMC 380V）
    const R25 = 0.020 * (100 / Math.max(20, batteryKWh)) * (taperExp === 'flash' ? 0.45 : 1); // 25°C 电池包内阻 Ω（100 kWh 普通 ≈ 0.020 Ω、闪充 ≈ 0.009 Ω，容量越大内阻越小）
    let heaterKWh = 0, heaterSec = 0;
    for (let soc = lo; soc < hi - 1e-6; soc += 1) {
      const taper = chargeTaper(soc + 0.5, btype, taperExp), tempF = chargeTempFactor(Tb, btype);
      const accept = peakCar * taper * tempF; // 车辆当前 SOC/温度下能接受的最大功率
      const Pgrid = Math.max(0.5, Math.min(chargerKW, accept)), Pbatt = Pgrid * e;
      const dE = batteryKWh * 0.01, dt = dE / Pbatt;
      const dGrid = Pgrid * dt, dLoss = dGrid - dE;
      // 低温主动加热：Tb<25°C 时 2.0 kW 加热（由充电桩供电），到 25°C 停止
      const heaterKW = Tb < VL.HEATER_TARGET ? VL.HEATER_POWER : 0;
      const dHeater = heaterKW * dt;
      // 内阻产热：Q = I²R，I = Pbatt / Vpack；低温内阻上升，高温略升
      const R = R25 * (Tb < 25 ? 1 + 0.008 * (25 - Tb) : 1 + 0.002 * (Tb - 25));
      const I = (Pbatt * 1000) / Vpack;
      const qRes = I * I * R / 1000; // kW
      const heatKW = qRes + heaterKW;
      // 散热：驻车 UA=25 W/K；Tb>35°C 主动冷却（35→40°C 线性升至 5 kW）
      const chillerW = Tb > 35 ? 5000 * clamp((Tb - 35) / 5, 0, 1) : 0;
      const coolKW = (25 * (Tb - amb) + chillerW) / 1000;
      // 充电中电池温度不下降（散热最多抵消产热）
      const dT = Math.max(0, (heatKW - coolKW) * 1000 * dt * 3600 / Cj);
      Tb = Math.min(48, Math.max(tbStart, Tb + dT));
      if (heaterKW > 0) { heaterKWh += dHeater; heaterSec += dt * 3600; }
      tH += dt; grid += dGrid + dHeater; batt += dE; loss += dLoss + dHeater; if (Pgrid > peak) peak = Pgrid;
      curve.push({ soc: Math.min(hi, soc + 1), kw: Pgrid, tb: Tb });
    }
    return { timeSec: tH * 3600, gridKWh: grid, battKWh: batt, lossKWh: loss, tempEnd: Tb, peakKW: peak, avgKW: tH > 0 ? grid / tH : 0, curve, heaterKWh, heaterSec };
  };
  // 完整 0-100% 充电曲线采样（用于展示）
  VL.chargeCurve = function (batteryKWh, btype, chargerKW, tempC, eff, taperExp, carPeakKW, ambientC) {
    const r = VL.chargeTime(batteryKWh, 0, 100, btype, chargerKW, tempC, eff, taperExp, carPeakKW, ambientC);
    return { curve: r.curve, fullTimeSec: r.timeSec, peakKW: r.peakKW, tempEnd: r.tempEnd };
  };
  // 用官方快充时间（如 10-80% 21 分钟）反推车型峰值充电功率，使曲线与厂家数据一致
  Object.keys(VL.PRESETS).forEach(id => {
    const p = VL.PRESETS[id]; if (!p || p.chargeMinutes == null) return;
    const target = p.chargeMinutes * 60, f = p.chargeFrom != null ? p.chargeFrom : 10, t = p.chargeTo != null ? p.chargeTo : 80;
    let lo = 40, hi = 1500;
    for (let it = 0; it < 26; it++) { const mid = (lo + hi) / 2; const sec = VL.chargeTime(p.vehicle.battery, f, t, p.batteryType, mid, 25, 0.93, p.chargeTaper, mid).timeSec; if (sec > target) lo = mid; else hi = mid; }
    p.chargePeakKW = Math.round(clamp((lo + hi) / 2, 50, 1500));
  });
  // 当前时段电价（谷 23-7 / 峰 10-14、17-21 / 平 其余）
  VL.pricePeriod = function (date) {
    const h = (date || new Date()).getHours();
    if (h >= 23 || h < 7) return 'valley';
    if ((h >= 10 && h < 14) || (h >= 17 && h < 21)) return 'peak';
    return 'flat';
  };

  // ---------- scenarios ----------
  VL.SCENARIOS = [
    { id: 'jam', name: '城市拥堵', sub: '25°C · 55% · 50m', cycle: 'jam', temp: 25, humidity: 55, altitude: 50, wind: 0, slope: 0, payload: 150, style: 'normal', thermal: 'mild' },
    { id: 'mixed', name: '城市综合', sub: '20°C · 55% · 50m', cycle: 'mixed', temp: 20, humidity: 55, altitude: 50, wind: 0, slope: 0, payload: 150, style: 'normal', thermal: 'mild' },
    { id: 'suburb', name: '市郊快速', sub: '20°C · 55% · 50m', cycle: 'suburb', temp: 20, humidity: 55, altitude: 50, wind: 0, slope: 0, payload: 150, style: 'normal', thermal: 'mild' },
    { id: 'highway', name: '高速巡航', sub: '20°C · 55% · 50m', cycle: 'highway', temp: 20, humidity: 55, altitude: 50, wind: 0, slope: 0, payload: 150, style: 'normal', thermal: 'mild' },
    { id: 'summer', name: '盛夏拥堵', sub: '38°C · 80% · 空调除湿', cycle: 'jam', temp: 38, humidity: 80, altitude: 50, wind: 0, slope: 0, payload: 150, style: 'normal', thermal: 'hot' },
    { id: 'winter', name: '寒冬高速', sub: '−5°C · 75% · 暖风除霜', cycle: 'highway', temp: -5, humidity: 75, altitude: 50, wind: 0, slope: 0, payload: 150, style: 'normal', thermal: 'cold' },
    { id: 'plateau', name: '高原高速', sub: '20°C · 40% · 3500m', cycle: 'highway', temp: 20, humidity: 40, altitude: 3500, wind: 0, slope: 0, payload: 150, style: 'normal', thermal: 'alt' }
  ];
  VL.THERMAL_COLORS = { mild: '#9aa096', hot: '#ff7a45', cold: '#7fb6e8', alt: '#d6ff4f' };
  function scenarioResult(state, specs, sc) {
    const params = simParams(state, specs); Object.assign(params, { temp: sc.temp, humidity: sc.humidity, altitude: sc.altitude, wind: sc.wind, slope: sc.slope, payload: sc.payload, hvacSet: 22, hvacOn: true, batteryTemp: sc.temp, preheat: false, usableMode: 'auto', usableManual: 0 });
    return simulate(getTrace(sc.cycle, 'normal'), params);
  }
  VL.scenarioResult = scenarioResult;

  // ---------- advisor ----------
  VL.buildAdvisor = function (state, specs, current) {
    const res = current.res, tips = [], startT = res.batteryTempStart, endT = res.batteryTempEnd, bType = state.batteryType || 'lfp';
    const hms = sec => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = sec % 60; return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s2).padStart(2, '0'); };
    if (state.preheat) {
      if (startT >= VL.HEATER_TARGET) {
        tips.push({ t: '电池预热（目标 25°C）', d: '当前电池 ' + startT.toFixed(0) + '°C 已达 25°C，预热器不启动、不额外耗电；行程平均可用电量 ' + res.usablePctAvg.toFixed(0) + '%。' });
      } else if (res.preheatReachSec >= 0) {
        tips.push({ t: '电池预热已开启（目标 25°C）', d: '2.0 kW 加热：行程第 ' + hms(res.preheatReachSec) + ' 电池达到 25°C 后自动停止，预热耗电 ' + res.heaterEnergy.toFixed(2) + ' kWh；电池 ' + startT.toFixed(0) + '°C → 25°C；可用电量随时间从 ' + res.usablePctStart.toFixed(0) + '% 升至 100%，行程平均 ' + res.usablePctAvg.toFixed(0) + '%；综合电耗 ' + res.cons.toFixed(1) + ' kWh/100km。' });
      } else {
        tips.push({ t: '电池预热已开启（行程内未达 25°C）', d: '本次行程时长 ' + hms(res.dur) + '，2.0 kW 加热使电池 ' + startT.toFixed(0) + '°C → ' + endT.toFixed(0) + '°C，预热耗电 ' + res.heaterEnergy.toFixed(2) + ' kWh；可用电量从 ' + res.usablePctStart.toFixed(0) + '% 升至 ' + res.usablePctEnd.toFixed(0) + '%，行程平均 ' + res.usablePctAvg.toFixed(0) + '%；综合电耗 ' + res.cons.toFixed(1) + ' kWh/100km。' });
      }
    } else if (startT <= 8) {
      tips.push({ t: '电池处于低温区间', d: '电池 ' + startT.toFixed(0) + '°C，' + (bType === 'lfp' ? 'LFP' : 'NMC') + ' 可用电量 ' + res.usableAuto.toFixed(1) + ' kWh；开启预热会额外耗电，但可把电池加热到 25°C，改善回收与可用电量。' });
    }
    if (specs.tirePressure < (specs.recPressure || 2.5) - 0.2) tips.push({ t: '胎压偏低', d: '当前 ' + specs.tirePressure.toFixed(1) + ' bar（厂家建议 ' + (specs.recPressure || 2.5).toFixed(1) + ' bar），实际滚阻系数 ' + specs.crrEff.toFixed(4) + '，建议补气至建议值。' });
    if (specs.rimSize >= 21) tips.push({ t: '大轮毂 / 低扁平比', d: '当前 ' + specs.rimSize + ' 英寸轮毂（' + specs.tireSpec + '），更大轮毂会增加滚阻与风阻；低风阻轮毂比多幅轮毂更省电。' });
    if (state.sideStep !== 'none') tips.push({ t: '脚踏板增加能耗', d: VL.SIDE_STEPS[state.sideStep].name + '：额外 ' + VL.SIDE_STEPS[state.sideStep].mass + ' kg、Cd +' + VL.SIDE_STEPS[state.sideStep].cd.toFixed(3) + '，电动踏板可收回、风阻代价更小。' });
    const comp = res.comp, pos = Math.max(res.posTotal, 0.01), parts = [{ n: '空气阻力', v: comp.aero }, { n: '滚动阻力', v: comp.roll }, { n: '加速与爬坡', v: comp.accel }, { n: '空调与电器', v: comp.aux }, { n: '驱动损耗', v: comp.drive }].filter(x => x.v > 0.02).sort((a, b) => b.v - a.v);
    if (parts[0]) tips.push({ t: '主要能耗：' + parts[0].n, d: '约占需求侧的 ' + Math.round(parts[0].v / pos * 100) + '%。' + (parts[0].n === '空气阻力' ? '车速越高，风阻按平方增长。' : parts[0].n === '空调与电器' ? '停车与低速时附件占比会被放大。' : '它持续影响每一公里。') });
    const sA = simulateSteady(Object.assign({}, state, { preheat: false }), specs, 100).cons, sB = simulateSteady(Object.assign({}, state, { preheat: false }), specs, 110).cons;
    if (sA > 0.2) tips.push({ t: '车速敏感度', d: '100 → 110 km/h，等速电耗约从 ' + sA.toFixed(1) + ' 升至 ' + sB.toFixed(1) + ' kWh/100km（+' + Math.round((sB / sA - 1) * 100) + '%）。' });
    if (state.altitude >= 1200) tips.push({ t: '高原空气更稀薄', d: '海拔 ' + state.altitude + ' m 空气密度 ' + res.rho.toFixed(3) + ' kg/m³，比海平面低约 ' + Math.round((1 - res.rho / 1.225) * 100) + '%，高速风阻同步下降。' });
    if (!tips.length) tips.push({ t: '保持观察', d: '当前设定接近温和工况，可拖动车速、电池温度或轮毂轮胎参数观察电耗变化。' });
    return tips.slice(0, 3);
  };
})();






