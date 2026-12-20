/* ============================================================
   VOLTLAB · car3d.js (v3)
   Parametric body styles / 60+ presets, custom WebGL renderer,
   drag handles, dimension overlay, wheels & streamlines
   ============================================================ */
(function () {
  'use strict';
  const VL = window.VL;
  const { clamp, lerp, smoothstep, surfacePoint, yTopAt, yBottomAt, bodyHalfWidthAt } = VL;

  function mat4Perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }
  function mat4LookAt(eye, center, up) {
    let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
    let zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    let xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0, -(xx * eye[0] + xy * eye[1] + xz * eye[2]), -(yx * eye[0] + yy * eye[1] + yz * eye[2]), -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1]);
  }
  function mat4Mul(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return out;
  }
  function addTri(arr, p1, n1, p2, n2, p3, n3) { arr.push(p1[0], p1[1], p1[2], n1[0], n1[1], n1[2], p2[0], p2[1], p2[2], n2[0], n2[1], n2[2], p3[0], p3[1], p3[2], n3[0], n3[1], n3[2]); }
  function addQuad(arr, a, na, b, nb, c, nc, d, nd) { addTri(arr, a, na, b, nb, c, nc); addTri(arr, a, na, c, nc, d, nd); }
  function addXQuad(arr, x, y0, y1, z0, z1, nx) {
    const n = [nx, 0, 0], a = [x, y0, z0], b = [x, y0, z1], c = [x, y1, z1], d = [x, y1, z0];
    addTri(arr, a, n, b, n, c, n); addTri(arr, a, n, c, n, d, n);
  }
  function addDiscZ(arr, cx, cy, z, radius, nz, segs) {
    const n = [0, 0, nz], c = [cx, cy, z];
    for (let i = 0; i < segs; i++) { const a0 = i / segs * Math.PI * 2, a1 = (i + 1) / segs * Math.PI * 2; addTri(arr, c, n, [cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, z], n, [cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, z], n); }
  }
  function addBox(arr, cx, cy, cz, sx, sy, sz) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2, x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy, z0 = cz - hz, z1 = cz + hz;
    addQuad(arr, [x1, y0, z0], [1, 0, 0], [x1, y0, z1], [1, 0, 0], [x1, y1, z1], [1, 0, 0], [x1, y1, z0], [1, 0, 0]);
    addQuad(arr, [x0, y0, z1], [-1, 0, 0], [x0, y0, z0], [-1, 0, 0], [x0, y1, z0], [-1, 0, 0], [x0, y1, z1], [-1, 0, 0]);
    addQuad(arr, [x0, y1, z1], [0, 1, 0], [x1, y1, z1], [0, 1, 0], [x1, y1, z0], [0, 1, 0], [x0, y1, z0], [0, 1, 0]);
    addQuad(arr, [x0, y0, z0], [0, -1, 0], [x1, y0, z0], [0, -1, 0], [x1, y0, z1], [0, -1, 0], [x0, y0, z1], [0, -1, 0]);
    addQuad(arr, [x0, y0, z1], [0, 0, 1], [x1, y0, z1], [0, 0, 1], [x1, y1, z1], [0, 0, 1], [x0, y1, z1], [0, 0, 1]);
    addQuad(arr, [x1, y0, z0], [0, 0, -1], [x0, y0, z0], [0, 0, -1], [x0, y1, z0], [0, 0, -1], [x1, y1, z0], [0, 0, -1]);
  }
  function addEllipsoid(arr, cx, cy, cz, rx, ry, rz, su, sv) {
    const pt = (u, v) => {
      const theta = u * Math.PI * 2, phi = v * Math.PI, nx = Math.sin(phi) * Math.cos(theta), ny = Math.cos(phi), nz = Math.sin(phi) * Math.sin(theta);
      const p = [cx + nx * rx, cy + ny * ry, cz + nz * rz]; let n = [nx / rx, ny / ry, nz / rz]; const l = Math.hypot(n[0], n[1], n[2]) || 1;
      return [p, [n[0] / l, n[1] / l, n[2] / l]];
    };
    for (let i = 0; i < su; i++) for (let j = 0; j < sv; j++) {
      const [p00, n00] = pt(i / su, j / sv), [p10, n10] = pt((i + 1) / su, j / sv), [p11, n11] = pt((i + 1) / su, (j + 1) / sv), [p01, n01] = pt(i / su, (j + 1) / sv);
      if (j > 0) addTri(arr, p00, n00, p10, n10, p11, n11);
      if (j < sv - 1) addTri(arr, p00, n00, p11, n11, p01, n01);
    }
  }

  const N_RING = 96;
  function buildStations(profile) {
    const raw = [0, profile.rearGlassStart, profile.sideRearStart, profile.bP - 0.013, profile.bP + 0.013, profile.frontEnd, profile.roofEnd, profile.cowl, 0.215, 0.785, 1];
    const breaks = [];
    raw.filter(t => t > 0.006 && t < 0.994).sort((a, b) => a - b).forEach(t => { if (!breaks.length || t - breaks[breaks.length - 1] > 0.008) breaks.push(t); });
    const set = [0].concat(breaks, [1]), N = 90;
    for (let i = 1; i < N; i++) { const v = i / N; if (!set.some(b => Math.abs(b - v) < 0.0036)) set.push(v); }
    set.sort((a, b) => a - b);
    const out = [];
    for (const v of set) if (!out.length || v - out[out.length - 1] > 0.0015) out.push(v);
    out[0] = 0; out[out.length - 1] = 1; return out;
  }
  function sampleRing(t, dims, profile, clearance, N) {
    const M = 200, dense = new Array(M + 1);
    for (let m = 0; m <= M; m++) dense[m] = surfacePoint(t, -Math.PI / 2 + Math.PI * 2 * m / M, dims, profile, clearance);
    const cum = new Array(M + 1); cum[0] = 0; let total = 0;
    for (let m = 0; m < M; m++) { const a = dense[m], b = dense[m + 1]; total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); cum[m + 1] = total; }
    const pts = new Array(N); let seg = 0;
    for (let k = 0; k < N; k++) {
      const target = total * k / N; while (seg < M - 1 && cum[seg + 1] < target) seg++;
      const a = dense[seg], b = dense[seg + 1], span = (cum[seg + 1] - cum[seg]) || 1, f = clamp((target - cum[seg]) / span, 0, 1);
      pts[k] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
    }
    return pts;
  }
  function classifyFace(info, profile, extras) {
    const tm = info.t, v = info.v, r = info.r;
    if (r > 0.58 && v > 0.63 && v < 0.912) {
      if (tm > profile.sideRearStart && tm < profile.bP - 0.013) return 'glass';
      if (tm > profile.bP + 0.013 && tm < profile.frontEnd) return 'glass';
      if (tm > profile.bP - 0.013 && tm < profile.bP + 0.013) return 'gloss';
    }
    if (v > 0.925 && r < profile.topR) {
      if (tm > profile.rearGlassStart && tm < profile.roofStart - 0.012) return 'glass';
      if (tm > profile.roofEnd + 0.012 && tm < profile.cowl - 0.004) return 'glass';
    }
    const rockerV = extras.rugged ? 0.25 : 0.215, rockerT0 = extras.rugged ? 0.18 : 0.215, rockerT1 = extras.rugged ? 0.82 : 0.785;
    if (r > 0.60 && v < rockerV && tm > rockerT0 && tm < rockerT1) return 'trim';
    return 'paint';
  }

  function buildCarStatic(model) {
    const { L, W, H } = model.dims, dims = { L, W, H }, specs = model.specs, profile = specs.profile, clearance = specs.clearance, extras = model.extras || {}, wl = specs.geom;
    const stations = buildStations(profile), S = stations.length, P = new Array(S), Nn = new Array(S);
    for (let i = 0; i < S; i++) { P[i] = sampleRing(stations[i], dims, profile, clearance, N_RING); Nn[i] = new Array(N_RING); }
    for (let i = 0; i < S; i++) {
      const im = i > 0 ? i - 1 : i, ip = i < S - 1 ? i + 1 : i;
      for (let k = 0; k < N_RING; k++) {
        const km = (k - 1 + N_RING) % N_RING, kp = (k + 1) % N_RING, a = P[im][k], b = P[ip][k], c = P[i][km], d = P[i][kp];
        const ax = b[0] - a[0], ay = b[1] - a[1], az = b[2] - a[2], bx = d[0] - c[0], by = d[1] - c[1], bz = d[2] - c[2];
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const len = Math.hypot(nx, ny, nz) || 1;
        Nn[i][k] = [nx / len, ny / len, nz / len];
      }
    }
    const mats = { paint: [], glass: [], gloss: [], trim: [], lightF: [], lightR: [] };
    const holeR = specs.wheelR + 0.060, holeR2 = holeR * holeR, wheelX = [wl.wb / 2, -wl.wb / 2];
    for (let i = 0; i < S - 1; i++) {
      const tm = (stations[i] + stations[i + 1]) / 2, yB = yBottomAt(tm, H, profile, clearance), yT = yTopAt(tm, H, profile), wm = 0.5 * W * profile.width(tm);
      for (let k = 0; k < N_RING; k++) {
        const k1 = (k + 1) % N_RING, p00 = P[i][k], p01 = P[i][k1], p11 = P[i + 1][k1], p10 = P[i + 1][k];
        const cx = (p00[0] + p01[0] + p11[0] + p10[0]) / 4, cy = (p00[1] + p01[1] + p11[1] + p10[1]) / 4, cz = (p00[2] + p01[2] + p11[2] + p10[2]) / 4;
        const v = (cy - yB) / (yT - yB), r = Math.abs(cz) / wm;
        if (r > 0.40) {
          const dxF = cx - wheelX[0], dxR = cx - wheelX[1], dy = cy - specs.wheelR;
          if (dxF * dxF + dy * dy < holeR2 || dxR * dxR + dy * dy < holeR2) continue;
        }
        const mat = classifyFace({ t: tm, x: cx, y: cy, z: cz, v, r }, profile, extras);
        addQuad(mats[mat], p00, Nn[i][k], p01, Nn[i][k1], p11, Nn[i + 1][k1], p10, Nn[i + 1][k]);
      }
    }
    function cap(x, nx, ringIdx) {
      const ring = P[ringIdx]; let cy = 0; for (let k = 0; k < N_RING; k++) cy += ring[k][1]; cy /= N_RING;
      const c = [x, cy, 0], n = [nx, 0, 0];
      for (let k = 0; k < N_RING; k++) addTri(mats.paint, c, n, ring[k], n, ring[(k + 1) % N_RING], n);
    }
    cap(L / 2, 1, S - 1); cap(-L / 2, -1, 0);
    // mirrors
    const tM = clamp(profile.frontEnd + 0.03, 0.45, profile.cowl - 0.02), xM = -L / 2 + tM * L;
    const yM = yBottomAt(tM, H, profile, clearance) + 0.66 * (yTopAt(tM, H, profile) - yBottomAt(tM, H, profile, clearance)), wM = 0.5 * W * profile.width(tM);
    for (const side of [1, -1]) addEllipsoid(mats.paint, xM, yM, side * (wM + 0.04), 0.10, 0.05, 0.062, 12, 8);
    // door handles
    for (const tH of [profile.bP + 0.06, profile.bP - 0.06]) {
      const tt = clamp(tH, 0.14, 0.86), xH = -L / 2 + tt * L, yB0 = yBottomAt(tt, H, profile, clearance), yT0 = yTopAt(tt, H, profile), yH = yB0 + 0.63 * (yT0 - yB0) - 0.085;
      const zS = bodyHalfWidthAt(tt, yH, dims, profile, clearance);
      if (zS > 0.05) for (const side of [1, -1]) addBox(mats.gloss, xH, yH, side * (zS + 0.004), 0.145, 0.022, 0.014);
    }
    // front / rear fascia
    {
      const xF = L / 2, yF0 = yBottomAt(1, H, profile, clearance), yF1 = yTopAt(1, H, profile), hwF = 0.5 * W * profile.width(1);
      if (extras.rugged) {
        addXQuad(mats.trim, xF + 0.006, yF0 + 0.02, yF0 + 0.16, -0.86 * hwF, 0.86 * hwF, 1);
        addXQuad(mats.trim, xF + 0.010, yF0 + 0.20, yF1 - 0.13, -0.50 * hwF, 0.50 * hwF, 1);
        for (let i = 0; i < 3; i++) { const gy = lerp(yF0 + 0.25, yF1 - 0.19, i / 2); addXQuad(mats.gloss, xF + 0.013, gy - 0.011, gy + 0.011, -0.46 * hwF, 0.46 * hwF, 1); }
        const hy = yF1 - 0.18, hz0 = 0.58 * hwF, hz1 = 0.84 * hwF;
        for (const side of [1, -1]) { const z0 = side > 0 ? hz0 : -hz1, z1 = side > 0 ? hz1 : -hz0; addXQuad(mats.trim, xF + 0.010, hy - 0.078, hy + 0.078, z0 - 0.015, z1 + 0.015, 1); addXQuad(mats.lightF, xF + 0.014, hy - 0.042, hy + 0.042, z0 + 0.022, z1 - 0.022, 1); }
        addXQuad(mats.paint, xF + 0.012, yF0 + 0.025, yF0 + 0.08, -0.34 * hwF, 0.34 * hwF, 1);
      } else {
        addXQuad(mats.trim, xF + 0.006, yF0 + 0.02, yF0 + 0.15, -0.80 * hwF, 0.80 * hwF, 1);
        const barY = yF1 - 0.115;
        addXQuad(mats.trim, xF + 0.010, barY - 0.048, barY + 0.048, -0.88 * hwF, 0.88 * hwF, 1);
        addXQuad(mats.lightF, xF + 0.014, barY - 0.017, barY + 0.017, -0.85 * hwF, 0.85 * hwF, 1);
        addXQuad(mats.lightF, xF + 0.014, barY - 0.086, barY - 0.017, -0.85 * hwF, -0.85 * hwF + 0.034, 1);
        addXQuad(mats.lightF, xF + 0.014, barY - 0.086, barY - 0.017, 0.85 * hwF - 0.034, 0.85 * hwF, 1);
        const cz0 = 0.68 * hwF;
        addXQuad(mats.trim, xF + 0.011, yF0 + 0.185, yF0 + 0.30, -cz0 - 0.022, -cz0 + 0.022, 1);
        addXQuad(mats.trim, xF + 0.011, yF0 + 0.185, yF0 + 0.30, cz0 - 0.022, cz0 + 0.022, 1);
      }
      const xR = -L / 2, yR0 = yBottomAt(0, H, profile, clearance), yR1 = yTopAt(0, H, profile), hwR = 0.5 * W * profile.width(0);
      if (extras.rugged) {
        addXQuad(mats.trim, xR - 0.006, yR0 + 0.02, yR0 + 0.17, -0.86 * hwR, 0.86 * hwR, -1);
        for (const side of [1, -1]) { const zc = side * 0.72 * hwR; addXQuad(mats.trim, xR - 0.010, yR0 + 0.20, yR1 - 0.09, zc - 0.075, zc + 0.075, -1); addXQuad(mats.lightR, xR - 0.014, yR0 + 0.24, yR1 - 0.13, zc - 0.04, zc + 0.04, -1); }
        addXQuad(mats.paint, xR - 0.012, yR0 + 0.03, yR0 + 0.075, -0.28 * hwR, 0.28 * hwR, -1);
      } else {
        addXQuad(mats.trim, xR - 0.006, yR0 + 0.02, yR0 + 0.15, -0.76 * hwR, 0.76 * hwR, -1);
        const barY = yR1 - 0.155;
        addXQuad(mats.trim, xR - 0.010, barY - 0.05, barY + 0.05, -0.88 * hwR, 0.88 * hwR, -1);
        addXQuad(mats.lightR, xR - 0.014, barY - 0.019, barY + 0.019, -0.85 * hwR, 0.85 * hwR, -1);
        addXQuad(mats.lightR, xR - 0.014, barY - 0.088, barY - 0.019, -0.85 * hwR, -0.85 * hwR + 0.04, -1);
        addXQuad(mats.lightR, xR - 0.014, barY - 0.088, barY - 0.019, 0.85 * hwR - 0.04, 0.85 * hwR, -1);
      }
    }
    if (extras.roofRails) {
      const t0 = profile.roofStart + 0.035, t1 = profile.roofEnd - 0.03, nSeg = 4, zR = 0.64 * W / 2;
      for (const side of [1, -1]) for (let s = 0; s < nSeg; s++) {
        const ta = lerp(t0, t1, s / nSeg), tb = lerp(t0, t1, (s + 1) / nSeg), tm = (ta + tb) / 2, xm = -L / 2 + tm * L, ym = yTopAt(tm, H, profile) + 0.045;
        addBox(mats.trim, xm, ym, side * zR, (tb - ta) * L + 0.025, 0.038, 0.05);
      }
    }
    if (extras.rearBox) {
      const yR0 = yBottomAt(0, H, profile, clearance), yR1 = yTopAt(0, H, profile), hc = 0.52 * (yR1 - yR0), yC = yR0 + hc, sy = Math.min(0.48, hc * 0.95), sz = 0.72;
      addBox(mats.trim, -L / 2 - 0.035, yC, 0, 0.07, sy * 0.9, sz * 0.92); addBox(mats.paint, -L / 2 - 0.165, yC, 0, 0.24, sy, sz); addBox(mats.trim, -L / 2 - 0.29, yC - 0.01, 0, 0.02, 0.035, sz * 0.55);
    }
    if (extras.rugged) for (const side of [1, -1]) addBox(mats.trim, 0, clearance * 0.55 + 0.02, side * (0.5 * W * 0.93 + 0.05), 0.48 * wl.wb, 0.05, 0.14);
    // MPV sliding-door rail
    if (profile.style === 'mpv') {
      for (const side of [1, -1]) {
        const tt = clamp(profile.bP + 0.08, 0.2, 0.75), xH = -L / 2 + tt * L, yB0 = yBottomAt(tt, H, profile, clearance), yT0 = yTopAt(tt, H, profile), yH = yB0 + 0.63 * (yT0 - yB0) - 0.02;
        const zS = bodyHalfWidthAt(tt, yH, dims, profile, clearance); if (zS > 0.05) addBox(mats.trim, xH, yH, side * (zS + 0.006), 0.72 * wl.wb * 0.5, 0.018, 0.012);
      }
    }
    function addArchTrim(wheelX0) {
      const segs = 60, r0 = specs.wheelR + 0.026, r1 = specs.wheelR + 0.102, aStart = -0.42, aEnd = Math.PI + 0.42;
      for (const side of [1, -1]) {
        const outer = [], inner = [];
        for (let i = 0; i <= segs; i++) {
          const a = lerp(aStart, aEnd, i / segs), ca = Math.cos(a), sa = Math.sin(a), xo = wheelX0 + r1 * ca, yo = specs.wheelR + r1 * sa, xi = wheelX0 + r0 * ca, yi = specs.wheelR + r0 * sa;
          const zo = bodyHalfWidthAt(clamp((xo + L / 2) / L, 0.001, 0.999), yo, dims, profile, clearance), zi = bodyHalfWidthAt(clamp((xi + L / 2) / L, 0.001, 0.999), yi, dims, profile, clearance);
          outer.push(zo > 0.03 ? [xo, yo, side * (zo + 0.013)] : null); inner.push(zi > 0.03 ? [xi, yi, side * (zi + 0.013)] : null);
        }
        const n = [0, 0, side];
        for (let i = 0; i < segs; i++) { const a = outer[i], b = outer[i + 1], c = inner[i + 1], d = inner[i]; if (!a || !b || !c || !d) continue; addQuad(mats.trim, a, n, b, n, c, n, d, n); }
      }
    }
    addArchTrim(wl.wb / 2); addArchTrim(-wl.wb / 2);
    for (const ax of [{ x: wl.wb / 2 }, { x: -wl.wb / 2 }]) for (const side of [1, -1]) addDiscZ(mats.trim, ax.x, specs.wheelR, side * wl.archZ, specs.wheelR + 0.13, side, 40);
    const out = {}; for (const key of Object.keys(mats)) out[key] = Float32Array.from(mats[key]); return out;
  }

  function buildWheels(model, spin) {
    const wl = model.specs.geom, R = wl.R, tw = wl.tireWidth, outerZ = wl.outerZ, tire = [], rim = [], rimDark = [], N = 36, TAU = Math.PI * 2;
    function addWheel(cx, cy, side, outerZ0, R0, tw0, ang) {
      const ca = Math.cos(ang), sa = Math.sin(ang), rot = (lx, ly) => [lx * ca - ly * sa, lx * sa + ly * ca];
      const P = (r, th, wz) => { const [rx, ry] = rot(r * Math.cos(th), r * Math.sin(th)); return [cx + rx, cy + ry, side * (outerZ0 - wz)]; };
      const D = (nx, ny, nzo) => { const [rx, ry] = rot(nx, ny); return [rx, ry, side * nzo]; };
      const outward = [0, 0, side];
      for (let i = 0; i < N; i++) { const th0 = i / N * TAU, th1 = (i + 1) / N * TAU, n0 = D(Math.cos(th0), Math.sin(th0), 0), n1 = D(Math.cos(th1), Math.sin(th1), 0); addQuad(tire, P(R0, th0, 0), n0, P(R0, th1, 0), n1, P(R0, th1, tw0), n1, P(R0, th0, tw0), n0); }
      const rIn = 0.715 * R0;
      for (let i = 0; i < N; i++) {
        const th0 = i / N * TAU, th1 = (i + 1) / N * TAU;
        addQuad(tire, P(rIn, th0, 0.0015), outward, P(rIn, th1, 0.0015), outward, P(R0, th1, 0.0015), outward, P(R0, th0, 0.0015), outward);
        const inn = [0, 0, -side];
        addQuad(tire, P(rIn, th0, tw0 - 0.0015), inn, P(rIn, th1, tw0 - 0.0015), inn, P(R0, th1, tw0 - 0.0015), inn, P(R0, th0, tw0 - 0.0015), inn);
      }
      addAnnulusZLocal(rim, P, outward, 0.635 * R0, 0.735 * R0, 0.006, N); addDiscLocal(rimDark, P, outward, 0.672 * R0, 0.024, N);
      for (let s = 0; s < 5; s++) {
        const phi = s / 5 * TAU + 0.28, c = Math.cos(phi), sn = Math.sin(phi), r0 = 0.08 * R0, r1 = 0.682 * R0, w0 = 0.082 * R0, w1 = 0.042 * R0;
        const A = P2(r0 * c - w0 * sn, r0 * sn + w0 * c, 0.011), B = P2(r0 * c + w0 * sn, r0 * sn - w0 * c, 0.011), C = P2(r1 * c + w1 * sn, r1 * sn - w1 * c, 0.011), Dd = P2(r1 * c - w1 * sn, r1 * sn + w1 * c, 0.011);
        addQuad(rim, A, outward, B, outward, C, outward, Dd, outward);
      }
      addDiscLocal(rim, P, outward, 0.145 * R0, 0.006, 24); addDiscLocal(rimDark, P, outward, 0.05 * R0, 0.002, 18);
      function P2(lx, ly, wz) { const [rx, ry] = rot(lx, ly); return [cx + rx, cy + ry, side * (outerZ0 - wz)]; }
      function addDiscLocal(arr, Pf, n, radius, wz, segs) { const c = Pf(0, 0, wz); for (let i = 0; i < segs; i++) { const th0 = i / segs * TAU, th1 = (i + 1) / segs * TAU; addTri(arr, c, n, Pf(radius, th0, wz), n, Pf(radius, th1, wz), n); } }
      function addAnnulusZLocal(arr, Pf, n, r0, r1, wz, segs) { for (let i = 0; i < segs; i++) { const th0 = i / segs * TAU, th1 = (i + 1) / segs * TAU; addQuad(arr, Pf(r0, th0, wz), n, Pf(r0, th1, wz), n, Pf(r1, th1, wz), n, Pf(r1, th0, wz), n); } }
    }
    for (const x of [wl.wb / 2, -wl.wb / 2]) for (const side of [1, -1]) addWheel(x, R, side, outerZ, R, tw, -spin);
    return { tire: Float32Array.from(tire), rim: Float32Array.from(rim), rimDark: Float32Array.from(rimDark) };
  }

  function buildStreamlines(model) {
    const { L, W, H } = model.dims, dims = { L, W, H }, profile = model.specs.profile, clearance = model.specs.clearance;
    const xStart = L / 2 + 2.9, xEnd = -L / 2 - 2.9, M = 50, lines = [], smax = (a, b, k) => 0.5 * (a + b + Math.sqrt((a - b) * (a - b) + k * k));
    const topDefs = [{ z: 0.00, free: 0.66, gap: 0.085, lime: 0 }, { z: 0.30, free: 0.68, gap: 0.10, lime: 0 }, { z: -0.30, free: 0.68, gap: 0.10, lime: 0 }, { z: 0.54, free: 0.74, gap: 0.15, lime: 1 }, { z: -0.54, free: 0.74, gap: 0.15, lime: 0 }, { z: 0.40, free: 1.04, gap: 0.045, lime: 0 }, { z: -0.40, free: 1.04, gap: 0.045, lime: 1 }];
    for (const def of topDefs) {
      const pts = [], freeY = def.free * H;
      for (let i = 0; i < M; i++) { const u = i / (M - 1), x = lerp(xStart, xEnd, u), tc = clamp((x + L / 2) / L, 0, 1), yTop = yTopAt(tc, H, profile) + def.gap; pts.push([x, smax(freeY, yTop, 0.12) + 0.010 * Math.sin(u * Math.PI * 2 + def.z * 4.0), def.z * W / 2 * (0.96 + 0.04 * Math.sin(Math.PI * u))]); }
      lines.push({ pts, lime: def.lime, phase: lines.length * 0.173 });
    }
    const sideDefs = [{ fy: 0.36, clear: 0.17, lime: 0 }, { fy: 0.57, clear: 0.27, lime: 1 }];
    for (const side of [1, -1]) for (const def of sideDefs) {
      const y = H * def.fy, pts = [];
      for (let i = 0; i < M; i++) { const u = i / (M - 1), x = lerp(xStart, xEnd, u), tc = clamp((x + L / 2) / L, 0.0005, 0.9995), hw = bodyHalfWidthAt(tc, y, dims, profile, clearance); pts.push([x, y + 0.010 * Math.sin(u * Math.PI * 2 + side), side * (smax(hw, 0.34 * W, 0.08) + def.clear)]); }
      lines.push({ pts, lime: def.lime, phase: lines.length * 0.173 });
    }
    const verts = [];
    for (const ln of lines) {
      let dist = 0; const n = ln.pts.length - 1;
      for (let i = 0; i < n; i++) {
        const p0 = ln.pts[i], p1 = ln.pts[i + 1], seg = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]), u0 = i / n, u1 = (i + 1) / n;
        const e0 = smoothstep(0, 0.10, u0) * (1 - smoothstep(0.90, 1, u0)), e1 = smoothstep(0, 0.10, u1) * (1 - smoothstep(0.90, 1, u1));
        verts.push(p0[0], p0[1], p0[2], dist, e0, ln.phase, ln.lime, p1[0], p1[1], p1[2], dist + seg, e1, ln.phase, ln.lime); dist += seg;
      }
    }
    return Float32Array.from(verts);
  }

  const CAR_VS = `attribute vec3 aPos; attribute vec3 aNormal; uniform mat4 uVP; varying vec3 vN; varying vec3 vP; void main(){ vP=aPos; vN=aNormal; gl_Position=uVP*vec4(aPos,1.0); }`;
  const CAR_FS = `
    precision highp float; varying vec3 vN; varying vec3 vP;
    uniform vec3 uCam, uBase, uEmissive, uLime; uniform float uMetal, uRough, uClear, uEnvScale;
    vec3 envMap(vec3 r){
      float h=r.y; vec3 col=mix(vec3(0.012,0.017,0.015),vec3(0.045,0.058,0.052),smoothstep(-0.45,0.0,h));
      col=mix(col,vec3(0.15,0.19,0.17),smoothstep(0.0,0.42,h)); col=mix(col,vec3(0.52,0.62,0.57),smoothstep(0.42,0.95,h));
      float az=atan(r.z,r.x); float s1=smoothstep(0.52,0.86,sin(az*2.0+1.1)); s1*=smoothstep(0.06,0.26,h)*(1.0-smoothstep(0.60,0.84,h));
      float s2=smoothstep(0.66,0.94,sin(az-0.35)); s2*=smoothstep(0.26,0.48,h)*(1.0-smoothstep(0.76,0.92,h));
      col+=vec3(1.0,1.04,0.98)*s1*1.55; col+=vec3(0.72,0.92,0.82)*s2*0.85;
      float hor=1.0-smoothstep(0.0,0.045,abs(h-0.05)); col+=vec3(0.70,0.80,0.74)*hor*0.5; col+=uLime*smoothstep(-0.05,-0.62,h)*0.14; return col;
    }
    void main(){
      vec3 N=normalize(vN), V=normalize(uCam-vP); float NdotV=max(dot(N,V),0.0);
      vec3 L1=normalize(vec3(0.45,0.82,0.55)), L2=normalize(vec3(-0.72,0.35,-0.55));
      vec3 F0=mix(vec3(0.045),uBase,uMetal); vec3 F=F0+(1.0-F0)*pow(1.0-NdotV,5.0);
      vec3 R=reflect(-V,N), env=envMap(R); float ndl=max(dot(N,L1),0.0); float ao=mix(0.68,1.0,smoothstep(0.12,0.72,vP.y));
      vec3 diffuse=uBase*(0.04+0.68*ndl)*(1.0-0.70*uMetal)*ao; vec3 refl=env*F*(0.46+0.92*uClear)*uEnvScale*mix(0.72,1.0,ao);
      vec3 H=normalize(L1+V); float sp=pow(max(dot(N,H),0.0),mix(160.0,24.0,uRough)); vec3 direct=vec3(1.0,0.97,0.90)*sp*(0.30+1.05*uClear);
      float rimD=max(dot(N,L2),0.0); vec3 rim=vec3(0.38,0.54,0.47)*pow(1.0-NdotV,2.4)*(0.14+0.5*rimD); float under=max(-N.y,0.0)*0.32;
      vec3 col=diffuse+refl+direct+rim+uLime*under+uEmissive; col=pow(max(col,0.0),vec3(1.0/2.2)); gl_FragColor=vec4(col,1.0);
    }`;
  const GROUND_VS = `attribute vec3 aPos; uniform mat4 uVP; varying vec3 vPos; void main(){ vPos=aPos; gl_Position=uVP*vec4(aPos,1.0); }`;
  const GROUND_FS = `
    precision highp float; varying vec3 vPos; uniform float uTime, uCarL, uCarW; uniform vec3 uLime;
    float line(float d,float w){ return 1.0-smoothstep(0.0,w,abs(d)); }
    void main(){
      vec2 p=vPos.xz; float r=length(p);
      float sh=1.0-smoothstep(0.12,1.0,length(vec2(p.x/(uCarL*0.54),p.y/(uCarW*0.68)))); float sh2=1.0-smoothstep(0.0,0.74,length(vec2(p.x/(uCarL*0.50),p.y/(uCarW*0.58))));
      float shadowA=clamp(sh*0.62+sh2*0.42,0.0,0.94); vec3 col=vec3(0.0); float a=shadowA;
      float glowA=exp(-r*r*0.075)*0.075; col=uLime*glowA+col*(1.0-glowA); a=glowA+a*(1.0-glowA);
      float gx=abs(fract(p.x/0.75+0.5)-0.5)*0.75, gz=abs(fract(p.y/0.75+0.5)-0.5)*0.75, gw=0.006+0.0035*smoothstep(2.0,8.0,r);
      float grid=max(1.0-smoothstep(0.0,gw,gx),1.0-smoothstep(0.0,gw,gz)); grid*=(1.0-smoothstep(2.8,7.6,r))*0.34;
      float ring=line(r-2.25,0.016); ring=max(ring,line(r-3.15,0.013)*0.72); ring=max(ring,line(r-4.40,0.014)*0.45);
      float ang=atan(p.y,p.x), tickStep=3.14159265/12.0, tickDist=abs(fract(ang/tickStep+0.5)-0.5)*tickStep*r;
      float ticks=(1.0-smoothstep(0.0,0.018,tickDist))*step(2.25,r)*(1.0-smoothstep(2.56,2.60,r))*0.82;
      float lineA=(grid*0.38+ring*0.58+ticks*0.72)*(1.0-smoothstep(4.8,7.8,r)); vec3 lineCol=mix(vec3(0.75,0.80,0.76),uLime,0.32);
      col=lineCol*lineA+col*(1.0-lineA); a=lineA+a*(1.0-lineA);
      float band=smoothstep(3.15,3.22,r)*(1.0-smoothstep(4.32,4.40,r)); float sweepA=pow(max(0.0,cos(ang-uTime*0.20)),14.0)*band*0.22;
      col=uLime*sweepA+col*(1.0-sweepA); a=sweepA+a*(1.0-sweepA); float fade=1.0-smoothstep(5.4,8.6,r); gl_FragColor=vec4(col*fade,a*fade);
    }`;
  const STREAM_VS = `attribute vec3 aPos; attribute float aDist, aEdge, aPhase, aLime; uniform mat4 uVP; uniform float uTime, uFlow; varying float vAlpha, vLime;
    void main(){ gl_Position=uVP*vec4(aPos,1.0); float ph=fract(aDist*0.30-uTime*uFlow+aPhase); float dash=smoothstep(0.0,0.16,ph)*(1.0-smoothstep(0.34,0.52,ph)); vAlpha=aEdge*(0.055+0.46*dash); vLime=aLime; }`;
  const STREAM_FS = `precision mediump float; varying float vAlpha, vLime; void main(){ vec3 c=mix(vec3(0.70,0.78,0.74),vec3(0.84,1.0,0.31),vLime); gl_FragColor=vec4(c*vAlpha,vAlpha); }`;

  function compile(gl, type, src) { const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(sh); gl.deleteShader(sh); throw new Error('Shader compile failed: ' + log); } return sh; }
  function link(gl, vsSrc, fsSrc) { const prog = gl.createProgram(); gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vsSrc)); gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, fsSrc)); gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Program link failed: ' + gl.getProgramInfoLog(prog)); return prog; }

  const FOV = 30 * Math.PI / 180, HOME = { yaw: 0.86, pitch: 0.27, zoom: 1.0 }, LIME_DISPLAY = [0.84, 1.0, 0.31], LIME_LIN = VL.hexToLinear('#d6ff4f');

  function initCarStage(opts) {
    const stageEl = opts.stage, glCanvas = opts.glCanvas, overlay = opts.overlay, handleEls = opts.handles, octx = overlay.getContext('2d');
    let gl = null;
    try { gl = glCanvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance' }) || glCanvas.getContext('experimental-webgl', { alpha: true, antialias: true, premultipliedAlpha: true }); } catch (e) { gl = null; }
    if (!gl) { if (opts.onNoWebGL) opts.onNoWebGL(); return null; }
    const carProg = link(gl, CAR_VS, CAR_FS), groundProg = link(gl, GROUND_VS, GROUND_FS), streamProg = link(gl, STREAM_VS, STREAM_FS);
    const carLoc = { aPos: gl.getAttribLocation(carProg, 'aPos'), aNormal: gl.getAttribLocation(carProg, 'aNormal'), uVP: gl.getUniformLocation(carProg, 'uVP'), uCam: gl.getUniformLocation(carProg, 'uCam'), uBase: gl.getUniformLocation(carProg, 'uBase'), uEmissive: gl.getUniformLocation(carProg, 'uEmissive'), uLime: gl.getUniformLocation(carProg, 'uLime'), uMetal: gl.getUniformLocation(carProg, 'uMetal'), uRough: gl.getUniformLocation(carProg, 'uRough'), uClear: gl.getUniformLocation(carProg, 'uClear'), uEnvScale: gl.getUniformLocation(carProg, 'uEnvScale') };
    const groundLoc = { aPos: gl.getAttribLocation(groundProg, 'aPos'), uVP: gl.getUniformLocation(groundProg, 'uVP'), uTime: gl.getUniformLocation(groundProg, 'uTime'), uLime: gl.getUniformLocation(groundProg, 'uLime'), uCarL: gl.getUniformLocation(groundProg, 'uCarL'), uCarW: gl.getUniformLocation(groundProg, 'uCarW') };
    const streamLoc = { aPos: gl.getAttribLocation(streamProg, 'aPos'), aDist: gl.getAttribLocation(streamProg, 'aDist'), aEdge: gl.getAttribLocation(streamProg, 'aEdge'), aPhase: gl.getAttribLocation(streamProg, 'aPhase'), aLime: gl.getAttribLocation(streamProg, 'aLime'), uVP: gl.getUniformLocation(streamProg, 'uVP'), uTime: gl.getUniformLocation(streamProg, 'uTime'), uFlow: gl.getUniformLocation(streamProg, 'uFlow') };
    const mkB = () => ({ buf: gl.createBuffer(), count: 0 });
    const carBatches = { paint: mkB(), glass: mkB(), gloss: mkB(), trim: mkB(), lightF: mkB(), lightR: mkB(), tire: mkB(), rim: mkB(), rimDark: mkB() }, groundBatch = mkB(), streamBatch = mkB();
    (function () { const y = -0.004, e = 12, data = Float32Array.from([-e, y, -e, e, y, -e, e, y, e, -e, y, -e, e, y, e, -e, y, e]); groundBatch.count = data.length / 3; gl.bindBuffer(gl.ARRAY_BUFFER, groundBatch.buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); })();
    function uploadCarBatch(batch, data) { batch.count = data && data.length ? data.length / 6 : 0; if (!batch.count) return; gl.bindBuffer(gl.ARRAY_BUFFER, batch.buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); }
    function uploadStreamBatch(data) { streamBatch.count = data.length / 7; gl.bindBuffer(gl.ARRAY_BUFFER, streamBatch.buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); }
    const paintMat = { base: [0.5, 0.5, 0.5], metal: 0.7, rough: 0.3, clear: 1.0, env: 1.0, emissive: [0, 0, 0] };
    const matDefs = {
      glass: { base: [0.006, 0.010, 0.014], metal: 0.22, rough: 0.06, clear: 1.0, env: 1.55, emissive: [0, 0, 0] }, gloss: { base: [0.005, 0.007, 0.006], metal: 0.12, rough: 0.13, clear: 0.9, env: 1.05, emissive: [0, 0, 0] },
      trim: { base: [0.009, 0.011, 0.010], metal: 0.0, rough: 0.72, clear: 0.10, env: 0.28, emissive: [0, 0, 0] }, lightF: { base: [0.20, 0.24, 0.20], metal: 0.0, rough: 0.2, clear: 0.5, env: 0.5, emissive: [1.10, 1.28, 1.06] },
      lightR: { base: [0.22, 0.02, 0.01], metal: 0.0, rough: 0.25, clear: 0.6, env: 0.5, emissive: [1.65, 0.14, 0.045] }, tire: { base: [0.012, 0.013, 0.013], metal: 0.0, rough: 0.88, clear: 0.05, env: 0.32, emissive: [0, 0, 0] },
      rim: { base: VL.hexToLinear('#b6bbb4'), metal: 0.86, rough: 0.30, clear: 0.7, env: 1.08, emissive: [0, 0, 0] }, rimDark: { base: [0.016, 0.018, 0.017], metal: 0.35, rough: 0.48, clear: 0.3, env: 0.5, emissive: [0, 0, 0] }
    };
    function applyPaint(id) { const p = VL.PAINT_MAP[id] || VL.PAINTS[0]; paintMat.base = VL.hexToLinear(p.hex); paintMat.metal = p.metal; paintMat.rough = p.rough; paintMat.clear = p.clear; paintMat.env = p.env; }
    applyPaint(opts.getPaint ? opts.getPaint() : 'bayblue');

    let stageW = 1, stageH = 1, dpr = 1, cur = null, modelKey = '', spin = 0, lastSpin = -1, time = 0, lastSpeed = 0, drag = null;
    const cam = { yaw: HOME.yaw, pitch: HOME.pitch, zoom: HOME.zoom, tYaw: HOME.yaw, tPitch: HOME.pitch, tZoom: HOME.zoom, dist: 12, target: [0, 0.7, 0], eye: [6, 2, 6], vp: null };
    function resize() {
      const w = stageEl.clientWidth, h = stageEl.clientHeight; if (!w || !h) return; dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (w === stageW && h === stageH && glCanvas.width === Math.round(w * dpr)) return;
      stageW = w; stageH = h; glCanvas.width = Math.round(w * dpr); glCanvas.height = Math.round(h * dpr); overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr); octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize(); if (window.ResizeObserver) new ResizeObserver(resize).observe(stageEl); window.addEventListener('resize', resize);
    function project(p) { const m = cam.vp, x = p[0], y = p[1], z = p[2], cw = m[3] * x + m[7] * y + m[11] * z + m[15], cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13], iw = cw > 1e-4 ? 1 / cw : 1e4; return { x: (cx * iw * 0.5 + 0.5) * stageW, y: (1 - (cy * iw * 0.5 + 0.5)) * stageH, w: cw }; }
    function fitDist(yaw, pitch, aspect) {
      const { L, W, H } = cur.dims, tanV = Math.tan(FOV / 2), mx = aspect < 1 ? 0.46 : 0.56;
      const extW = 0.5 * (L * Math.abs(Math.cos(yaw)) + W * Math.abs(Math.sin(yaw))) + mx;
      const extH = 0.5 * ((L * Math.abs(Math.sin(yaw)) + W * Math.abs(Math.cos(yaw))) * Math.sin(pitch) + H * Math.cos(pitch)) + 0.52;
      return Math.max(extW / (tanV * aspect), extH / tanV) * 1.03;
    }
    function updateCamera(dt) {
      const k = 1 - Math.exp(-Math.min(dt, 0.05) * 16); cam.yaw += (cam.tYaw - cam.yaw) * k; cam.pitch += (cam.tPitch - cam.pitch) * k; cam.zoom += (cam.tZoom - cam.zoom) * k;
      const aspect = stageW / Math.max(stageH, 1), fit = fitDist(cam.yaw, cam.pitch, aspect); cam.dist = fit * cam.zoom; cam.target = [0, 0.43 * cur.dims.H + 0.05, 0];
      const cp = Math.cos(cam.pitch); cam.eye = [cam.target[0] + cam.dist * cp * Math.cos(cam.yaw), cam.target[1] + cam.dist * Math.sin(cam.pitch), cam.target[2] + cam.dist * cp * Math.sin(cam.yaw)];
      cam.vp = mat4Mul(mat4Perspective(FOV, aspect, 0.1, 100), mat4LookAt(cam.eye, cam.target, [0, 1, 0]));
    }
    function getSide() { return cam.eye[2] >= 0 ? 1 : -1; }
    function getGeometry(axis, side) {
      const { L, W, H } = cur.dims, profile = cur.specs.profile, clearance = cur.specs.clearance, dims = cur.dims;
      if (axis === 'L') return { anchor: [L / 2, 0.52, 0], knob: [L / 2 + 0.46, 0.46, 0], vec: [1, 0, 0] };
      if (axis === 'W') { const t = 0.44, x = -L / 2 + t * L, y = yBottomAt(t, H, profile, clearance) + 0.63 * (yTopAt(t, H, profile) - yBottomAt(t, H, profile, clearance)) + 0.05, hw = bodyHalfWidthAt(t, y, dims, profile, clearance) || 0.45 * W; return { anchor: [x, y, side * hw], knob: [x, y, side * (hw + 0.56)], vec: [0, 0, side] }; }
      const t = profile.peakT, x = -L / 2 + t * L; return { anchor: [x, H, 0], knob: [x, H + 0.36, 0], vec: [0, 1, 0] };
    }
    function setModel(model) {
      cur = { dims: { L: model.dims.L, W: model.dims.W, H: model.dims.H }, specs: model.specs, extras: Object.assign({}, model.extras) };
      const g = cur.specs.geom, k = [cur.dims.L, cur.dims.W, cur.dims.H, g.wb, g.R, g.halfTrack, g.tireWidth, cur.specs.clearance, cur.specs.profile.key, cur.extras.roofRails ? 1 : 0, cur.extras.rearBox ? 1 : 0, cur.extras.rugged ? 1 : 0].map(v => typeof v === 'number' ? v.toFixed(4) : v).join('|');
      if (k !== modelKey) { modelKey = k; const mats = buildCarStatic(cur); for (const key of Object.keys(carBatches)) uploadCarBatch(carBatches[key], mats[key] || new Float32Array(0)); uploadStreamBatch(buildStreamlines(cur)); lastSpin = -1; }
      for (const axis of ['L', 'W', 'H']) { const el = handleEls[axis]; if (!el) continue; const mm = Math.round(cur.dims[axis] * 1000), valEl = el.querySelector('.h-val'); if (valEl) valEl.textContent = VL.fmtInt(mm); el.setAttribute('aria-valuenow', mm); }
    }
    function setPaint(id) { applyPaint(id); }
    function resetView() { cam.tYaw = HOME.yaw; cam.tPitch = HOME.pitch; cam.tZoom = HOME.zoom; }
    function drawLine(a, b, color, width) { const pa = project(a), pb = project(b); if (pa.w <= 0.1 || pb.w <= 0.1) return; octx.beginPath(); octx.moveTo(pa.x, pa.y); octx.lineTo(pb.x, pb.y); octx.strokeStyle = color; octx.lineWidth = width; octx.stroke(); }
    function drawDot(p, r, fill, stroke) { const pp = project(p); if (pp.w <= 0.1) return; octx.beginPath(); octx.arc(pp.x, pp.y, r, 0, Math.PI * 2); octx.fillStyle = fill; octx.fill(); if (stroke) { octx.strokeStyle = stroke; octx.lineWidth = 1; octx.stroke(); } }
    function drawOverlay(side) {
      octx.clearRect(0, 0, stageW, stageH); if (!cur) return;
      const { L, W, H } = cur.dims, wb = cur.specs.wb, active = drag ? drag.axis : null, baseCol = 'rgba(214,255,79,0.34)', dimCol = a => active === a ? 'rgba(214,255,79,0.92)' : baseCol, dimW = a => active === a ? 1.6 : 1, yG = 0.012;
      const zL = side * (W / 2 + 0.22);
      drawLine([-L / 2, yG, zL], [L / 2, yG, zL], dimCol('L'), dimW('L')); drawLine([-L / 2, yG, zL - 0.07], [-L / 2, yG, zL + 0.07], dimCol('L'), dimW('L')); drawLine([L / 2, yG, zL - 0.07], [L / 2, yG, zL + 0.07], dimCol('L'), dimW('L'));
      const xW = L / 2 + 0.22;
      drawLine([xW, yG, -W / 2], [xW, yG, W / 2], dimCol('W'), dimW('W')); drawLine([xW - 0.07, yG, -W / 2], [xW + 0.07, yG, -W / 2], dimCol('W'), dimW('W')); drawLine([xW - 0.07, yG, W / 2], [xW + 0.07, yG, W / 2], dimCol('W'), dimW('W'));
      const xH = -L / 2 - 0.20, zH = side * W / 2 * 0.52;
      drawLine([xH, 0, zH], [xH, H, zH], dimCol('H'), dimW('H')); drawLine([xH - 0.07, 0, zH], [xH + 0.07, 0, zH], dimCol('H'), dimW('H')); drawLine([xH - 0.07, H, zH], [xH + 0.07, H, zH], dimCol('H'), dimW('H'));
      const zWB = side * (W / 2 + 0.40);
      drawLine([-wb / 2, yG, zWB], [wb / 2, yG, zWB], 'rgba(214,255,79,0.28)', 1); drawLine([-wb / 2, yG, zWB - 0.065], [-wb / 2, yG, zWB + 0.065], 'rgba(214,255,79,0.34)', 1); drawLine([wb / 2, yG, zWB - 0.065], [wb / 2, yG, zWB + 0.065], 'rgba(214,255,79,0.34)', 1);
      const pm = project([0, yG, zWB]); if (pm.w > 0.1) { octx.font = '600 11px "Barlow Condensed","Noto Sans SC",sans-serif'; octx.textAlign = 'center'; octx.fillStyle = 'rgba(214,255,79,0.72)'; octx.fillText('轴距 ' + VL.fmtInt(wb * 1000) + ' mm', pm.x, pm.y + 15); }
      for (const axis of ['L', 'W', 'H']) { const geo = getGeometry(axis, side), isAct = active === axis; drawLine(geo.anchor, geo.knob, isAct ? 'rgba(214,255,79,0.95)' : 'rgba(214,255,79,0.5)', isAct ? 1.6 : 1); drawDot(geo.anchor, 2.4, isAct ? '#d6ff4f' : 'rgba(214,255,79,0.65)'); drawDot(geo.knob, 2.6, '#0b0e0d', isAct ? '#d6ff4f' : 'rgba(214,255,79,0.7)'); }
    }
    function positionHandles(side) {
      if (!cur) return;
      for (const axis of ['L', 'W', 'H']) {
        const el = handleEls[axis]; if (!el) continue; const geo = getGeometry(axis, side), pp = project(geo.knob), w = el.offsetWidth || 100, h = el.offsetHeight || 34, mx = 6, my = 6;
        let x = pp.x - w / 2, y = pp.y - h / 2; x = clamp(x, mx, Math.max(mx, stageW - w - mx)); y = clamp(y, 46, Math.max(46, stageH - h - my));
        el.style.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0)';
      }
    }
    function disableAttribs() { for (let i = 0; i < 6; i++) gl.disableVertexAttribArray(i); }
    function drawCarBatch(batch, mat) {
      if (!batch.count) return;
      gl.uniform3fv(carLoc.uBase, mat.base); gl.uniform3fv(carLoc.uEmissive, mat.emissive); gl.uniform1f(carLoc.uMetal, mat.metal); gl.uniform1f(carLoc.uRough, mat.rough); gl.uniform1f(carLoc.uClear, mat.clear); gl.uniform1f(carLoc.uEnvScale, mat.env);
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.buf); gl.enableVertexAttribArray(carLoc.aPos); gl.vertexAttribPointer(carLoc.aPos, 3, gl.FLOAT, false, 24, 0); gl.enableVertexAttribArray(carLoc.aNormal); gl.vertexAttribPointer(carLoc.aNormal, 3, gl.FLOAT, false, 24, 12); gl.drawArrays(gl.TRIANGLES, 0, batch.count);
    }
    function render() {
      if (!cam.vp || !cur) return; gl.viewport(0, 0, glCanvas.width, glCanvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.useProgram(carProg); disableAttribs(); gl.uniformMatrix4fv(carLoc.uVP, false, cam.vp); gl.uniform3fv(carLoc.uCam, cam.eye); gl.uniform3fv(carLoc.uLime, LIME_LIN);
      drawCarBatch(carBatches.paint, paintMat); drawCarBatch(carBatches.glass, matDefs.glass); drawCarBatch(carBatches.gloss, matDefs.gloss); drawCarBatch(carBatches.trim, matDefs.trim); drawCarBatch(carBatches.lightF, matDefs.lightF); drawCarBatch(carBatches.lightR, matDefs.lightR); drawCarBatch(carBatches.tire, matDefs.tire); drawCarBatch(carBatches.rim, matDefs.rim); drawCarBatch(carBatches.rimDark, matDefs.rimDark);
      gl.useProgram(groundProg); disableAttribs(); gl.uniformMatrix4fv(groundLoc.uVP, false, cam.vp); gl.uniform1f(groundLoc.uTime, time); gl.uniform3fv(groundLoc.uLime, LIME_DISPLAY); gl.uniform1f(groundLoc.uCarL, cur.dims.L); gl.uniform1f(groundLoc.uCarW, cur.dims.W);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.bindBuffer(gl.ARRAY_BUFFER, groundBatch.buf); gl.enableVertexAttribArray(groundLoc.aPos); gl.vertexAttribPointer(groundLoc.aPos, 3, gl.FLOAT, false, 12, 0); gl.drawArrays(gl.TRIANGLES, 0, groundBatch.count);
      gl.useProgram(streamProg); disableAttribs(); gl.uniformMatrix4fv(streamLoc.uVP, false, cam.vp); gl.uniform1f(streamLoc.uTime, time); gl.uniform1f(streamLoc.uFlow, 0.50 + clamp(lastSpeed / 110, 0, 1.3) * 1.25);
      gl.bindBuffer(gl.ARRAY_BUFFER, streamBatch.buf); const stride = 28;
      gl.enableVertexAttribArray(streamLoc.aPos); gl.vertexAttribPointer(streamLoc.aPos, 3, gl.FLOAT, false, stride, 0); gl.enableVertexAttribArray(streamLoc.aDist); gl.vertexAttribPointer(streamLoc.aDist, 1, gl.FLOAT, false, stride, 12); gl.enableVertexAttribArray(streamLoc.aEdge); gl.vertexAttribPointer(streamLoc.aEdge, 1, gl.FLOAT, false, stride, 16); gl.enableVertexAttribArray(streamLoc.aPhase); gl.vertexAttribPointer(streamLoc.aPhase, 1, gl.FLOAT, false, stride, 20); gl.enableVertexAttribArray(streamLoc.aLime); gl.vertexAttribPointer(streamLoc.aLime, 1, gl.FLOAT, false, stride, 24);
      gl.drawArrays(gl.LINES, 0, streamBatch.count); gl.depthMask(true); gl.disable(gl.BLEND);
    }
    function frame(dt, speedKmh) {
      if (!cur) return; if (!stageW || stageW <= 1) resize(); const d = clamp(dt, 0, 0.05); time += d; lastSpeed = speedKmh || 0; updateCamera(d);
      const R = cur.specs.wheelR || 0.36, omega = clamp((lastSpeed / 3.6) / R * 0.12, 0, 19); spin += omega * d;
      if (lastSpin < 0 || Math.abs(spin - lastSpin) > 0.003) { const wheels = buildWheels(cur, spin); uploadCarBatch(carBatches.tire, wheels.tire); uploadCarBatch(carBatches.rim, wheels.rim); uploadCarBatch(carBatches.rimDark, wheels.rimDark); lastSpin = spin; }
      render(); const side = getSide(); positionHandles(side); drawOverlay(side);
    }
    const pointers = new Map(); let orbitStart = null, pinchStart = null;
    function hideHint() { if (opts.onInteract) opts.onInteract(); }
    glCanvas.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault(); hideHint(); try { glCanvas.setPointerCapture(e.pointerId); } catch (err) { }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); glCanvas.classList.add('grabbing');
      if (pointers.size === 1) { orbitStart = { x: e.clientX, y: e.clientY, yaw: cam.tYaw, pitch: cam.tPitch }; pinchStart = null; }
      else if (pointers.size === 2) { const pts = Array.from(pointers.values()); pinchStart = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, zoom: cam.tZoom }; orbitStart = null; }
    });
    glCanvas.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) return; pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1 && orbitStart) {
        // v3: orbit direction reversed (drag follows hand like grabbing the car)
        cam.tYaw = orbitStart.yaw + (e.clientX - orbitStart.x) * 0.0075;
        cam.tPitch = clamp(orbitStart.pitch - (e.clientY - orbitStart.y) * 0.0048, 0.07, 0.82);
      } else if (pointers.size === 2 && pinchStart) { const pts = Array.from(pointers.values()), dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1; cam.tZoom = clamp(pinchStart.zoom * pinchStart.dist / dist, 0.70, 1.25); }
    });
    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pointers.size === 0) { orbitStart = null; pinchStart = null; glCanvas.classList.remove('grabbing'); }
      else if (pointers.size === 1) { const p = Array.from(pointers.values())[0]; orbitStart = { x: p.x, y: p.y, yaw: cam.tYaw, pitch: cam.tPitch }; pinchStart = null; }
    }
    glCanvas.addEventListener('pointerup', endPointer); glCanvas.addEventListener('pointercancel', endPointer);
    glCanvas.addEventListener('wheel', e => { e.preventDefault(); cam.tZoom = clamp(cam.tZoom * Math.exp(e.deltaY * 0.0009), 0.70, 1.25); }, { passive: false });

    const axisLimits = { L: [3.00, 5.80], W: [1.45, 2.30], H: [1.15, 2.10] };
    const snap = v => Math.round(v / 0.005) * 0.005;
    function applyHandleValue(axis, val, phase) {
      val = clamp(snap(val), axisLimits[axis][0], axisLimits[axis][1]); const el = handleEls[axis], mm = Math.round(val * 1000), valEl = el && el.querySelector('.h-val'); if (valEl) valEl.textContent = VL.fmtInt(mm); if (el) el.setAttribute('aria-valuenow', mm);
      if (opts.onDimInput) opts.onDimInput(axis, val, phase);
    }
    for (const axis of ['L', 'W', 'H']) {
      const el = handleEls[axis]; if (!el) continue;
      el.addEventListener('pointerdown', e => {
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault(); e.stopPropagation(); hideHint(); try { el.setPointerCapture(e.pointerId); } catch (err) { }
        const side = getSide(), geo = getGeometry(axis, side), p0 = project(geo.knob), p1 = project([geo.knob[0] + geo.vec[0], geo.knob[1] + geo.vec[1], geo.knob[2] + geo.vec[2]]);
        drag = { axis, el, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, startVal: cur.dims[axis], vx: p1.x - p0.x, vy: p1.y - p0.y };
        el.classList.add('active'); document.body.classList.add('is-dragging'); if (opts.onDimInput) opts.onDimInput(axis, cur.dims[axis], 'start');
      });
      el.addEventListener('keydown', e => {
        const k = e.key; let dir = 0, step = 0.02;
        if (k === 'ArrowRight' || k === 'ArrowUp') dir = 1; else if (k === 'ArrowLeft' || k === 'ArrowDown') dir = -1; else if (k === 'Home') { e.preventDefault(); applyHandleValue(axis, axisLimits[axis][0], 'end'); return; } else if (k === 'End') { e.preventDefault(); applyHandleValue(axis, axisLimits[axis][1], 'end'); return; }
        if (!dir) return; e.preventDefault(); if (e.shiftKey) step = 0.10; applyHandleValue(axis, cur.dims[axis] + dir * step, 'end');
      });
    }
    function onDragMove(e) { if (!drag || e.pointerId !== drag.pointerId) return; const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY, denom = Math.max(drag.vx * drag.vx + drag.vy * drag.vy, 400), delta = (dx * drag.vx + dy * drag.vy) / denom; applyHandleValue(drag.axis, clamp(drag.startVal + delta, axisLimits[drag.axis][0], axisLimits[drag.axis][1]), 'move'); }
    function onDragEnd(e) { if (!drag || e.pointerId !== drag.pointerId) return; const d = drag; drag = null; d.el.classList.remove('active'); document.body.classList.remove('is-dragging'); try { d.el.releasePointerCapture(e.pointerId); } catch (err) { } if (opts.onDimInput) opts.onDimInput(d.axis, cur.dims[d.axis], 'end'); }
    window.addEventListener('pointermove', onDragMove, { passive: true }); window.addEventListener('pointerup', onDragEnd); window.addEventListener('pointercancel', onDragEnd);
    return { setModel, setPaint, resetView, frame, resize, get camera() { return cam; }, get model() { return cur; } };
  }
  VL.initCarStage = initCarStage;
})();


/* ---- v4.4 wrapper: expose current UI API on top of the V3 renderer ---- */
(function () {
  'use strict';
  const VL = window.VL;
  let stage = null, speed = 0, lastTs = 0, curPaint = 'bayblue';
  let wrapEl = null, viewer = null, viewerActive = false, viewerSeq = 0, lastModel = null;
  function loop(ts) {
    requestAnimationFrame(loop);
    if (!stage) return;
    const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0.016); lastTs = ts;
    if (viewerActive && viewer) viewer.frame(dt); else stage.frame(dt, speed);
  }
  function fallbackStage() {
    viewerActive = false;
    if (wrapEl) wrapEl.classList.remove('su7-on');
    if (!stage || !lastModel) return;
    stage.setPaint(curPaint);
    stage.setModel({ dims: { L: lastModel.specs.L, W: lastModel.specs.W, H: lastModel.specs.H }, specs: lastModel.specs, extras: lastModel.extras || {} });
  }
  VL.Car3D = {
    init(canvas, opts) {
      if (stage) return true;
      const wrap = canvas && canvas.parentElement; if (!wrap) return false;
      wrapEl = wrap;
      const overlay = document.getElementById('stageOverlay');
      const handles = { L: document.getElementById('handleL'), W: document.getElementById('handleW'), H: document.getElementById('handleH') };
      if (!overlay || !handles.L) return false;
      stage = VL.initCarStage({
        stage: wrap, glCanvas: canvas, overlay: overlay, handles: handles,
        getPaint: () => curPaint,
        onInteract: () => { },
        onDimInput: (axis, val, phase) => {
          if (phase === 'start') return;
          const st = VL.getState && VL.getState(); if (!st) return;
          st.vehicle[axis] = val;
          if (VL.recompute) VL.recompute();
        }
      });
      if (!stage) return false;
      lastTs = performance.now();
      requestAnimationFrame(loop);
      return true;
    },
    setModel(m) {
      if (!stage || !m) return;
      curPaint = m.paint || curPaint;
      lastModel = m;
      const key = VL.resolveCarModel ? VL.resolveCarModel(m.name, m.cat, m.segment, m.shape && m.shape.style) : null;
      if (key && VL.createCarViewer && wrapEl && VL.CAR_MODELS && VL.CAR_MODELS[key]) {
        const seq = ++viewerSeq;
        if (!viewer) viewer = VL.createCarViewer({ wrap: wrapEl, onFail: fallbackStage });
        viewer.setPaint(curPaint);
        viewer.show(key, m.specs).then(function () {
          if (seq !== viewerSeq) return;
          viewerActive = true;
          viewer.activate();
        }).catch(function () {
          if (seq !== viewerSeq) return;
          fallbackStage();
        });
      } else {
        viewerSeq++;
        viewerActive = false;
        if (viewer) viewer.deactivate();
        stage.setPaint(curPaint);
        stage.setModel({ dims: { L: m.specs.L, W: m.specs.W, H: m.specs.H }, specs: m.specs, extras: m.extras || {} });
      }
    },
    setSpeed(v) { speed = v || 0; },
    setPaint(id) { curPaint = id || curPaint; if (viewer) viewer.setPaint(curPaint); if (stage) stage.setPaint(curPaint); },
    setView() { if (viewerActive && viewer) viewer.resetView(); else if (stage) stage.resetView(); }
  };
})();





