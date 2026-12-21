src = '/workspace/evlab-src/online/admin.html'
dst = '/workspace/evlab-src/admin526.html'
s = open(src, encoding='utf-8').read()

def rep(old, new, cnt=1):
    global s
    n = s.count(old)
    assert n == cnt, 'expect %d got %d for: %r' % (cnt, n, old[:80])
    s = s.replace(old, new)

# hint
rep('''    公式与默认值来自前端计算内核；车型基础参数（Cd、电池容量、车重等）仍在前端页面调整。
  </div>''',
'''    公式与默认值来自前端计算内核；车型基础参数（Cd、电池容量、车重等）仍在前端页面调整。<br>
    <b>站长留言</b>：左侧「站长留言」可查看前端页面提交的留言（云端同步 + 本机副本），支持刷新与导出 JSON。
  </div>''')

# state vars
rep("  let activeGroup = 'all';\n  let query = '';",
    "  let activeGroup = 'all';\n  let query = '';\n  let msgs = [];\n  const MSG_API = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';")

# load(): after render() also load messages
rep("        $('#stDefs').className = 'badge ok';\n        render();",
    "        $('#stDefs').className = 'badge ok';\n        render();\n        loadMsgs(false);")

# render(): nav button + msgs branch
rep('''    groups.forEach(g => {
      const list = defs.filter(d => d.group === g);
      if (!list.length) return;
      const b = document.createElement('button');
      b.innerHTML = '<span>' + GROUPS[g] + '</span><em>' + list.length + '</em>';
      b.className = activeGroup === g ? 'on' : '';
      b.onclick = () => { activeGroup = g; render(); };
      nav.appendChild(b);
    });
    const main = $('#main'); main.innerHTML = '';''',
'''    groups.forEach(g => {
      const list = defs.filter(d => d.group === g);
      if (!list.length) return;
      const b = document.createElement('button');
      b.innerHTML = '<span>' + GROUPS[g] + '</span><em>' + list.length + '</em>';
      b.className = activeGroup === g ? 'on' : '';
      b.onclick = () => { activeGroup = g; render(); };
      nav.appendChild(b);
    });
    const msgBtn = document.createElement('button');
    msgBtn.innerHTML = '<span>站长留言</span><em>' + (msgs.length || '') + '</em>';
    msgBtn.className = activeGroup === 'msgs' ? 'on' : '';
    msgBtn.onclick = () => { activeGroup = 'msgs'; loadMsgs(true); render(); };
    nav.appendChild(msgBtn);
    const main = $('#main'); main.innerHTML = '';
    if (activeGroup === 'msgs') { renderMsgs(main); setDirty(); return; }''')

# add loadMsgs / renderMsgs before saveLocal
rep('  function saveLocal() {',
'''  function loadMsgs(showToast) {
    let local = []; try { local = JSON.parse(localStorage.getItem('evlab_messages') || '[]') || []; } catch (e) { local = []; }
    fetch(MSG_API, { cache: 'no-store' })
      .then(r => r.ok ? r.text() : '[]').then(t => { let a = []; try { a = JSON.parse(t || '[]'); } catch (e) { a = []; } return Array.isArray(a) ? a : []; }).catch(() => [])
      .then(remote => {
        const map = {};
        remote.forEach(m => { if (m && m.text) map[(m.at || '') + '|' + (m.name || '') + '|' + m.text] = Object.assign({ src: '云端' }, m); });
        local.forEach(m => { if (m && m.text) { const k = (m.at || '') + '|' + (m.name || '') + '|' + m.text; if (!map[k]) map[k] = Object.assign({ src: '本机' }, m); } });
        msgs = Object.keys(map).map(k => map[k]).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
        if (showToast) toast('已刷新留言：共 ' + msgs.length + ' 条');
        if (activeGroup === 'msgs') render();
      });
  }
  function renderMsgs(main) {
    const sec = document.createElement('section'); sec.className = 'group';
    const h = document.createElement('div'); h.className = 'group-h';
    h.innerHTML = '<h2>站长留言</h2><span>' + msgs.length + ' 条</span>';
    sec.appendChild(h);
    const bar = document.createElement('div'); bar.className = 'param';
    const top = document.createElement('div'); top.className = 'param-top';
    const pn = document.createElement('div'); pn.className = 'pname';
    pn.innerHTML = '<b>留言列表</b><code>前端页面提交的留言同步到云端留言存储，本机留言副本也会一并显示</code>';
    const pv = document.createElement('div'); pv.className = 'pval';
    const b1 = document.createElement('button'); b1.textContent = '刷新留言'; b1.className = 'primary'; b1.onclick = () => loadMsgs(true);
    const b2 = document.createElement('button'); b2.textContent = '导出留言 JSON';
    b2.onclick = () => { const blob = new Blob([JSON.stringify(msgs, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'evlab_messages.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); toast('已导出留言 JSON'); };
    const b3 = document.createElement('button'); b3.textContent = '清空本机留言'; b3.className = 'danger';
    b3.onclick = () => { if (!confirm('清空本机留言副本？（云端留言不受影响）')) return; localStorage.removeItem('evlab_messages'); loadMsgs(true); };
    [b1, b2, b3].forEach(b => pv.appendChild(b));
    top.appendChild(pn); top.appendChild(pv); bar.appendChild(top);
    sec.appendChild(bar);
    if (!msgs.length) {
      const empty = document.createElement('div'); empty.className = 'param';
      empty.innerHTML = '<div class="pmeta">暂无留言。前端页面点击「留言」提交后会显示在这里。</div>';
      sec.appendChild(empty);
    }
    msgs.forEach(m => {
      const row = document.createElement('div'); row.className = 'param';
      const dt = m.at ? new Date(m.at) : null;
      const tstr = dt && !isNaN(dt) ? dt.toLocaleString('zh-CN') : (m.at || '');
      row.innerHTML = '<div class="param-top"><div class="pname"><b>' + escapeHtml(m.name || '匿名') + '</b><code>' + escapeHtml(m.contact || '') + ' · ' + escapeHtml(tstr) + '</code></div><div class="pval"><span class="badge' + (m.src === '云端' ? ' ok' : '') + '">' + escapeHtml(m.src || '') + '</span></div></div>' +
        '<div class="pmeta">' + escapeHtml(m.text || '').replace(/\\n/g, '<br>') + (m.page ? '<br><span style="opacity:.65;font-family:var(--mono);font-size:10px">' + escapeHtml(m.page) + '</span>' : '') + '</div>';
      sec.appendChild(row);
    });
    main.appendChild(sec);
  }
  function saveLocal() {''')

open(dst, 'w', encoding='utf-8').write(s)
print('admin patched', len(s))
