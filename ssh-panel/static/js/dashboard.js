'use strict';
/* Dashboard — atualiza métricas a cada 5s via /api/metrics */
(function () {
  const $ = (s) => document.querySelector(s);

  function pill(online) {
    return online
      ? '<span class="pill pill-ok">Online</span>'
      : '<span class="pill pill-err">Offline</span>';
  }

  function setSessions(sessions) {
    const tb = $('#tb-sessions');
    if (!tb) return;
    tb.innerHTML = sessions.length
      ? sessions.map((s) =>
          `<tr><td class="cell-name">${esc(s.user)}</td><td class="mono">${esc(s.tty)}</td>` +
          `<td class="mono">${esc(s.from)}</td><td class="muted">${esc(s.since)}</td>` +
          `<td class="mono small">${esc(s.cmd)}</td></tr>`
        ).join('')
      : '<tr><td colspan="5"><div class="empty">Nenhuma sessão ativa</div></td></tr>';
  }

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  async function refresh() {
    try {
      const r = await fetch('/api/metrics', { credentials: 'same-origin' });
      if (r.status === 401) { location.href = '/login'; return; }
      const m = await r.json();

      $('#m-status').innerHTML = pill(m.online);
      $('#m-host').textContent = m.os.hostname || '—';
      $('#m-cpu').textContent = m.cpu + '%';
      $('#m-cpu-bar').style.width = Math.min(100, m.cpu) + '%';
      const l = m.loadavg;
      $('#m-load').textContent = `carga ${l['1']} / ${l['5']} / ${l['15']}`;
      $('#m-ram').textContent = m.mem.percent + '%';
      $('#m-ram-bar').style.width = Math.min(100, m.mem.percent) + '%';
      $('#m-ram-sub').textContent = `${m.mem.used_mb} / ${m.mem.total_mb} MB`;
      $('#m-disk').textContent = m.disk.percent + '%';
      $('#m-disk-bar').style.width = Math.min(100, m.disk.percent) + '%';
      $('#m-disk-sub').textContent = `${m.disk.used_gb} / ${m.disk.total_gb} GB`;
      $('#m-uptime').textContent = m.uptime;
      $('#m-ip-pub').textContent = m.os.public_ip || '—';
      $('#m-ip-loc').textContent = 'interno: ' + m.os.local_ip;
      $('#m-os').textContent = m.os.os || '—';
      $('#m-kernel').textContent = `kernel ${m.os.kernel} · ${m.os.cpus} CPUs`;
      $('#m-ssh').textContent = `${m.ssh_conns.length} conexão(ões) ativa(s) · ${m.sessions.length} sessão(ões) de usuário`;
      setSessions(m.sessions);
    } catch {
      /* rede instável — tenta de novo no próximo ciclo */
    }
  }

  refresh();
  setInterval(refresh, 5000);
})();
