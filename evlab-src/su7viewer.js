/* ============================================================
   VOLTLAB · su7viewer.js (v5.20 热门车型专属高精模型查看器)
   Three.js + GLTFLoader + MeshoptDecoder
   车型模型映射：SU7 / YU7 / Model 3 / Model Y / 理想MEGA / 小鹏MONA
                / 元PLUS / 元UP / 宋Ultra / 海狮06 / 唐L EV
   其余车型回退参数化 3D；模型来源与许可见 VL.CAR_MODELS 及页面署名
   ============================================================ */
(function () {
  'use strict';
  const VL = window.VL;

  // 热门车型 → 对应高精模型映射（paint 为车漆材质名列表；flip 用于统一车头朝 +X 方向）
  VL.CAR_MODELS = {
    su7: {
      label: '高精 SU7', url: '/assets/su7.glb', paint: ['Car_body'], flip: false,
      credit: 'SU7 3D 模型：s1657270997 · CC BY 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/su7-7296a91633d74c6eb113010e2ed75eda'
    },
    yu7: {
      label: '高精 YU7', url: '/assets/yu7.glb', paint: ['CarPaint'], flip: true,
      credit: '2025 Xiaomi YU7：Ddiaz Design · CC BY-NC-SA 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/2025-xiaomi-yu7-3b8daf98bbe54e1389e6bb107575105f'
    },
    model3: {
      label: '高精 Model 3', url: '/assets/model3.glb', paint: ['PaletteMaterial002', 'primary.001', 'primary.002'], flip: false,
      credit: 'Tesla 2018 Model 3：Ameer Studio · CC BY 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/tesla-2018-model-3-5ef9b845aaf44203b6d04e2c677e444f'
    },
    modely: {
      label: '高精 Model Y', url: '/assets/model_y.glb', paint: ['PaintSkybox'], flip: false,
      hide: ['Parking_Light_Projection', 'BrakeLightProjection', 'GroundPlane', 'HeadLightProjection', 'Defrost_Front', 'Defrost_Rear', 'Headlights_Beam', 'FaceOnGlow', 'DRL', 'Fog_Light_On'],
      credit: 'Tesla Model Y：tonielpro520 / TMC · CC BY 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/2021-tesla-model-y-59e2ead369984b1a85c800ff6cf6789d'
    },
    mega: {
      label: '高精 理想MEGA', url: '/assets/mega.glb', paint: ['Paint • Silver', 'Paint inset • Silver'], flip: true,
      credit: '理想 MEGA Home 非官方 3D 模型：songyancui · 仅供演示',
      creditUrl: 'https://github.com/songyancui/mega-home-3d'
    },
    mona: {
      label: '高精 小鹏MONA', url: '/assets/mona.glb',
      paint: ['[@vAttrib=mixIdx][@switch=out]outside_paint_L0', '[@vAttrib=mixIdx][@switch=out]outside_paint_L0.001'], flip: true,
      wheels: {
        url: '/assets/mona_wheels.glb', node: 'wheel_18',
        corners: [
          { x: 1.469, y: 0.345, z: -0.814, side: -1 }, { x: 1.469, y: 0.345, z: 0.814, side: 1 },
          { x: -1.329, y: 0.349, z: -0.814, side: -1 }, { x: -1.329, y: 0.349, z: 0.814, side: 1 }
        ]
      },
      credit: '小鹏 MONA M03 3D 素材：小鹏官网配置器（版权归小鹏汽车，仅演示）',
      creditUrl: 'https://github.com/cjyhhstudio-glithh/xpeng-p7-assets'
    },
    yuanplus: {
      label: '高精 元PLUS', url: '/assets/yuanplus.glb', paint: ['CarPaint'], flip: true,
      credit: '2024 BYD Atto 3（元PLUS）：Ddiaz Design · CC BY-NC-SA 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/2024-byd-atto-3-f7ef899186d445d48e4781ddfc84fddc'
    },
    yuanup: {
      label: '高精 元UP', url: '/assets/yuanup.glb', paint: ['Atto2phong1SG1'], flip: true,
      credit: '2024 BYD Atto 2（元UP）：Ddiaz Design · CC BY-NC-SA 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/2024-byd-atto-2-2e04b67017ed49e982a1f0737eb7f0ae'
    },
    songultra: {
      label: '高精 宋Ultra', url: '/assets/songultra.glb', paint: ['CarPaint'], flip: true,
      credit: '2024 BYD Seal U（宋Ultra / 宋PLUS 同系列）：Ddiaz Design · CC BY-NC-SA 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/2024-byd-seal-u-dda5d96fa79e42c290a279168126f247'
    },
    sealion06: {
      label: '高精 海狮06', url: '/assets/sealion06.glb', paint: ['carpaint'], flip: true,
      credit: '2024 BYD Sealion 7（海狮07，海狮06 同系列）：Ddiaz Design · CC BY-NC-SA 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/2024-byd-sealion-7-4eb4a93ae47b47f4b213dd89a0ad89f0'
    },
    tangl: {
      label: '高精 唐L EV', url: '/assets/tangl.glb', paint: ['CarPaint'], flip: true,
      credit: '2024 BYD Tang EV（唐 EV，唐L EV 同系列）：Ddiaz Design · CC BY-NC-SA 4.0',
      creditUrl: 'https://sketchfab.com/3d-models/2024-byd-tang-0af7ffe7b3b64d7fb9e31d4f1bac10c1'
    }
  };

  // 热门车型名 → 模型 key；非热门车型返回 null（使用参数化 3D）
  VL.resolveCarModel = function (name) {
    const n = String(name || '').replace(/\s+/g, '');
    if (/SU7/i.test(n) && !/Ultra/i.test(n)) return 'su7';
    if (/YU7/i.test(n)) return 'yu7';
    if (/Model3/i.test(n)) return 'model3';
    if (/ModelY/i.test(n)) return 'modely';
    if (/理想MEGA|MEGA/i.test(n)) return 'mega';
    if (/小鹏?MONA|MONAL03/i.test(n)) return 'mona';
    if (/元PLUS/i.test(n)) return 'yuanplus';
    if (/元UP/i.test(n)) return 'yuanup';
    if (/宋Ultra/i.test(n)) return 'songultra';
    if (/海狮06/i.test(n)) return 'sealion06';
    if (/唐L/i.test(n)) return 'tangl';
    return null;
  };

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector('script[data-src="' + src + '"]')) return resolve();
      const s = document.createElement('script');
      s.src = src; s.async = false; s.dataset.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('load failed: ' + src));
      document.head.appendChild(s);
    });
  }

  VL.createCarViewer = function (opts) {
    const wrap = opts.wrap;
    const canvas = document.createElement('canvas');
    canvas.id = 'su7Stage'; canvas.setAttribute('aria-hidden', 'true');
    wrap.appendChild(canvas);
    const loadEl = document.createElement('div');
    loadEl.className = 'su7-loading'; loadEl.textContent = '正在加载高精模型…';
    wrap.appendChild(loadEl);
    const credit = document.createElement('a');
    credit.className = 'su7-credit'; credit.target = '_blank'; credit.rel = 'noopener';
    credit.href = VL.CAR_MODELS.su7.creditUrl;
    credit.textContent = VL.CAR_MODELS.su7.credit;
    wrap.appendChild(credit);

    let ready = false, loading = null, failed = false, needsRender = true;
    let renderer, scene, camera, root, currentKey = null, currentCfg = null, paintMats = [], paintId = 'bayblue';
    let yaw = 0.72, pitch = 0.22, dist = 7.9, tYaw = 0.72, tPitch = 0.22, tDist = 7.9;
    const target = { x: 0, y: 0.55, z: 0 };
    let baseDist = 7.9, width = 0, height = 0, currentSpecs = null;
    const cache = new Map(); // key -> { root, paintMats, base }
    let loadSeq = 0, showSeq = 0, pendingShow = null;

    function calcBaseDist() {
      const L = (currentSpecs && currentSpecs.L) ? currentSpecs.L : 4.997;
      return 8.1 * (L / 4.997) + Math.max(0, 1.35 - width / height) * 2.2;
    }
    function resize() {
      width = Math.max(10, wrap.clientWidth); height = Math.max(10, wrap.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      }
      if (!renderer) return;
      renderer.setSize(width, height, false);
      if (camera) { camera.aspect = width / height; camera.updateProjectionMatrix(); }
      baseDist = calcBaseDist();
      if (Math.abs(tDist - baseDist) < 0.01) tDist = baseDist;
      needsRender = true;
    }

    function applyPaint() {
      if (!paintMats.length) return;
      const p = (VL.PAINT_MAP && VL.PAINT_MAP[paintId]) || (VL.PAINTS && VL.PAINTS[0]) || { hex: '#2e6f9e', metal: 0.6, rough: 0.3 };
      const col = new THREE.Color(p.hex);
      if (col.convertSRGBToLinear) col.convertSRGBToLinear();
      const metal = Math.min(0.88, Math.max(0.25, 0.28 + (p.metal != null ? p.metal : 0.6) * 0.55));
      const rough = Math.min(0.55, Math.max(0.12, 0.12 + (p.rough != null ? p.rough : 0.3) * 0.55));
      const clear = p.clear != null ? Math.min(1, p.clear) : 1;
      paintMats.forEach(function (mat) {
        if (mat.userData && mat.userData.tintOnly) {
          mat.color.copy(col);
          mat.needsUpdate = true;
          return;
        }
        mat.color.copy(col);
        mat.metalness = metal;
        mat.roughness = rough;
        mat.clearcoat = clear;
        mat.clearcoatRoughness = 0.06;
        mat.envMapIntensity = 1.25;
        mat.needsUpdate = true;
      });
      needsRender = true;
    }

    function buildScene() {
      const T = window.THREE;
      renderer = new T.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputEncoding = T.sRGBEncoding;
      renderer.toneMapping = T.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = T.PCFSoftShadowMap;
      scene = new T.Scene();
      camera = new T.PerspectiveCamera(31, 1, 0.1, 80);
      resize();

      const pmrem = new T.PMREMGenerator(renderer);
      const env = new T.Scene();
      const sky = new T.Mesh(new T.SphereGeometry(24, 32, 16), new T.MeshBasicMaterial({ color: 0xd7e2e8, side: T.BackSide }));
      env.add(sky);
      const ground = new T.Mesh(new T.CircleGeometry(24, 32), new T.MeshBasicMaterial({ color: 0x222825 }));
      ground.rotation.x = -Math.PI / 2; ground.position.y = -2.2; env.add(ground);
      const keyPanel = new T.Mesh(new T.PlaneGeometry(15, 7), new T.MeshBasicMaterial({ color: 0xffffff }));
      keyPanel.position.set(0, 9, 5); keyPanel.lookAt(0, 0, 0); env.add(keyPanel);
      const rimPanel = new T.Mesh(new T.PlaneGeometry(10, 4), new T.MeshBasicMaterial({ color: 0xbfd4ff }));
      rimPanel.position.set(-8, 4, -6); rimPanel.lookAt(0, 0, 0); env.add(rimPanel);
      scene.environment = pmrem.fromScene(env, 0.045).texture;

      scene.add(new T.HemisphereLight(0xffffff, 0x3b403c, 0.62));
      const key = new T.DirectionalLight(0xffffff, 2.3);
      key.position.set(5, 9, 6); key.castShadow = true;
      key.shadow.mapSize.set(2048, 2048);
      key.shadow.camera.left = -5; key.shadow.camera.right = 5; key.shadow.camera.top = 5; key.shadow.camera.bottom = -5;
      key.shadow.camera.near = 1; key.shadow.camera.far = 28; key.shadow.bias = -0.0008;
      scene.add(key);
      const rim = new T.DirectionalLight(0xc4d8ff, 1.15); rim.position.set(-7, 5, -6); scene.add(rim);
      const fill = new T.DirectionalLight(0xfff2df, 0.55); fill.position.set(3, 3, -7); scene.add(fill);

      const shadowPlane = new T.Mesh(new T.PlaneGeometry(16, 16), new T.ShadowMaterial({ opacity: 0.42 }));
      shadowPlane.rotation.x = -Math.PI / 2; shadowPlane.position.y = 0.004; shadowPlane.receiveShadow = true;
      scene.add(shadowPlane);
    }

    function normalizeModel(obj, specs, cfg) {
      const T = window.THREE;
      if (!cfg._base) {
        obj.rotation.set(0, 0, 0); obj.position.set(0, 0, 0); obj.scale.setScalar(1); obj.updateMatrixWorld(true);
        const b0 = new T.Box3().setFromObject(obj), s0 = b0.getSize(new T.Vector3());
        cfg._base = { size: s0, flipZ: s0.z > s0.x };
      }
      const base = cfg._base;
      const length = Math.max(base.size.x, base.size.z);
      const targetL = (specs && specs.L) ? specs.L : 4.997;
      obj.scale.setScalar(targetL / Math.max(0.001, length));
      obj.rotation.set(0, 0, 0);
      let rotY = base.flipZ ? -Math.PI / 2 : 0;
      if (cfg.flip) rotY += Math.PI;
      obj.rotation.y = rotY;
      obj.position.set(0, 0, 0);
      obj.updateMatrixWorld(true);
      const b = new T.Box3().setFromObject(obj);
      const c = b.getCenter(new T.Vector3());
      obj.position.x -= c.x; obj.position.z -= c.z; obj.position.y -= b.min.y;
      obj.updateMatrixWorld(true);
      target.y = ((specs && specs.H) ? specs.H : 1.45) * 0.38;
      baseDist = calcBaseDist();
    }

    function setupModel(rootObj, cfg) {
      const T = window.THREE;
      if (cfg.hide && cfg.hide.length) {
        const rm = [];
        rootObj.traverse(function (o) { if (o.name && cfg.hide.indexOf(o.name) >= 0) rm.push(o); });
        rm.forEach(function (o) { if (o.parent) o.parent.remove(o); });
      }
      const mats = [], paintMap = new Map();
      const paintNames = cfg.paint || [];
      rootObj.traverse(function (o) {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true;
        const m = o.material; if (!m) return;
        if (paintNames.indexOf(m.name) >= 0) {
          let phys = paintMap.get(m.name);
          if (!phys) {
            phys = new T.MeshPhysicalMaterial({ color: 0x2e6f9e, metalness: 0.6, roughness: 0.26, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.25 });
            if (m.map) phys.map = m.map;
            if (m.side != null) phys.side = m.side;
            paintMap.set(m.name, phys); mats.push(phys);
          }
          o.material = phys;
        } else {
          m.envMapIntensity = 0.9;
          if (m.name === 'Car_window' || m.name === 'Car_lightglass') { m.transparent = true; m.depthWrite = false; m.opacity = Math.min(m.opacity != null ? m.opacity : 0.3, 0.45); }
          if (m.name === 'Car_backlight') { m.emissive = new T.Color(0x7a0b0b); m.emissiveIntensity = 0.7; }
          if (m.name === 'Car_frontlight') { m.emissive = new T.Color(0xcfd8ff); m.emissiveIntensity = 0.35; }
          m.needsUpdate = true;
        }
      });
      return mats;
    }

    function disposeModel(entry) {
      if (!entry || !entry.root) return;
      entry.root.traverse(function (o) {
        if (!o.isMesh) return;
        if (o.geometry) o.geometry.dispose();
        const m = o.material;
        if (Array.isArray(m)) m.forEach(function (x) { if (x && x.dispose) x.dispose(); });
        else if (m && m.dispose) m.dispose();
      });
    }

    function ensureLibs() {
      return loadScript('/assets/three.min.js')
        .then(function () { return loadScript('/assets/GLTFLoader.js'); })
        .then(function () { return loadScript('/assets/draco/meshopt_decoder.js'); });
    }

    function loadModel(key) {
      const cfg = VL.CAR_MODELS[key];
      if (!cfg) return Promise.reject(new Error('unknown model: ' + key));
      if (cache.has(key)) return Promise.resolve(cache.get(key));
      if (loading && loading.key === key) return loading.promise;
      const promise = ensureLibs().then(function () {
        if (!renderer) buildScene();
        return new Promise(function (resolve, reject) {
          if (!window.THREE || !window.THREE.GLTFLoader) return reject(new Error('Three.js unavailable'));
          const loader = new window.THREE.GLTFLoader();
          if (window.MeshoptDecoder) loader.setMeshoptDecoder(window.MeshoptDecoder);
          loader.load(cfg.url, function (gltf) { resolve(gltf); }, undefined, function (err) { reject(err); });
        });
      }).then(function (gltf) {
        const rootObj = gltf.scene;
        if (!cfg.wheels) return rootObj;
        return new Promise(function (resolve, reject) {
          const loader = new window.THREE.GLTFLoader();
          if (window.MeshoptDecoder) loader.setMeshoptDecoder(window.MeshoptDecoder);
          loader.load(cfg.wheels.url, function (wg) {
            const T = window.THREE;
            const src = wg.scene.getObjectByName(cfg.wheels.node);
            if (!src) return resolve(rootObj);
            wg.scene.updateMatrixWorld(true);
            cfg.wheels.corners.forEach(function (corner) {
              const g = new T.Group();
              g.position.set(corner.x, corner.y, corner.z);
              const w = src.clone(true);
              w.rotation.y += corner.side > 0 ? 0 : Math.PI;
              w.updateMatrixWorld(true);
              const c = new T.Box3().setFromObject(w).getCenter(new T.Vector3());
              w.position.x -= c.x; w.position.y -= c.y; w.position.z -= c.z;
              g.add(w); rootObj.add(g);
            });
            resolve(rootObj);
          }, undefined, function () { resolve(rootObj); });
        });
      }).then(function (rootObj) {
        const mats = setupModel(rootObj, cfg);
        const entry = { root: rootObj, paintMats: mats, cfg: cfg };
        cache.set(key, entry);
        if (cache.size > 2) {
          let oldKey = null;
          for (const k of cache.keys()) { if (k !== key && k !== currentKey) { oldKey = k; break; } }
          if (oldKey) { const old = cache.get(oldKey); if (old.root.parent) old.root.parent.remove(old.root); disposeModel(old); cache.delete(oldKey); }
        }
        return entry;
      });
      loading = { key: key, promise: promise };
      promise.then(function () { if (loading && loading.key === key) loading = null; }, function () { if (loading && loading.key === key) loading = null; });
      return promise;
    }

    function show(key, specs, paint) {
      const cfg = VL.CAR_MODELS[key];
      if (!cfg) return Promise.reject(new Error('unknown model: ' + key));
      currentSpecs = specs || currentSpecs;
      if (paint) paintId = paint;
      if (key === currentKey && ready && root) {
        const oldBase = baseDist;
        normalizeModel(root, currentSpecs, currentCfg);
        if (Math.abs(baseDist - oldBase) > 0.01) tDist = Math.min(13, Math.max(3.2, tDist + (baseDist - oldBase)));
        applyPaint();
        wrap.classList.add('su7-on'); loadEl.style.display = 'none'; credit.style.display = 'block';
        needsRender = true;
        return Promise.resolve(true);
      }
      const seq = ++showSeq;
      wrap.classList.add('su7-on');
      loadEl.textContent = '正在加载' + cfg.label + '模型…';
      loadEl.style.display = 'block';
      credit.style.display = 'block';
      credit.textContent = cfg.credit; credit.href = cfg.creditUrl; credit.title = cfg.credit;
      resize();
      const p = loadModel(key).then(function (entry) {
        if (seq !== showSeq) return false;
        if (!renderer) buildScene();
        if (root && root !== entry.root && root.parent) root.parent.remove(root);
        root = entry.root; currentKey = key; currentCfg = cfg; paintMats = entry.paintMats;
        normalizeModel(root, currentSpecs, cfg);
        if (!root.parent) scene.add(root);
        target.y = ((currentSpecs && currentSpecs.H) ? currentSpecs.H : 1.45) * 0.38;
        baseDist = calcBaseDist(); tDist = baseDist; dist = baseDist; yaw = tYaw; pitch = tPitch;
        applyPaint();
        ready = true; failed = false;
        loadEl.style.display = 'none';
        needsRender = true;
        return true;
      }).catch(function (err) {
        if (seq === showSeq) { failed = true; loadEl.style.display = 'none'; wrap.classList.remove('su7-on'); credit.style.display = 'none'; }
        throw err;
      });
      return p;
    }

    // pointer orbit / zoom
    const ptrs = new Map();
    let pinch0 = 0, dist0 = 0;
    canvas.addEventListener('pointerdown', function (e) {
      if (!ready) return;
      e.preventDefault();
      if (canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.classList.add('grabbing');
      if (ptrs.size === 2) {
        const a = Array.from(ptrs.values()); pinch0 = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); dist0 = tDist;
      }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!ready || !ptrs.has(e.pointerId)) return;
      const prev = ptrs.get(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) {
        const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
        tYaw -= dx * 0.0062;
        tPitch = Math.min(1.05, Math.max(0.045, tPitch + dy * 0.0042));
      } else if (ptrs.size === 2 && pinch0 > 0) {
        const a = Array.from(ptrs.values()), d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
        tDist = Math.min(13, Math.max(3.2, dist0 * pinch0 / Math.max(1, d)));
      }
    });
    function endPtr(e) { ptrs.delete(e.pointerId); pinch0 = 0; if (!ptrs.size) canvas.classList.remove('grabbing'); }
    canvas.addEventListener('pointerup', endPtr);
    canvas.addEventListener('pointercancel', endPtr);
    canvas.addEventListener('pointerleave', function (e) { if (e.buttons === 0) endPtr(e); });
    canvas.addEventListener('wheel', function (e) {
      if (!ready) return; e.preventDefault();
      tDist = Math.min(13, Math.max(3.2, tDist * (1 + Math.sign(e.deltaY) * 0.09)));
    }, { passive: false });
    canvas.addEventListener('dblclick', function () { resetView(); });

    function resetView() { tYaw = 0.72; tPitch = 0.22; tDist = baseDist; needsRender = true; }
    function frame(dt) {
      if (!ready || !renderer) return;
      const k = Math.min(1, dt * 9);
      const dy = tYaw - yaw, dp = tPitch - pitch, dd = tDist - dist;
      if (Math.abs(dy) < 0.0006 && Math.abs(dp) < 0.0006 && Math.abs(dd) < 0.0006) {
        if (!needsRender) return;
        yaw = tYaw; pitch = tPitch; dist = tDist; needsRender = false;
      } else {
        yaw += dy * k; pitch += dp * k; dist += dd * k;
      }
      const cp = Math.cos(pitch);
      camera.position.set(target.x + Math.sin(yaw) * cp * dist, target.y + Math.sin(pitch) * dist, target.z + Math.cos(yaw) * cp * dist);
      camera.lookAt(target.x, target.y, target.z);
      renderer.render(scene, camera);
    }
    window.addEventListener('resize', resize);

    return {
      show: show,
      get ready() { return ready; },
      activate: function () { wrap.classList.add('su7-on'); loadEl.style.display = ready ? 'none' : 'block'; credit.style.display = 'block'; resize(); needsRender = true; },
      deactivate: function () { wrap.classList.remove('su7-on'); credit.style.display = 'none'; },
      setPaint: function (id) { paintId = id || paintId; if (ready) applyPaint(); },
      setSpecs: function (specs) { currentSpecs = specs; if (ready && root) { normalizeModel(root, specs, currentCfg); tDist = baseDist; needsRender = true; } },
      resetView: resetView,
      frame: frame,
      resize: resize
    };
  };
  // 兼容旧调用名
  VL.createSu7Viewer = VL.createCarViewer;
})();
