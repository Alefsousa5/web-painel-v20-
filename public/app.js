'use strict';
/* ============================================================
   Painel Gestor VPS — frontend (vanilla JS, sem dependências)
   ============================================================ */

const state = {
  me: null,
  title: 'Painel Gestor',
  view: 'dashboard',
  refreshTimer: null,
  vpsData: [],
};

const NAV = {
  admin: [
    ['dashboard', 'Dashboard', '📊'],
    ['usuarios', 'Usuários', '👥'],
    ['servidores', 'Servidores', '🖥️'],
    ['vps', 'VPS', '🗄️'],
    ['gerenciador', 'Gerenciador', '🎛️'],
    ['atividade', 'Atividade', '📜'],
    ['config', 'Configurações', '⚙️'],
  ],
  user: [
    ['dashboard', 'Dashboard', '📊'],
    ['vps', 'Meus VPS', '🗄️'],
    ['gerenciador', 'Gerenciador', '🎛️'],
    ['atividade', 'Atividade', '📜'],
    ['conta', 'Minha Conta', '👤'],
  ],
};

const STATUS_LABEL = {
  ligado: ['Ligado', 'pill-ok'],
  desligado: ['Desligado', 'pill-off'],
  iniciando: ['Iniciando…', 'pill-trans'],
  parando: ['Parando…', 'pill-trans'],
  reiniciando: ['Reiniciando…', 'pill-trans'],
  online: ['Online', 'pill-ok'],
  offline: ['Offline', 'pill-err'],
};

// ---------------------------------------------------------------- utilities
function $(sel, root = document) { return root.querySelector(sel); }
function $all(sel, root = document) { return [...root.querySelectorAll(sel)]; }
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
function fmtDate(s) {
  if (!s) return '—';
  const [y, m, d] = String(s).split('-');
  return `${d}/${m}/${y}`;
}
function fmtTime(s) {
  if (!s) return '—';
  return String(s).replace('T', ' ').slice(0, 19);
}
function pill(status) {
  const [label, cls] = STATUS_LABEL[status] || [status, 'pill-off'];
  return `<span class="pill ${cls}">${esc(label)}</span>`;
}
function mask(senha, i) {
  return `<span class="senha-mask" data-val="${esc(senha)}" data-rev="${i}">••••••</span> <button class="reveal" data-act="reveal" data-id="${i}" title="Mostrar/ocultar">👁</button>`;
}
function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast-error' : type === 'ok' ? 'toast-ok' : ''}`;
  el.textContent = msg;
  $('#toast-root').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* sem corpo */ }
  if (!res.ok) {
    if (res.status === 401) showLogin();
    throw new Error(data.error || `Erro ${res.status}`);
  }
  return data;
}

// ---------------------------------------------------------------- modal
function openModal({ title, fields, submitLabel = 'Salvar', onSubmit }) {
  const root = $('#modal-root');
  const html = fields.map((f) => {
    const hint = f.hint ? `<span class="hint">${esc(f.hint)}</span>` : '';
    if (f.type === 'select') {
      const opts = f.options.map((o) =>
        `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`
      ).join('');
      return `<label>${esc(f.label)}${hint}<select name="${f.name}" ${f.required ? 'required' : ''} ${f.disabled ? 'disabled' : ''}>${opts}</select></label>`;
    }
    return `<label>${esc(f.label)}${hint}<input name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" ${f.required ? 'required' : ''} ${f.disabled ? 'disabled' : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} ${f.step != null ? `step="${f.step}"` : ''}></label>`;
  }).join('');
  root.innerHTML = `
    <div class="modal-overlay" data-close>
      <div class="modal" onclick="event.stopPropagation()">
        <div class="modal-head"><h3>${esc(title)}</h3><button class="modal-x" data-close title="Fechar">×</button></div>
        <form class="modal-body" id="modal-form">
          <div class="grid2">${html}</div>
          <div class="modal-foot">
            <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
            <button class="btn btn-primary" type="submit">${esc(submitLabel)}</button>
          </div>
        </form>
      </div>
    </div>`;
  $all('[data-close]', root).forEach((b) => { b.onclick = () => closeModal(); });
  const form = $('#modal-form', root);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    try {
      if (onSubmit) await onSubmit(data);
      closeModal();
    } catch (err) {
      toast(err.message || 'Erro ao salvar', 'error');
    }
  };
  const first = $('input, select', form);
  if (first) first.focus();
}
function closeModal() { $('#modal-root').innerHTML = ''; }

// ---------------------------------------------------------------- login / app
function showLogin() {
  stopRefresh();
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  state.me = null;
}
async function enterApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  const d = await api('/api/me');
  state.me = d.me;
  state.title = d.title;
  document.title = d.title;
  $('#brand-name').textContent = d.title;
  $('#chip-name').textContent = d.me.username;
  $('#chip-role').textContent = d.me.role === 'admin' ? 'Administrador' : 'Cliente';
  $('#chip-avatar').textContent = (d.me.username[0] || 'u').toUpperCase();
  const items = NAV[d.me.role] || NAV.user;
  $('#nav').innerHTML = items.map(([id, label, ico]) =>
    `<div class="nav-item ${id === state.view ? 'active' : ''}" data-nav="${id}"><span class="ico">${ico}</span>${label}</div>`
  ).join('');
  $all('[data-nav]').forEach((el) => { el.onclick = () => navigate(el.dataset.nav); });
  navigate(state.view);
}
async function navigate(name) {
  if (!VIEWS[name]) name = 'dashboard';
  state.view = name;
  $all('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.nav === name));
  $('#page-title').textContent = VIEWS[name].title;
  const v = $('#view');
  v.dataset.view = name;
  try {
    if (VIEWS[name].load) await VIEWS[name].load();
    v.innerHTML = await VIEWS[name].render();
    wireView();
  } catch (e) {
    v.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
  if (VIEWS[name].refresh) startRefresh(() => {
    if ($('#modal-root').innerHTML) return; // não re-renderiza com modal aberto
    const v2 = $('#view');
    if (v2.dataset.view !== name) return;
    VIEWS[name].render().then((h) => { if (state.view === name) v2.innerHTML = h; }).catch(() => {});
  }, 3000);
  else stopRefresh();
}
function startRefresh(fn, ms) {
  stopRefresh();
  state.refreshTimer = setInterval(fn, ms);
}
function stopRefresh() {
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = null;
}

// ---------------------------------------------------------------- dashboard
async function renderDashboard() {
  const d = await api('/api/dashboard');
  if (d.role === 'admin') {
    const c = d.counts;
    return `
      <div class="grid grid-4">
        <div class="card stat"><span class="stat-label"><span class="stat-icon">👥</span> Usuários</span>
          <span class="stat-value">${c.users_ativos}<small class="muted"> / ${c.users_total}</small></span>
          <span class="stat-sub">ativos no total</span></div>
        <div class="card stat"><span class="stat-label"><span class="stat-icon">🖥️</span> Servidores</span>
          <span class="stat-value">${c.servers_online}<small class="muted"> / ${c.servers_total}</small></span>
          <span class="stat-sub">online no total</span></div>
        <div class="card stat"><span class="stat-label"><span class="stat-icon">🗄️</span> VPS</span>
          <span class="stat-value">${c.vps_ligado}<small class="muted"> / ${c.vps_total}</small></span>
          <span class="stat-sub">${c.vps_desligado} desligadas · ${c.vps_transicao} em ação</span></div>
        <div class="card stat"><span class="stat-label"><span class="stat-icon">📈</span> Utilização</span>
          <span class="stat-value">${c.utilizacao}%</span>
          <div class="bar big"><i style="width:${c.utilizacao}%"></i></div></div>
      </div>
      <div class="grid grid-2-1">
        <div class="card">
          <h3>📜 Atividade recente</h3>
          ${d.recent.length ? `<ul class="list-plain">${d.recent.map((a) =>
            `<li><span><b>${esc(a.username)}</b> · ${esc(a.detalhe || a.acao)}</span><span class="muted small">${fmtTime(a.criado_em)}</span></li>`).join('')}</ul>` : '<div class="empty">Sem atividades ainda</div>'}
        </div>
        <div class="card">
          <h3>⏳ Expirando em até 7 dias</h3>
          ${d.expiring.length ? `<ul class="list-plain">${d.expiring.map((u) =>
            `<li><span><b>${esc(u.username)}</b></span><span class="pill pill-warn">${fmtDate(u.data)}</span></li>`).join('')}</ul>`
            : '<div class="empty">Nenhum usuário expira em breve</div>'}
        </div>
      </div>`;
  }
  // cliente
  const u = d.user;
  const alert = u.dias_restantes !== null && u.dias_restantes <= 7
    ? `<div class="alert alert-warn">⚠️ Sua conta expira em <b>${fmtDate(u.data)}</b> (${u.dias_restantes} ${u.dias_restantes === 1 ? 'dia' : 'dias'}). Fale com o administrador para renovar.</div>` : '';
  return `
    ${alert}
    <div class="grid grid-4">
      <div class="card stat"><span class="stat-label"><span class="stat-icon">📅</span> Validade da conta</span>
        <span class="stat-value">${u.dias_restantes === null ? '∞' : u.dias_restantes}<small class="muted"> ${u.dias_restantes === null ? '' : 'dias'}</small></span>
        <span class="stat-sub">${u.data ? `expira em ${fmtDate(u.data)}` : 'permanente'}</span></div>
      <div class="card stat"><span class="stat-label"><span class="stat-icon">🗄️</span> VPS</span>
        <span class="stat-value">${u.vps_uso}<small class="muted"> / ${u.limite}</small></span>
        <span class="stat-sub">do seu limite</span></div>
      <div class="card stat"><span class="stat-label"><span class="stat-icon">✅</span> VPS ligadas</span>
        <span class="stat-value">${d.vps.filter((v) => v.status === 'ligado').length}</span>
        <span class="stat-sub">em operação</span></div>
      <div class="card stat"><span class="stat-label"><span class="stat-icon">📜</span> Atividade</span>
        <span class="stat-value">${d.recent.length || 0}</span>
        <span class="stat-sub">registros recentes</span></div>
    </div>
    <div class="card">
      <h3>🗄️ Suas VPS</h3>
      ${d.vps.length ? `
        <div class="table-wrap"><table>
          <thead><tr><th>Nome</th><th>IP</th><th>Porta</th><th>Status</th><th>Uso (CPU)</th></tr></thead>
          <tbody>${d.vps.map((v) => `<tr>
            <td class="cell-name">${esc(v.nome)}</td><td class="mono">${esc(v.ip)}</td>
            <td class="mono">${esc(v.porta)}</td><td>${pill(v.status)}</td>
            <td class="mono">${v.status === 'ligado' ? v.usage.cpu + '%' : '—'}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<div class="empty">Você ainda não tem VPS. Crie a primeira em <b>Meus VPS</b>.</div>'}
    </div>`;
}

// ---------------------------------------------------------------- usuários (admin)
async function renderUsers() {
  const d = await api('/api/users');
  const rows = d.users.map((u) => {
    const st = !u.ativo ? '<span class="pill pill-off">Inativo</span>'
      : u.expirado ? '<span class="pill pill-err">Expirado</span>'
      : '<span class="pill pill-ok">Ativo</span>';
    return `<tr>
      <td class="cell-name">${esc(u.username)}</td>
      <td><span class="senha-mask">••••••</span> <span class="muted small">(botão “🔑 Senha”)</span></td>
      <td>${u.data ? fmtDate(u.data) : '<span class="muted">permanente</span>'}</td>
      <td>${u.limite}</td>
      <td>${u.vps_count} / ${u.limite}</td>
      <td>${st}</td>
      <td class="actions">
        <button class="btn btn-sm" data-act="user-edit" data-id="${u.id}">✏️ Editar</button>
        <button class="btn btn-sm" data-act="user-pass" data-id="${u.id}">🔑 Senha</button>
        <button class="btn btn-sm" data-act="user-toggle" data-id="${u.id}">${u.ativo ? '🚫 Bloquear' : '✅ Ativar'}</button>
        <button class="btn btn-sm btn-danger" data-act="user-del" data-id="${u.id}">🗑</button>
      </td>
    </tr>`;
  }).join('');
  return `
    <div class="section-head">
      <h3>Usuários cadastrados <span class="muted">(${d.users.length})</span></h3>
      <button class="btn btn-primary" data-act="user-new">＋ Novo usuário</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Usuário</th><th>Senha</th><th>Data</th><th>Limite</th><th>VPS em uso</th><th>Status</th><th>Ações</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7"><div class="empty">Nenhum usuário cadastrado</div></td></tr>'}</tbody>
    </table></div>`;
}
function userFormFields(u = {}) {
  return [
    { name: 'username', label: 'Usuário', value: u.username, required: true, disabled: !!u.id, placeholder: 'ex.: joao', hint: u.id ? 'Nome não pode ser alterado' : '3 a 32 caracteres' },
    { name: 'password', label: u.id ? 'Nova senha' : 'Senha', type: 'password', required: !u.id, placeholder: u.id ? 'deixe em branco para manter' : 'mínimo 6 caracteres', hint: u.id ? 'Deixe em branco para manter a atual' : '' },
    { name: 'data', label: 'Data (expiração)', type: 'date', value: u.data || '', hint: 'Vazio = acesso permanente' },
    { name: 'limite', label: 'Limite de VPS', type: 'number', min: 1, max: 1000, value: u.limite ?? 1, required: true },
  ];
}

// ---------------------------------------------------------------- servidores (admin)
async function renderServers() {
  const d = await api('/api/servers');
  const rows = d.servers.map((s) => `<tr>
    <td class="cell-name">${esc(s.nome)}</td>
    <td class="mono">${esc(s.ip)}</td>
    <td class="mono">${esc(s.porta)}</td>
    <td class="mono">${esc(s.root)}</td>
    <td>${mask(s.senha, s.id)}</td>
    <td>${pill(s.status)}</td>
    <td>${s.vps_count} VPS</td>
    <td class="actions">
      <button class="btn btn-sm" data-act="server-check" data-id="${s.id}">📡 Checar</button>
      <button class="btn btn-sm" data-act="server-edit" data-id="${s.id}">✏️ Editar</button>
      <button class="btn btn-sm btn-danger" data-act="server-del" data-id="${s.id}">🗑</button>
    </td>
  </tr>`).join('');
  return `
    <div class="section-head">
      <h3>Servidores VPS cadastrados <span class="muted">(${d.servers.length})</span></h3>
      <button class="btn btn-primary" data-act="server-new">＋ Novo servidor</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Nome</th><th>IP</th><th>Porta</th><th>Root</th><th>Senha</th><th>Status</th><th>Ocupação</th><th>Ações</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8"><div class="empty">Nenhum servidor cadastrado</div></td></tr>'}</tbody>
    </table></div>`;
}
function serverFormFields(s = {}) {
  return [
    { name: 'nome', label: 'Nome', value: s.nome || '', required: true, placeholder: 'ex.: Servidor Principal' },
    { name: 'ip', label: 'IP', value: s.ip || '', required: true, placeholder: 'ex.: 192.168.10.10' },
    { name: 'porta', label: 'Porta', type: 'number', min: 1, max: 65535, value: s.porta || 22, required: true },
    { name: 'root', label: 'Usuário root', value: s.root || 'root', required: true },
    { name: 'senha', label: s.id ? 'Senha do root' : 'Senha', type: 'password', required: !s.id, placeholder: s.id ? 'deixe em branco para manter' : '' },
  ];
}

// ---------------------------------------------------------------- VPS
async function renderVps() {
  const [d, srv] = await Promise.all([api('/api/vps'), api('/api/servers')]);
  state.vpsData = d.vps;
  serversCache = srv.servers;
  const isAdmin = state.me.role === 'admin';
  const limitHit = !isAdmin && d.vps.length >= state.me.limite;
  const ownerCol = isAdmin ? '<th>Usuário</th><th>Servidor</th>' : '';
  const cols = (isAdmin ? 10 : 8);
  const rows = d.vps.map((v) => `<tr>
    <td class="cell-name">${esc(v.nome)}</td>
    ${isAdmin ? `<td>${esc(v.owner)}</td><td>${esc(v.server_nome)}</td>` : ''}
    <td class="mono">${esc(v.ip)}</td>
    <td class="mono">${esc(v.porta)}</td>
    <td class="mono">${esc(v.root)}</td>
    <td>${mask(v.senha, v.id)}</td>
    <td class="mono">${v.cpu} / ${v.ram_gb} GB / ${v.disco_gb} GB</td>
    <td>${pill(v.status)}</td>
    <td class="actions">
      <button class="btn btn-sm" data-act="vps-edit" data-id="${v.id}">✏️ Editar</button>
      <button class="btn btn-sm btn-danger" data-act="vps-del" data-id="${v.id}">🗑</button>
    </td>
  </tr>`).join('');
  return `
    <div class="section-head">
      <h3>${isAdmin ? 'Todas as VPS' : 'Suas VPS'} <span class="muted">(${d.vps.length}${isAdmin ? '' : ` de ${state.me.limite}`})</span></h3>
      <button class="btn btn-primary" data-act="vps-new" ${limitHit ? 'disabled title="Limite de VPS atingido"' : ''}>＋ Nova VPS</button>
    </div>
    ${limitHit ? '<div class="alert alert-warn">Limite de VPS do seu plano atingido. Fale com o administrador para ampliar.</div>' : ''}
    <div class="table-wrap"><table>
      <thead><tr><th>Nome</th>${ownerCol}<th>IP</th><th>Porta</th><th>Root</th><th>Senha</th><th>Recursos</th><th>Status</th><th>Ações</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${cols}"><div class="empty">Nenhuma VPS criada ainda</div></td></tr>`}</tbody>
    </table></div>`;
}
function vpsFormFields(v = {}) {
  const isAdmin = state.me.role === 'admin';
  const fields = [];
  if (isAdmin && !v.id) fields.push({
    name: 'user_id', label: 'Usuário (dono)', type: 'select', required: true,
    options: [{ value: '', label: '— selecionar —' }, ...usersCache.map((u) => ({ value: u.id, label: `${u.username} (${u.vps_count}/${u.limite})` }))],
  });
  fields.push({ name: 'nome', label: 'Nome da VPS', value: v.nome || '', required: true, placeholder: 'ex.: vps-prod-01' });
  fields.push({
    name: 'server_id', label: 'Servidor de destino', type: 'select',
    options: [{ value: '', label: '— automático (primeiro online) —' }, ...serversCache.map((s) => ({ value: s.id, label: `${s.nome} (${s.ip})${s.status === 'offline' ? ' · offline' : ''}` }))],
    value: v.server_id || '',
  });
  fields.push({ name: 'ip', label: 'IP', value: v.ip || '', placeholder: 'vazio = automático' });
  fields.push({ name: 'porta', label: 'Porta (SSH)', type: 'number', min: 1, max: 65535, value: v.porta || '', placeholder: 'vazio = automática' });
  fields.push({ name: 'root', label: 'Usuário root', value: v.root || 'root' });
  fields.push({ name: 'senha', label: 'Senha do root', type: 'password', value: '', placeholder: v.id ? 'vazio = manter a atual' : 'vazio = gerar automática' });
  fields.push(
    { name: 'cpu', label: 'CPU (núcleos)', type: 'number', min: 1, max: 64, value: v.cpu ?? 1 },
    { name: 'ram_gb', label: 'RAM (GB)', type: 'number', min: 1, max: 512, value: v.ram_gb ?? 2 },
    { name: 'disco_gb', label: 'Disco (GB)', type: 'number', min: 1, max: 4096, value: v.disco_gb ?? 20 },
  );
  return fields;
}

// ---------------------------------------------------------------- gerenciador
async function renderManager() {
  const [d, srv] = await Promise.all([api('/api/vps'), api('/api/servers')]);
  state.vpsData = d.vps;
  const isAdmin = state.me.role === 'admin';
  const counts = { ligado: 0, desligado: 0, transicao: 0 };
  d.vps.forEach((v) => {
    if (v.status === 'ligado') counts.ligado += 1;
    else if (v.status === 'desligado') counts.desligado += 1;
    else counts.transicao += 1;
  });
  const rows = d.vps.map((v) => {
    const btns = v.status === 'ligado' ? `
        <button class="btn btn-sm btn-ok" data-act="vps-start" data-id="${v.id}">▶ Iniciar</button>
        <button class="btn btn-sm btn-danger" data-act="vps-stop" data-id="${v.id}">⏹ Desligar</button>
        <button class="btn btn-sm" data-act="vps-reboot" data-id="${v.id}">🔄 Reiniciar</button>`
      : v.status === 'desligado' ? `
        <button class="btn btn-sm btn-ok" data-act="vps-start" data-id="${v.id}">▶ Iniciar</button>
        <button class="btn btn-sm btn-danger" data-act="vps-stop" data-id="${v.id}" disabled>⏹ Desligar</button>
        <button class="btn btn-sm" data-act="vps-reboot" data-id="${v.id}" disabled>🔄 Reiniciar</button>`
      : `<span class="pill pill-trans"><span class="spin">◌</span> Aguardando…</span>`;
    const u = v.usage;
    return `<tr>
      <td class="cell-name">${esc(v.nome)}<div class="muted small">${isAdmin ? esc(v.owner) + ' · ' : ''}${esc(v.server_nome)}</div></td>
      <td class="mono">${esc(v.ip)}<span class="muted">:${esc(v.porta)}</span></td>
      <td>${pill(v.status)}</td>
      <td><div class="usage">
        <div class="usage-row"><span>CPU</span><span>${v.status === 'ligado' ? u.cpu + '%' : '—'}</span></div>
        <div class="bar"><i style="width:${v.status === 'ligado' ? Math.min(100, u.cpu) : 0}%"></i></div>
        <div class="usage-row"><span>RAM</span><span>${v.status === 'ligado' ? `${u.ram_gb} / ${v.ram_gb} GB` : '—'}</span></div>
      </div></td>
      <td>${btns}</td>
    </tr>`;
  }).join('');
  const serverCards = isAdmin ? `
    <div class="card">
      <h3>🖥️ Servidores de hospedagem</h3>
      <div class="server-grid">
        ${srv.servers.map((s) => `<div class="card server-card">
          <div class="head"><span class="cell-name">${esc(s.nome)}</span>${pill(s.status)}</div>
          <div class="ip mono">${esc(s.ip)}:${esc(s.porta)} · root: ${esc(s.root)}</div>
          <div class="muted small">${s.vps_count} VPS alocada(s)</div>
          <div><button class="btn btn-sm" data-act="server-check" data-id="${s.id}">📡 Verificar status</button></div>
        </div>`).join('') || '<div class="empty">Nenhum servidor cadastrado</div>'}
      </div>
    </div>` : '';
  return `
    <div class="chips">
      <span class="chip"><b style="color:var(--ok)">${counts.ligado}</b> ligadas</span>
      <span class="chip"><b style="color:var(--muted)">${counts.desligado}</b> desligadas</span>
      <span class="chip"><b style="color:#c4b5fd">${counts.transicao}</b> em ação</span>
      <span class="chip muted">↻ atualização automática a cada 3s</span>
    </div>
    ${serverCards}
    <div class="table-wrap"><table>
      <thead><tr><th>VPS</th><th>IP:Porta</th><th>Status</th><th>Uso em tempo real</th><th>Ações</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5"><div class="empty">Nenhuma VPS para gerenciar</div></td></tr>'}</tbody>
    </table></div>`;
}

// ---------------------------------------------------------------- atividade
async function renderActivity() {
  const d = await api('/api/activity');
  const rows = d.activity.map((a) => `<tr>
    <td class="muted mono small">${fmtTime(a.criado_em)}</td>
    <td class="cell-name">${esc(a.username)}</td>
    <td><span class="badge-role">${esc(a.acao)}</span></td>
    <td class="muted">${esc(a.detalhe || '')}</td>
  </tr>`).join('');
  return `
    <h3>Registro de atividades <span class="muted">(últimos 200 eventos)</span></h3>
    <div class="table-wrap"><table>
      <thead><tr><th>Data/Hora</th><th>Usuário</th><th>Ação</th><th>Detalhe</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4"><div class="empty">Sem atividades registradas</div></td></tr>'}</tbody>
    </table></div>`;
}

// ---------------------------------------------------------------- configurações (admin)
async function renderConfig() {
  const s = await api('/api/settings');
  return `
    <div class="grid grid-2">
      <div class="card">
        <h3>🏷️ Identidade do painel</h3>
        <form id="form-title" class="grid" style="gap:12px">
          <label>Título exibido no painel <input name="title" value="${esc(s.title)}" maxlength="60" required></label>
          <div><button class="btn btn-primary" type="submit">Salvar título</button></div>
        </form>
        <div class="divider"></div>
        <h3>🔐 Senha do administrador</h3>
        <form id="form-admin-pass" class="grid" style="gap:12px">
          <label>Senha atual <input type="password" name="current_password" required></label>
          <label>Nova senha <input type="password" name="new_password" minlength="6" required></label>
          <label>Confirmar nova senha <input type="password" name="confirm" minlength="6" required></label>
          <div><button class="btn btn-primary" type="submit">Alterar senha</button></div>
        </form>
      </div>
      <div class="card">
        <h3>🔌 Provedor de hospedagem</h3>
        <p class="muted" style="line-height:1.6">
          As ações do <b>Gerenciador</b> (iniciar / desligar / reiniciar) são executadas pelo
          motor de <b>${s.provider === 'simulacao' ? 'simulação' : s.provider}</b> — o estado muda
          com um pequeno atraso, permitindo testar o fluxo completo do painel.
        </p>
        <p class="muted small" style="line-height:1.6">
          Para conectar servidores <b>reais</b>, edite o arquivo
          <kbd>lib/host.js</kbd> e implemente as funções <kbd>power()</kbd> e <kbd>checkServer()</kbd>
          com as chamadas à API do seu provedor (Proxmox, OpenNebula, OVH etc.).
          O contrato e um exemplo estão documentados no início do arquivo.
        </p>
        <div class="divider"></div>
        <h3>🛡️ Segurança</h3>
        <ul class="muted small" style="line-height:1.9; margin:0; padding-left:18px">
          <li>Senhas com hash <kbd>scrypt</kbd> + salt (nunca em texto puro)</li>
          <li>Sessões com token aleatório (7 dias) em cookie <kbd>HttpOnly</kbd></li>
          <li>Limitação de tentativas de login (8/min por IP)</li>
          <li>Cliente só enxerga as próprias VPS (validado no servidor)</li>
        </ul>
      </div>
    </div>`;
}

// ---------------------------------------------------------------- conta (cliente)
async function renderConta() {
  const u = state.me;
  const vps = state.vpsData.length ? state.vpsData : (await api('/api/vps')).vps;
  return `
    <div class="grid grid-2">
      <div class="card">
        <h3>👤 Minha conta</h3>
        <ul class="list-plain">
          <li><span class="muted">Usuário</span><b>${esc(u.username)}</b></li>
          <li><span class="muted">Validade</span><b>${u.data ? fmtDate(u.data) : 'Permanente'}</b></li>
          <li><span class="muted">Dias restantes</span><b>${u.dias_restantes === null ? '—' : u.dias_restantes}</b></li>
          <li><span class="muted">Limite de VPS</span><b>${u.limite}</b></li>
          <li><span class="muted">VPS em uso</span><b>${vps.length} / ${u.limite}</b></li>
        </ul>
        <div class="divider"></div>
        <h3>🔐 Alterar minha senha</h3>
        <form id="form-pass" class="grid" style="gap:12px">
          <label>Senha atual <input type="password" name="current_password" required></label>
          <label>Nova senha <input type="password" name="new_password" minlength="6" required></label>
          <label>Confirmar nova senha <input type="password" name="confirm" minlength="6" required></label>
          <div><button class="btn btn-primary" type="submit">Alterar senha</button></div>
        </form>
      </div>
      <div class="card">
        <h3>⏳ Situação do plano</h3>
        ${u.dias_restantes !== null ? `
          <div class="stat">
            <span class="stat-value">${u.dias_restantes}<small class="muted"> dias</small></span>
            <span class="stat-sub">até ${fmtDate(u.data)}</span>
            <div class="bar big"><i style="width:${Math.max(4, Math.min(100, (u.dias_restantes / 30) * 100))}%"></i></div>
          </div>
          ${u.dias_restantes <= 7 ? '<div class="alert alert-warn" style="margin-top:12px">Sua conta está por expirar. Fale com o administrador.</div>' : ''}`
          : '<div class="alert alert-ok">Sua conta tem validade permanente.</div>'}
      </div>
    </div>`;
}

// ---------------------------------------------------------------- ações (eventos)
let usersCache = [];
let serversCache = [];

async function onAction(act, id, el) {
  const admin = state.me.role === 'admin';
  try {
    // usuários
    if (act === 'user-new') {
      openModal({
        title: 'Novo usuário', submitLabel: 'Criar usuário',
        fields: userFormFields(),
        onSubmit: async (d) => { await api('/api/users', { method: 'POST', body: d }); toast('Usuário criado com sucesso'); navigate('usuarios'); },
      });
    }
    if (act === 'user-edit') {
      const u = usersCache.find((x) => x.id === Number(id));
      if (!u) return;
      openModal({
        title: `Editar usuário — ${u.username}`, submitLabel: 'Salvar',
        fields: userFormFields(u),
        onSubmit: async (d) => {
          await api(`/api/users/${u.id}`, { method: 'PUT', body: d });
          toast('Usuário atualizado');
          navigate('usuarios');
        },
      });
    }
    if (act === 'user-pass') {
      const u = usersCache.find((x) => x.id === Number(id));
      openModal({
        title: `Nova senha — ${u.username}`, submitLabel: 'Definir senha',
        fields: [{ name: 'password', label: 'Nova senha', type: 'password', required: true, placeholder: 'mínimo 6 caracteres' }],
        onSubmit: async (d) => {
          await api(`/api/users/${u.id}`, { method: 'PUT', body: { password: d.password } });
          toast(`Senha de ${u.username} redefinida`);
        },
      });
    }
    if (act === 'user-toggle') {
      const u = usersCache.find((x) => x.id === Number(id));
      await api(`/api/users/${u.id}`, { method: 'PUT', body: { ativo: u.ativo ? 0 : 1 } });
      toast(u.ativo ? 'Usuário bloqueado' : 'Usuário ativado');
      navigate('usuarios');
    }
    if (act === 'user-del') {
      const u = usersCache.find((x) => x.id === Number(id));
      if (!confirm(`Excluir o usuário "${u.username}"? Todas as VPS dele também serão removidas.`)) return;
      await api(`/api/users/${u.id}`, { method: 'DELETE' });
      toast('Usuário excluído');
      navigate('usuarios');
    }
    // servidores
    if (act === 'server-new') {
      openModal({
        title: 'Novo servidor VPS', submitLabel: 'Cadastrar servidor',
        fields: serverFormFields(),
        onSubmit: async (d) => { await api('/api/servers', { method: 'POST', body: d }); toast('Servidor cadastrado'); navigate('servidores'); },
      });
    }
    if (act === 'server-edit') {
      const s = serversCache.find((x) => x.id === Number(id));
      if (!s) return;
      openModal({
        title: `Editar servidor — ${s.nome}`, submitLabel: 'Salvar',
        fields: serverFormFields(s),
        onSubmit: async (d) => {
          if (d.senha === '') delete d.senha;
          await api(`/api/servers/${s.id}`, { method: 'PUT', body: d });
          toast('Servidor atualizado');
          navigate('servidores');
        },
      });
    }
    if (act === 'server-del') {
      const s = serversCache.find((x) => x.id === Number(id));
      if (!confirm(`Excluir o servidor "${s.nome}"?`)) return;
      await api(`/api/servers/${s.id}`, { method: 'DELETE' });
      toast('Servidor excluído');
      navigate('servidores');
    }
    if (act === 'server-check') {
      if (el) { el.disabled = true; el.innerHTML = '<span class="spin">◌</span> Verificando…'; }
      const r = await api(`/api/servers/${id}/check`, { method: 'POST', body: {} });
      toast(r.status === 'online' ? `Servidor ${r.status}` : `Servidor ${r.status}!`, r.status === 'online' ? 'ok' : 'error');
      navigate(state.view);
      return;
    }
    // vps
    if (act === 'vps-new') {
      if (admin && !usersCache.length) usersCache = (await api('/api/users')).users;
      serversCache = (await api('/api/servers')).servers;
      openModal({
        title: 'Nova VPS', submitLabel: 'Criar VPS',
        fields: vpsFormFields(),
        onSubmit: async (d) => {
          if (!d.ip) delete d.ip;
          if (!d.porta) delete d.porta;
          await api('/api/vps', { method: 'POST', body: d });
          toast('VPS criada (desligada). Inicie no Gerenciador.');
          navigate('vps');
        },
      });
    }
    if (act === 'vps-edit') {
      const v = state.vpsData.find((x) => x.id === Number(id));
      if (!v) return;
      openModal({
        title: `Editar VPS — ${v.nome}`, submitLabel: 'Salvar',
        fields: vpsFormFields(v),
        onSubmit: async (d) => {
          if (!d.ip) delete d.ip;
          if (!d.porta) delete d.porta;
          if (!d.senha) delete d.senha;
          await api(`/api/vps/${v.id}`, { method: 'PUT', body: d });
          toast('VPS atualizada');
          navigate('vps');
        },
      });
    }
    if (act === 'vps-del') {
      const v = state.vpsData.find((x) => x.id === Number(id));
      if (!confirm(`Excluir a VPS "${v.nome}"? Essa ação é irreversível.`)) return;
      await api(`/api/vps/${v.id}`, { method: 'DELETE' });
      toast('VPS excluída');
      navigate(state.view);
    }
    // power
    if (act === 'vps-start' || act === 'vps-stop' || act === 'vps-reboot') {
      const action = { 'vps-start': 'iniciar', 'vps-stop': 'desligar', 'vps-reboot': 'reiniciar' }[act];
      const r = await api(`/api/vps/${id}/action`, { method: 'POST', body: { action } });
      toast(`Ação "${action}" iniciada — ${r.status}`, 'ok');
    }
    // reveal senha
    if (act === 'reveal') {
      const sp = $(`[data-rev="${id}"]`);
      if (!sp) return;
      if (sp.dataset.shown) {
        sp.textContent = '••••••';
        delete sp.dataset.shown;
      } else {
        sp.textContent = sp.dataset.val;
        sp.classList.remove('senha-mask');
        sp.dataset.shown = '1';
      }
    }
  } catch (e) {
    toast(e.message || 'Erro', 'error');
  }
}

function wireView() {
  const v = $('#view');
  v.onclick = (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    onAction(el.dataset.act, el.dataset.id, el);
  };

  // formas estáticas
  const formTitle = $('#form-title');
  if (formTitle) formTitle.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const d = Object.fromEntries(new FormData(formTitle).entries());
      await api('/api/settings', { method: 'PUT', body: { title: d.title } });
      state.title = d.title;
      document.title = d.title;
      $('#brand-name').textContent = d.title;
      toast('Título atualizado');
    } catch (err) { toast(err.message, 'error'); }
  };
  const formAdminPass = $('#form-admin-pass');
  if (formAdminPass) formAdminPass.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(formAdminPass).entries());
    if (d.new_password !== d.confirm) return toast('A confirmação não confere', 'error');
    try {
      await api('/api/settings', { method: 'PUT', body: { current_password: d.current_password, new_password: d.new_password } });
      toast('Senha do administrador alterada');
      formAdminPass.reset();
    } catch (err) { toast(err.message, 'error'); }
  };
  const formPass = $('#form-pass');
  if (formPass) formPass.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(formPass).entries());
    if (d.new_password !== d.confirm) return toast('A confirmação não confere', 'error');
    try {
      await api('/api/password', { method: 'PUT', body: { current_password: d.current_password, new_password: d.new_password } });
      toast('Senha alterada com sucesso');
      formPass.reset();
    } catch (err) { toast(err.message, 'error'); }
  };
}

// ---------------------------------------------------------------- registro de views
const VIEWS = {
  dashboard:   { title: 'Dashboard', render: renderDashboard, refresh: true },
  usuarios:    { title: 'Usuários', render: renderUsers, refresh: false, load: async () => { usersCache = (await api('/api/users')).users; } },
  servidores:  { title: 'Servidores', render: renderServers, refresh: false, load: async () => { serversCache = (await api('/api/servers')).servers; } },
  vps:         { title: 'VPS', render: renderVps, refresh: false, load: async () => { state.vpsData = (await api('/api/vps')).vps; } },
  gerenciador: { title: 'Gerenciador de Servidores', render: renderManager, refresh: true, load: async () => { state.vpsData = (await api('/api/vps')).vps; serversCache = (await api('/api/servers')).servers; } },
  atividade:   { title: 'Atividade', render: renderActivity, refresh: false },
  config:      { title: 'Configurações', render: renderConfig, refresh: false },
  conta:       { title: 'Minha Conta', render: renderConta, refresh: false },
};

// ---------------------------------------------------------------- boot
$('#btn-logout').onclick = async () => {
  try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* ok */ }
  location.reload();
};
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  const errBox = $('#login-error');
  errBox.classList.add('hidden');
  const btn = $('button[type=submit]', $('#login-form'));
  btn.disabled = true;
  try {
    await api('/api/login', {
      method: 'POST',
      body: { username: $('#login-user').value.trim(), password: $('#login-pass').value },
    });
    state.view = 'dashboard';
    await enterApp();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
};
(async function boot() {
  try {
    const d = await api('/api/public');
    $('#login-title').textContent = d.title;
    document.title = d.title;
    if (d.login_hint) {
      $('#login-hint').innerHTML = `Acesso inicial: <b>${esc(d.login_hint)}</b>`;
    }
  } catch { /* usa título padrão */ }
  // já autenticado?
  try {
    await api('/api/me');
    await enterApp();
  } catch {
    showLogin();
  }
})();
