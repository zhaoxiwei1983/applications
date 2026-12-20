/* ============================================================
   VOLTLAB · su7viewer.js
   High-fidelity Xiaomi SU7 GLB viewer (Three.js + GLTFLoader)
   Model: "SU7" by s1657270997 (Sketchfab, CC BY 4.0)
   ============================================================ */
(function () {
  'use strict';
  const VL = window.VL;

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

  VL.createSu7Viewer = function (opts) {
    const wrap = opts.wrap;
    const canvas = document.createElement('canvas');
    canvas.id = 'su7Stage'; canvas.setAttribute('aria-hidden', 'true');
    wrap.appendChild(canvas);
    const loadEl = document.createElement('div');
    loadEl.className = 'su7-loading'; loadEl.textContent = '正在加载高精 SU7 模型…';
    wrap.appendChild(loadEl);
    const credit = document.createElement('a');
    credit.className = 'su7-credit'; credit.target = '_blank'; credit.rel = 'noopener';
    credit.href = 'https://sketchfab.com/3d-models/su7-7296a91633d74c6eb113010e2ed75eda';
    credit.textContent = 'SU7 3D 模型：s1657270997 · CC BY 4.0';
    wrap.appendChild(credit);

    let ready = false, loading = null, failed = false;
    let needsRender = true;
    let renderer, scene, camera, root, paintMats = [], paintId = 'bayblue';
    let yaw = 0.72, pitch = 0.22, dist = 6.4, tYaw = 0.72, tPitch = 0.22, tDist = 6.4;
    const target = { x: 0, y: 0.56, z: 0 };
    let baseDist = 6.4;
    let width = 0, height = 0;

    function resize() {
      width = Math.max(10, wrap.clientWidth); height = Math.max(10, wrap.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      }
      if (!renderer) return;
      renderer.setSize(width, height, false);
      if (camera) { camera.aspect = width / height; camera.updateProjectionMatrix(); }
      baseDist = 7.6 + Math.max(0, 1.35 - width / height) * 2.2;
      if (dist === 6.4) tDist = baseDist;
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

      // procedural studio environment for realistic paint reflections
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

    function normalizeModel(obj, specs) {
      const T = window.THREE;
      const box = new T.Box3().setFromObject(obj);
      const size = box.getSize(new T.Vector3());
      const length = Math.max(size.x, size.z);
      const targetL = (specs && specs.L) ? specs.L : 4.997;
      const scale = targetL / Math.max(0.001, length);
      obj.scale.setScalar(scale);
      // orient length along X axis so the default 3/4 view shows front-right
      if (size.z > size.x) obj.rotation.y = -Math.PI / 2;
      obj.updateMatrixWorld(true);
      const b = new T.Box3().setFromObject(obj);
      const c = b.getCenter(new T.Vector3());
      obj.position.x -= c.x; obj.position.z -= c.z;
      obj.position.y -= b.min.y;
      obj.updateMatrixWorld(true);
      target.y = 0.55;
    }

    function load() {
      if (ready) return Promise.resolve();
      if (loading) return loading;
      failed = false;
      wrap.classList.add('su7-on');
      loadEl.textContent = '正在加载高精 SU7 模型…';
      loadEl.style.display = 'block';
      credit.style.display = 'block';
      resize();
      loading = loadScript('/assets/three.min.js')
        .then(() => loadScript('/assets/GLTFLoader.js'))
        .then(() => new Promise((resolve, reject) => {
          if (!window.THREE || !window.THREE.GLTFLoader) return reject(new Error('Three.js unavailable'));
          buildScene();
          const loader = new window.THREE.GLTFLoader();
          loader.load('/assets/su7.glb', gltf => resolve(gltf), undefined, err => reject(err));
        }))
        .then(gltf => {
          const T = window.THREE;
          root = gltf.scene;
          root.traverse(o => {
            if (o.isMesh) {
              o.castShadow = true; o.receiveShadow = true;
              const m = o.material;
              if (m && m.name === 'Car_body') {
                let phys = paintMats[0];
                if (!phys) {
                  phys = new T.MeshPhysicalMaterial({ color: 0x2e6f9e, metalness: 0.6, roughness: 0.26, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.25 });
                  paintMats.push(phys);
                }
                if (m.map && !phys.map) phys.map = m.map;
                o.material = phys;
              } else if (m) {
                m.envMapIntensity = 0.9;
                if (m.name === 'Car_window' || m.name === 'Car_lightglass') { m.transparent = true; m.depthWrite = false; m.opacity = Math.min(m.opacity != null ? m.opacity : 0.3, 0.45); }
                if (m.name === 'Car_backlight') { m.emissive = new T.Color(0x7a0b0b); m.emissiveIntensity = 0.7; }
                if (m.name === 'Car_frontlight') { m.emissive = new T.Color(0xcfd8ff); m.emissiveIntensity = 0.35; }
                m.needsUpdate = true;
              }
            }
          });
          scene.add(root);
          normalizeModel(root, opts.specs);
          applyPaint();
          ready = true; loading = null; failed = false;
          loadEl.style.display = 'none';
          resize(); tDist = baseDist; dist = tDist; yaw = tYaw; pitch = tPitch; needsRender = true;
        })
        .catch(err => {
          loading = null; failed = true;
          loadEl.textContent = '高精模型加载失败，已回退参数化模型';
          loadEl.style.display = 'none';
          wrap.classList.remove('su7-on');
          credit.style.display = 'none';
          if (opts.onFail) opts.onFail(err);
          throw err;
        });
      return loading;
    }

    // ---------- pointer orbit / zoom ----------
    const ptrs = new Map();
    let pinch0 = 0, dist0 = 0;
    canvas.addEventListener('pointerdown', e => {
      if (!ready) return;
      e.preventDefault();
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.classList.add('grabbing');
      if (ptrs.size === 2) {
        const a = Array.from(ptrs.values()); pinch0 = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); dist0 = tDist;
      }
    });
    canvas.addEventListener('pointermove', e => {
      if (!ready || !ptrs.has(e.pointerId)) return;
      const prev = ptrs.get(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) {
        const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
        tYaw -= dx * 0.0062;
        tPitch = Math.min(1.05, Math.max(0.045, tPitch + dy * 0.0042));
      } else if (ptrs.size === 2 && pinch0 > 0) {
        const a = Array.from(ptrs.values()), d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
        tDist = Math.min(11.5, Math.max(3.8, dist0 * pinch0 / Math.max(1, d)));
      }
    });
    function endPtr(e) {
      ptrs.delete(e.pointerId); pinch0 = 0;
      if (!ptrs.size) canvas.classList.remove('grabbing');
    }
    canvas.addEventListener('pointerup', endPtr);
    canvas.addEventListener('pointercancel', endPtr);
    canvas.addEventListener('pointerleave', e => { if (e.buttons === 0) endPtr(e); });
    canvas.addEventListener('wheel', e => {
      if (!ready) return; e.preventDefault();
      tDist = Math.min(11.5, Math.max(3.8, tDist * (1 + Math.sign(e.deltaY) * 0.09)));
    }, { passive: false });
    canvas.addEventListener('dblclick', () => resetView());

    function resetView() { tYaw = 0.72; tPitch = 0.22; tDist = baseDist; needsRender = true; }
    function frame(dt) {
      if (!ready) return;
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
      load: load,
      get ready() { return ready; },
      activate() { wrap.classList.add('su7-on'); loadEl.style.display = ready ? 'none' : 'block'; credit.style.display = 'block'; resize(); needsRender = true; },
      deactivate() { wrap.classList.remove('su7-on'); credit.style.display = 'none'; },
      setPaint(id) { paintId = id || paintId; if (ready) applyPaint(); },
      setSpecs(specs) { opts.specs = specs; if (ready && root) { normalizeModel(root, specs); tDist = baseDist; needsRender = true; } },
      resetView: resetView,
      frame: frame,
      resize: resize
    };
  };
})();
