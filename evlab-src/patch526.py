import io, sys

src = '/workspace/evlab-src/online/root.html'
dst = '/workspace/evlab-src/v526_bundle.html'
s = open(src, encoding='utf-8').read()

def rep(old, new, cnt=1):
    global s
    n = s.count(old)
    assert n == cnt, 'expect %d got %d for: %r' % (cnt, n, old[:80])
    s = s.replace(old, new)

# 1) CSS inner
rep('.lib-dock-inner{max-width:1320px;margin:0 auto;padding:7px 16px;display:flex;align-items:center;gap:10px}',
    '.lib-dock-inner{max-width:1320px;margin:0 auto;padding:6px 16px;display:flex;flex-direction:column;gap:5px}'
    '.lib-dock-row{display:flex;align-items:center;gap:10px;min-width:0}'
    '.lib-dock-params{display:flex;align-items:center;gap:7px;min-width:0;overflow-x:auto;scrollbar-width:none}'
    '.lib-dock-params::-webkit-scrollbar{display:none}'
    '.dk-p{display:inline-flex;align-items:center;gap:6px;background:#ece8dc;border-radius:8px;padding:0 8px;height:24px;flex:0 0 auto}'
    '.dk-p>span{font-size:10px;color:var(--muted);white-space:nowrap}'
    '.dk-p input[type=range]{width:84px;height:16px;margin:0;accent-color:#1b1e1a;cursor:pointer}'
    '.dk-p b{font-family:var(--mono);font-size:10px;min-width:46px;text-align:right;color:#1b1e1a;white-space:nowrap}'
    '.dk-p b.auto{color:#8a928a;font-weight:500}'
    '.dk-p button.dk-reset{border:0;background:transparent;padding:0 2px;font-size:11px;color:var(--muted);line-height:1}'
    '.dk-p button.dk-reset:hover{color:#1b1e1a}'
    '.dk-mode{display:inline-flex;gap:2px;background:#ece8dc;border-radius:8px;padding:2px;flex:0 0 auto}'
    '.dk-mode button{height:20px;padding:0 9px;border-radius:6px;font-size:10px;color:var(--muted);font-weight:500}'
    '.dk-mode button.on{background:#141a17;color:var(--acid);font-weight:700}')

# 2) media query
rep('@media (max-width:560px){.lib-dock-inner{padding:6px 10px;gap:8px}.lib-dock-tabs button{height:22px;padding:0 8px;font-size:10px}.lib-dock-chips .m-chip{height:22px;font-size:10px;padding:0 8px 0 6px}}',
    '@media (max-width:560px){.lib-dock-inner{padding:5px 10px;gap:4px}.lib-dock-row{gap:8px}.lib-dock-tabs button{height:22px;padding:0 8px;font-size:10px}.lib-dock-chips .m-chip{height:22px;font-size:10px;padding:0 8px 0 6px}.dk-p{height:22px;padding:0 6px;gap:4px}.dk-p input[type=range]{width:64px}.dk-p b{min-width:42px}.dk-mode button{height:18px;padding:0 7px;font-size:9.5px}}')

# 3) dock HTML
rep('''<div class="lib-dock" id="libDock" aria-hidden="true">
  <div class="lib-dock-inner">
    <div class="lib-dock-tabs" id="libDockTabs"></div>
    <div class="lib-dock-chips" id="libDockChips"></div>
  </div>
</div>''',
'''<div class="lib-dock" id="libDock" aria-hidden="true">
  <div class="lib-dock-inner">
    <div class="lib-dock-row">
      <div class="lib-dock-tabs" id="libDockTabs"></div>
      <div class="lib-dock-chips" id="libDockChips"></div>
    </div>
    <div class="lib-dock-params" id="libDockParams"></div>
  </div>
</div>''')

# 4) renderLibDock: all sub-segment ids for non-hot groups
rep('''    const grp = tree[libGroup], segs = grp.segments;
    const seg = segs.find(s => s.id === libSeg[libGroup]) || segs[0];
    chips.innerHTML = '';
    seg.ids.forEach(id => {''',
'''    const grp = tree[libGroup], segs = grp.segments;
    const seg = segs.find(s => s.id === libSeg[libGroup]) || segs[0];
    let dockIds = seg.ids;
    if (libGroup !== 'hot') { const seen = {}; dockIds = []; segs.forEach(sg => sg.ids.forEach(id => { if (!seen[id]) { seen[id] = 1; dockIds.push(id); } })); }
    chips.innerHTML = '';
    dockIds.forEach(id => {''')

# 5) renderLibDock end + dock params functions
rep('''      b.onclick = () => selectPreset(id);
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
  }''',
'''      b.onclick = () => selectPreset(id);
      chips.appendChild(b);
    });
    if (!$('#dkMode')) buildDockParams();
    syncDockParams();
    updateLibDock();
  }
  function updateLibDock() {
    const dock = $('#libDock'), grid = $('#libGrid');
    if (!dock || !grid) return;
    const show = grid.getBoundingClientRect().bottom < 0 && window.scrollY > 0;
    dock.classList.toggle('show', show);
    dock.setAttribute('aria-hidden', show ? 'false' : 'true');
  }
  function buildDockParams() {
    const box = $('#libDockParams'); if (!box) return;
    box.innerHTML = '';
    const md = document.createElement('div'); md.className = 'dk-mode'; md.id = 'dkMode';
    [['cycle', '循环工况'], ['steady', '定速巡航']].forEach(pair => {
      const b = document.createElement('button'); b.dataset.mode = pair[0]; b.textContent = pair[1];
      b.onclick = () => { state.mode = pair[0]; recompute(); };
      md.appendChild(b);
    });
    box.appendChild(md);
    const mk = (id, label, min, max, step) => {
      const w = document.createElement('div'); w.className = 'dk-p'; w.id = id;
      w.innerHTML = '<span>' + label + '</span><input type="range" min="' + min + '" max="' + max + '" step="' + step + '"><b></b>';
      box.appendChild(w);
      return w;
    };
    const t = mk('dkTemp', '环境温度', -20, 45, 1);
    const tb = mk('dkBtemp', '电池温度', -30, 45, 1);
    const hs = mk('dkHvac', '座舱设定', 16, 30, 0.5);
    const rst = document.createElement('button'); rst.className = 'dk-reset'; rst.title = '电池温度恢复随环境自动'; rst.textContent = '↺';
    tb.appendChild(rst);
    t.querySelector('input').addEventListener('input', e => {
      const v = +e.target.value, d = v - state.temp; state.temp = v;
      if (state.batteryTempMode === 'manual') state.batteryTemp = clamp(state.batteryTemp + d, -30, 45);
      recompute();
    });
    tb.querySelector('input').addEventListener('input', e => {
      state.batteryTempMode = 'manual'; state.batteryTemp = +e.target.value; recompute();
    });
    rst.onclick = () => { state.batteryTempMode = 'auto'; state.batteryTemp = state.temp; recompute(); };
    hs.querySelector('input').addEventListener('input', e => { state.hvacSet = +e.target.value; recompute(); });
  }
  function syncDockParams() {
    const md = $('#dkMode'); if (!md) return;
    $$('#dkMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === state.mode));
    const set = (id, v, txt, auto) => {
      const w = $(id); if (!w) return;
      const inp = w.querySelector('input'); if (inp && +inp.value !== +v) inp.value = v;
      const b = w.querySelector('b'); if (b) { b.textContent = txt; b.classList.toggle('auto', !!auto); }
    };
    set('#dkTemp', state.temp, state.temp + '°C');
    const btAuto = state.batteryTempMode !== 'manual';
    const bt = btAuto ? state.temp : state.batteryTemp;
    set('#dkBtemp', bt, bt + '°C' + (btAuto ? ' 自动' : ''), btAuto);
    set('#dkHvac', state.hvacSet, state.hvacSet.toFixed(1) + '°C' + (state.hvacOn ? '' : ' 关'), !state.hvacOn);
  }''')

# 6) recompute sync
rep('''    refreshChips();
    refreshRows();
    prepTrace();''',
'''    refreshChips();
    refreshRows();
    syncDockParams();
    prepTrace();''')

# 7) modal sub text
rep('<p class="modal-sub">对车型数据、能耗模型或页面功能有建议？写下留言，提交后将自动发送至站长邮箱 zhaoxiwei@sina.com，同时在本机保留一份副本。</p>',
    '<p class="modal-sub">对车型数据、能耗模型或页面功能有建议？写下留言，提交后将保存到站长后台，同时在本机保留一份副本。</p>')

# 8) sendMsg rewrite
start = s.find('  function sendMsg() {')
end = s.find('  // ---------------- scenarios（图七 暗卡 7 行） ----------------')
assert start > 0 and end > start
new_send = '''  function sendMsg() {
    const name = ($('#msgName').value || '').trim(), contact = ($('#msgContact').value || '').trim(), text = ($('#msgText').value || '').trim();
    if (!name) { toast('请填写称呼'); const el = $('#msgName'); if (el) el.focus(); return; }
    if (!contact) { toast('请填写微信 / 邮箱'); const el = $('#msgContact'); if (el) el.focus(); return; }
    if (!text) { toast('请填写留言内容'); const el = $('#msgText'); if (el) el.focus(); return; }
    const rec = { at: new Date().toISOString(), name, contact, text, page: location.href };
    try { const arr = JSON.parse(localStorage.getItem('evlab_messages') || '[]'); arr.unshift(rec); localStorage.setItem('evlab_messages', JSON.stringify(arr.slice(0, 50))); } catch (e) { /* ignore */ }
    const btn = $('#msgSend'), oldTxt = btn ? btn.textContent : '留言', hint = $('#msgHint');
    if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
    if (hint) hint.textContent = '正在提交到站长后台…';
    const finish = (ok, reason) => {
      if (btn) { btn.disabled = false; btn.textContent = oldTxt || '留言'; }
      if (ok) { closeMsg(); toast('留言已提交，站长可在后台查看'); ['#msgName', '#msgContact', '#msgText'].forEach(sl => { const el = $(sl); if (el) el.value = ''; }); return; }
      if (hint) hint.textContent = '提交失败（' + (reason || '网络受限') + '）：留言已保存到本机，可稍后重试';
      toast('提交失败：已保存到本机，请稍后重试');
    };
    const API = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';
    const ctrl = new AbortController(), timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { } }, 9000);
    fetch(API, { cache: 'no-store', signal: ctrl.signal })
      .then(r => r.ok ? r.text() : '[]').then(t => { let a = []; try { a = JSON.parse(t || '[]'); } catch (e) { a = []; } return Array.isArray(a) ? a : []; }).catch(() => [])
      .then(arr => {
        arr.unshift(rec);
        return fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal, body: JSON.stringify(arr.slice(0, 200)) });
      })
      .then(r => { clearTimeout(timer); if (!r.ok) throw new Error('write ' + r.status); finish(true); })
      .catch(err => { clearTimeout(timer); finish(false, err && err.name === 'AbortError' ? '请求超时' : '网络受限'); });
  }

'''
s = s[:start] + new_send + s[end:]

open(dst, 'w', encoding='utf-8').write(s)
print('patched bundle written', len(s), 'was', len(open(src, encoding='utf-8').read()))
