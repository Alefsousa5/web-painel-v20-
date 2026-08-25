'use strict';
/**
 * Painel Gestor VPS — servidor HTTP + API REST
 * Node.js puro (node:http + node:sqlite), zero dependências externas.
 *
 * Executar:  node server.js        (porta padrão 3000, sobrescreva com PORT)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const db = require('./lib/db');
const { hash, verify, newToken } = require('./lib/auth');
const host = require('./lib/host');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_DAYS = 7;

/** Erro com código HTTP — tratado no dispatcher e devolvido ao cliente. */
class HttpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------- utilities
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
function isIp(s) {
  return typeof s === 'string' && IP_RE.test(s) && s.split('.').every((p) => Number(p) <= 255);
}
function isPort(n) {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}
function today() {
  return new Date().toISOString().slice(0, 10);
}
function nowIso() {
  return new Date().toISOString();
}
function isDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}
function sendJSON(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': b.length,
    'Cache-Control': 'no-store',
  });
  res.end(b);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) {
        reject(new HttpError(413, 'Payload grande demais'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'JSON inválido no corpo da requisição'));
      }
    });
    req.on('error', reject);
  });
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setting(key, fallback = null) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : fallback;
}
function logActivity(username, acao, detalhe) {
  db.prepare('INSERT INTO activity (username, acao, detalhe) VALUES (?,?,?)').run(username, acao, detalhe || null);
}
function getMe(session) {
  return db.prepare('SELECT id, username, role, data, limite, ativo FROM users WHERE id = ?').get(session.userId);
}

// Uso simulado (CPU/RAM) de VPS ligadas — varia a cada 15s por VPS
function usageFor(vps) {
  if (vps.status !== 'ligado') return { cpu: 0, ram_gb: 0 };
  const t = Math.floor(Date.now() / 15000);
  const s = (vps.id * 7919 + t * 104729) % 100;
  const cpu = Math.min(vps.cpu * 100, 3 + (s % 62));
  const ram_gb = Math.round(vps.ram_gb * (0.25 + (s % 60) / 100) * 100) / 100;
  return { cpu, ram_gb };
}
function vpsWithMeta(row) {
  return { ...row, usage: usageFor(row) };
}

// ---------------------------------------------------------------- sessão
function getSession(req) {
  const token = parseCookies(req).sid;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const row = db.prepare(
    `SELECT s.user_id AS uid, s.expira_em, u.username, u.role
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`
  ).get(token);
  if (!row) return null;
  if (row.expira_em < nowIso()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return { token, userId: row.uid, username: row.username, role: row.role };
}
function startSession(res, user) {
  const token = newToken();
  db.prepare('INSERT INTO sessions (token, user_id, expira_em) VALUES (?,?,?)')
    .run(token, user.id, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString());
  res.setHeader(
    'Set-Cookie',
    `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`
  );
}

// ---------------------------------------------------------------- login (com limitação de tentativas)
const throttle = new Map();
async function apiLogin(req, res, body) {
  const { username, password } = body;
  if (!username || !password) return sendJSON(res, 400, { error: 'Informe usuário e senha' });
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const t = throttle.get(ip) || { count: 0, until: 0 };
  if (now < t.until) return sendJSON(res, 429, { error: 'Muitas tentativas. Aguarde 1 minuto.' });

  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim());
  if (!u || !verify(String(password), u.password_hash)) {
    t.count += 1;
    if (t.count >= 8) {
      t.until = now + 60000;
      t.count = 0;
    }
    throttle.set(ip, t);
    return sendJSON(res, 401, { error: 'Usuário ou senha inválidos' });
  }
  if (!u.ativo) return sendJSON(res, 403, { error: 'Usuário desativado. Fale com o administrador.' });
  if (u.role === 'user' && u.data && u.data < today())
    return sendJSON(res, 403, { error: `Conta expirada em ${u.data}. Fale com o administrador para renovar.` });

  throttle.delete(ip);
  startSession(res, u);
  logActivity(u.username, 'login', 'Entrou no painel');
  sendJSON(res, 200, { ok: true });
}
async function apiLogout(_req, res, _body, _params, session) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(session.token);
  logActivity(session.username, 'logout', 'Saiu do painel');
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  sendJSON(res, 200, { ok: true });
}

// ---------------------------------------------------------------- dashboard
async function apiDashboard(_req, res, _body, _params, session) {
  const me = getMe(session);
  if (session.role === 'admin') {
    const one = (sql, ...p) => db.prepare(sql).get(...p).n;
    const data = {
      role: 'admin',
      counts: {
        users_total: one("SELECT COUNT(*) AS n FROM users WHERE role = 'user'"),
        users_ativos: 0,
        servers_total: one('SELECT COUNT(*) AS n FROM servers'),
        servers_online: one(`SELECT COUNT(*) AS n FROM servers WHERE status = 'online'`),
        vps_total: one('SELECT COUNT(*) AS n FROM vps'),
        vps_ligado: one(`SELECT COUNT(*) AS n FROM vps WHERE status = 'ligado'`),
        vps_desligado: one(`SELECT COUNT(*) AS n FROM vps WHERE status = 'desligado'`),
        vps_transicao: one(`SELECT COUNT(*) AS n FROM vps WHERE status NOT IN ('ligado','desligado')`),
      },
      expiring: db
        .prepare(`SELECT id, username, data FROM users WHERE role = 'user' AND data IS NOT NULL AND data >= ? AND data <= ? ORDER BY data`)
        .all(today(), new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10)),
      recent: db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 6').all(),
    };
    data.counts.users_ativos = one(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND ativo = 1 AND (data IS NULL OR data >= ?)",
      today()
    );
    data.counts.utilizacao = data.counts.vps_total
      ? Math.round((data.counts.vps_ligado / data.counts.vps_total) * 100)
      : 0;
    return sendJSON(res, 200, data);
  }

  // cliente
  const dias = me.data ? Math.ceil((Date.parse(me.data) - Date.parse(today())) / 864e5) : null;
  const vps = db.prepare('SELECT * FROM vps WHERE user_id = ? ORDER BY id').all(me.id).map(vpsWithMeta);
  sendJSON(res, 200, {
    role: 'user',
    user: { username: me.username, data: me.data, dias_restantes: dias, limite: me.limite, vps_uso: vps.length },
    vps,
    recent: db.prepare('SELECT * FROM activity WHERE username = ? ORDER BY id DESC LIMIT 6').all(me.username),
  });
}

// ---------------------------------------------------------------- usuários (admin)
function validUserPayload(body, { forCreate = false } = {}) {
  const out = {};
  if (forCreate || body.username) {
    const un = String(body.username || '').trim();
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(un)) throw new HttpError(400, 'Nome do usuário: 3 a 32 caracteres (letras, números, . _ -)');
    out.username = un.toLowerCase();
  }
  if (body.password) {
    if (String(body.password).length < 6) throw new HttpError(400, 'A senha deve ter no mínimo 6 caracteres');
    out.password = String(body.password);
  } else if (forCreate) {
    throw new HttpError(400, 'Informe a senha do usuário');
  }
  if (body.data !== undefined) {
    if (body.data === '' || body.data === null) out.data = null;
    else {
      if (!isDate(body.data)) throw new HttpError(400, 'Data inválida (use AAAA-MM-DD)');
      out.data = body.data;
    }
  }
  if (body.limite !== undefined) {
    const l = Number(body.limite);
    if (!Number.isInteger(l) || l < 1 || l > 1000) throw new HttpError(400, 'Limite de VPS deve ser um número entre 1 e 1000');
    out.limite = l;
  }
  if (body.ativo !== undefined) out.ativo = body.ativo ? 1 : 0;
  return out;
}
function publicUser(u) {
  const expirado = u.role === 'user' && u.data && u.data < today();
  const { password_hash, ...rest } = u;
  return {
    ...rest,
    expirado,
    vps_count: db.prepare('SELECT COUNT(*) AS n FROM vps WHERE user_id = ?').get(u.id).n,
  };
}
async function apiUsersList(_req, res, _body, _params, _session) {
  const users = db.prepare('SELECT * FROM users WHERE role = ? ORDER BY id').all('user').map(publicUser);
  sendJSON(res, 200, { users });
}
async function apiUsersCreate(_req, res, body, _params, session) {
  const p = validUserPayload(body, { forCreate: true });
  try {
    const info = db.prepare('INSERT INTO users (username, password_hash, role, data, limite, ativo) VALUES (?,?,?,?,?,?)')
      .run(p.username, hash(p.password), 'user', p.data ?? null, p.limite ?? 1, p.ativo ?? 1);
    logActivity(session.username, 'usuario.criar', `Criou o usuário "${p.username}" (limite ${p.limite ?? 1}${p.data ? `, expira ${p.data}` : ', permanente'})`);
    sendJSON(res, 201, { id: Number(info.lastInsertRowid) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return sendJSON(res, 409, { error: 'Já existe um usuário com esse nome' });
    throw e;
  }
}
async function apiUsersUpdate(_req, res, body, params, session) {
  const id = Number(params[0]);
  const cur = db.prepare('SELECT * FROM users WHERE id = ? AND role = ?').get(id, 'user');
  if (!cur) return sendJSON(res, 404, { error: 'Usuário não encontrado' });
  const p = validUserPayload(body);
  try {
    if (p.username && p.username !== cur.username) {
      db.prepare('UPDATE users SET username = ? WHERE id = ?').run(p.username, id);
    }
    if (p.password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash(p.password), id);
    if (p.data !== undefined) db.prepare('UPDATE users SET data = ? WHERE id = ?').run(p.data, id);
    if (p.limite !== undefined) db.prepare('UPDATE users SET limite = ? WHERE id = ?').run(p.limite, id);
    if (p.ativo !== undefined) db.prepare('UPDATE users SET ativo = ? WHERE id = ?').run(p.ativo, id);
    logActivity(session.username, 'usuario.editar', `Editou o usuário "${cur.username}"`);
    sendJSON(res, 200, { ok: true });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return sendJSON(res, 409, { error: 'Já existe um usuário com esse nome' });
    throw e;
  }
}
async function apiUsersDelete(_req, res, _body, params, session) {
  const id = Number(params[0]);
  const cur = db.prepare('SELECT username FROM users WHERE id = ? AND role = ?').get(id, 'user');
  if (!cur) return sendJSON(res, 404, { error: 'Usuário não encontrado' });
  const n = db.prepare('SELECT COUNT(*) AS n FROM vps WHERE user_id = ?').get(id).n;
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  logActivity(session.username, 'usuario.excluir', `Excluiu o usuário "${cur.username}" (${n} VPS removidas)`);
  sendJSON(res, 200, { ok: true, removed_vps: n });
}

// ---------------------------------------------------------------- servidores
function serverRow(s) {
  return { ...s, vps_count: db.prepare('SELECT COUNT(*) AS n FROM vps WHERE server_id = ?').get(s.id).n };
}
async function apiServersList(_req, res, _body, _params, session) {
  const servers = db.prepare('SELECT * FROM servers ORDER BY id').all()
    .filter((s) => session.role === 'admin' || s.status === 'online')
    .map(serverRow);
  sendJSON(res, 200, { servers });
}
async function apiServersCreate(_req, res, body, _params, session) {
  const nome = String(body.nome || '').trim();
  if (!nome || nome.length < 2 || nome.length > 64) throw new HttpError(400, 'Nome do servidor: 2 a 64 caracteres');
  if (!isIp(body.ip)) throw new HttpError(400, 'IP inválido (use formato 1.2.3.4)');
  const porta = Number(body.porta);
  if (!isPort(porta)) throw new HttpError(400, 'Porta inválida (1 a 65535)');
  const root = String(body.root || 'root').trim() || 'root';
  const senha = String(body.senha || '');
  if (!senha) throw new HttpError(400, 'Informe a senha do root');
  try {
    const info = db.prepare('INSERT INTO servers (nome, ip, porta, root, senha, status) VALUES (?,?,?,?,?,?)')
      .run(nome, body.ip, porta, root, senha, 'online');
    logActivity(session.username, 'servidor.criar', `Cadastrou o servidor "${nome}" (${body.ip}:${porta})`);
    sendJSON(res, 201, { id: Number(info.lastInsertRowid) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return sendJSON(res, 409, { error: 'Já existe um servidor com esse nome' });
    throw e;
  }
}
async function apiServersUpdate(_req, res, body, params, session) {
  const id = Number(params[0]);
  const cur = db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
  if (!cur) return sendJSON(res, 404, { error: 'Servidor não encontrado' });
  const nome = body.nome !== undefined ? String(body.nome).trim() : cur.nome;
  if (!nome || nome.length < 2 || nome.length > 64) throw new HttpError(400, 'Nome do servidor: 2 a 64 caracteres');
  const ip = body.ip !== undefined ? String(body.ip).trim() : cur.ip;
  if (!isIp(ip)) throw new HttpError(400, 'IP inválido (use formato 1.2.3.4)');
  const porta = body.porta !== undefined ? Number(body.porta) : cur.porta;
  if (!isPort(porta)) throw new HttpError(400, 'Porta inválida (1 a 65535)');
  const root = body.root !== undefined && String(body.root).trim() ? String(body.root).trim() : cur.root;
  const senha = body.senha ? String(body.senha) : cur.senha;
  try {
    db.prepare('UPDATE servers SET nome = ?, ip = ?, porta = ?, root = ?, senha = ? WHERE id = ?')
      .run(nome, ip, porta, root, senha, id);
    logActivity(session.username, 'servidor.editar', `Editou o servidor "${nome}"`);
    sendJSON(res, 200, { ok: true });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return sendJSON(res, 409, { error: 'Já existe um servidor com esse nome' });
    throw e;
  }
}
async function apiServersDelete(_req, res, _body, params, session) {
  const id = Number(params[0]);
  const cur = db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
  if (!cur) return sendJSON(res, 404, { error: 'Servidor não encontrado' });
  const n = db.prepare('SELECT COUNT(*) AS n FROM vps WHERE server_id = ?').get(id).n;
  if (n > 0) return sendJSON(res, 409, { error: `Não é possível excluir: ${n} VPS ainda usam este servidor` });
  db.prepare('DELETE FROM servers WHERE id = ?').run(id);
  logActivity(session.username, 'servidor.excluir', `Excluiu o servidor "${cur.nome}"`);
  sendJSON(res, 200, { ok: true });
}
function apiServerCheck(_req, res, _body, params, session) {
  const id = Number(params[0]);
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
  if (!server) return sendJSON(res, 404, { error: 'Servidor não encontrado' });
  host.checkServer(server, (online) => {
    db.prepare('UPDATE servers SET status = ? WHERE id = ?').run(online ? 'online' : 'offline', id);
    logActivity(session.username, 'servidor.check', `Verificou "${server.nome}" → ${online ? 'online' : 'offline'}`);
    sendJSON(res, 200, { ok: true, status: online ? 'online' : 'offline' });
  });
}

// ---------------------------------------------------------------- VPS
function vpsRows(session) {
  const sql = `SELECT v.*, u.username AS owner, s.nome AS server_nome, s.ip AS server_ip
               FROM vps v JOIN users u ON u.id = v.user_id JOIN servers s ON s.id = v.server_id`;
  if (session.role === 'admin') return db.prepare(`${sql} ORDER BY v.id DESC`).all();
  return db.prepare(`${sql} WHERE v.user_id = ? ORDER BY v.id DESC`).all(session.userId);
}
async function apiVpsList(_req, res, _body, _params, session) {
  sendJSON(res, 200, { vps: vpsRows(session).map(vpsWithMeta) });
}
async function apiVpsCreate(_req, res, body, _params, session) {
  const me = getMe(session);
  let ownerId = me.id;
  let ownerUser = me;
  if (session.role === 'admin') {
    if (!body.user_id) return sendJSON(res, 400, { error: 'Selecione o usuário dono da VPS' });
    ownerUser = db.prepare('SELECT * FROM users WHERE id = ? AND role = ?').get(Number(body.user_id), 'user');
    if (!ownerUser) return sendJSON(res, 404, { error: 'Usuário dono não encontrado' });
    ownerId = ownerUser.id;
  }
  if (db.prepare('SELECT COUNT(*) AS n FROM vps WHERE user_id = ?').get(ownerId).n >= ownerUser.limite)
    return sendJSON(res, 409, { error: `Limite de VPS atingido para "${ownerUser.username}" (${ownerUser.limite})` });

  // servidor destino
  let server = null;
  if (body.server_id) server = db.prepare('SELECT * FROM servers WHERE id = ?').get(Number(body.server_id));
  if (!server) server = db.prepare(`SELECT * FROM servers WHERE status = 'online' ORDER BY id LIMIT 1`).get();
  if (!server) return sendJSON(res, 409, { error: 'Nenhum servidor disponível. Cadastre um servidor online.' });

  // nome único
  const base = String(body.nome || '').trim().toLowerCase().replace(/\s+/g, '-') || `vps-${Math.random().toString(36).slice(2, 6)}`;
  let nome = base;
  for (let i = 2; ; i += 1) {
    const taken = db.prepare('SELECT 1 FROM vps WHERE nome = ?').get(nome);
    if (!taken) break;
    nome = `${base}-${i}`;
    if (i > 99) return sendJSON(res, 409, { error: 'Não foi possível gerar um nome único' });
  }

  // IP
  const existingIps = new Set(db.prepare('SELECT ip FROM vps').all().map((r) => r.ip));
  let ip = String(body.ip || '').trim();
  if (ip) {
    if (!isIp(ip)) throw new HttpError(400, 'IP da VPS inválido');
    if (existingIps.has(ip)) return sendJSON(res, 409, { error: 'IP já em uso por outra VPS' });
  } else {
    for (let i = 0; i < 100; i += 1) {
      const cand = `10.${2 + (Math.random() * 40 | 0)}.${Math.random() * 255 | 0}.${2 + (Math.random() * 250 | 0)}`;
      if (!existingIps.has(cand)) { ip = cand; break; }
    }
  }

  // porta
  const usedPorts = new Set(db.prepare('SELECT porta FROM vps').all().map((r) => r.porta));
  let porta = Number(body.porta) || 0;
  if (!porta) {
    for (let i = 0; i < 100; i += 1) {
      const cand = 2200 + (Math.random() * 7799 | 0);
      if (!usedPorts.has(cand)) { porta = cand; break; }
    }
  } else if (!isPort(porta) || usedPorts.has(porta)) return sendJSON(res, 409, { error: 'Porta inválida ou já em uso' });

  const cpu = Number.isInteger(Number(body.cpu)) && Number(body.cpu) >= 1 ? Number(body.cpu) : 1;
  const ram = Number.isInteger(Number(body.ram_gb)) && Number(body.ram_gb) >= 1 ? Number(body.ram_gb) : 2;
  const disco = Number.isInteger(Number(body.disco_gb)) && Number(body.disco_gb) >= 1 ? Number(body.disco_gb) : 20;
  const root = String(body.root || 'root').trim() || 'root';
  const senha = String(body.senha || '').trim() || crypto.randomBytes(9).toString('base64url');

  const info = db.prepare(
    `INSERT INTO vps (nome, user_id, server_id, ip, porta, root, senha, status, cpu, ram_gb, disco_gb)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(nome, ownerId, server.id, ip, porta, root, senha, 'desligado', cpu, ram, disco);
  logActivity(session.username, 'vps.criar', `Criou a VPS "${nome}" (${ip}) no servidor "${server.nome}" para "${ownerUser.username}"`);
  sendJSON(res, 201, { id: Number(info.lastInsertRowid) });
}
function findOwnedVps(session, id) {
  const v = db.prepare('SELECT * FROM vps WHERE id = ?').get(id);
  if (!v) return null;
  if (session.role === 'user' && v.user_id !== session.userId) return null;
  return v;
}
async function apiVpsUpdate(_req, res, body, params, session) {
  const id = Number(params[0]);
  const v = findOwnedVps(session, id);
  if (!v) return sendJSON(res, 404, { error: 'VPS não encontrada' });
  const nome = body.nome !== undefined ? String(body.nome).trim().toLowerCase() : v.nome;
  if (!nome) throw new HttpError(400, 'Nome não pode ficar vazio');
  const ip = body.ip !== undefined && String(body.ip).trim() ? String(body.ip).trim() : v.ip;
  if (!isIp(ip)) throw new HttpError(400, 'IP inválido');
  const porta = body.porta !== undefined && Number(body.porta) ? Number(body.porta) : v.porta;
  if (!isPort(porta)) throw new HttpError(400, 'Porta inválida (1 a 65535)');
  const root = body.root !== undefined && String(body.root).trim() ? String(body.root).trim() : v.root;
  const senha = body.senha ? String(body.senha) : v.senha;
  try {
    db.prepare('UPDATE vps SET nome = ?, ip = ?, porta = ?, root = ?, senha = ? WHERE id = ?').run(nome, ip, porta, root, senha, id);
    logActivity(session.username, 'vps.editar', `Editou a VPS "${v.nome}"`);
    sendJSON(res, 200, { ok: true });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return sendJSON(res, 409, { error: 'Já existe uma VPS com esse nome ou IP' });
    throw e;
  }
}
async function apiVpsDelete(_req, res, _body, params, session) {
  const id = Number(params[0]);
  const v = findOwnedVps(session, id);
  if (!v) return sendJSON(res, 404, { error: 'VPS não encontrada' });
  db.prepare('DELETE FROM vps WHERE id = ?').run(id);
  logActivity(session.username, 'vps.excluir', `Excluiu a VPS "${v.nome}" (${v.ip})`);
  sendJSON(res, 200, { ok: true });
}

const ACTIONS = {
  iniciar: { from: 'desligado', trans: 'iniciando', to: 'ligado' },
  desligar: { from: 'ligado', trans: 'parando', to: 'desligado' },
  reiniciar: { from: 'ligado', trans: 'reiniciando', to: 'ligado' },
};
function apiVpsAction(_req, res, body, params, session) {
  const id = Number(params[0]);
  const v = findOwnedVps(session, id);
  if (!v) return sendJSON(res, 404, { error: 'VPS não encontrada' });
  const action = String(body.action || '');
  const spec = ACTIONS[action];
  if (!spec) return sendJSON(res, 400, { error: 'Ação inválida' });
  if (v.status !== spec.from) return sendJSON(res, 400, { error: `A VPS está "${v.status}" — ação "${action}" não disponível` });

  db.prepare('UPDATE vps SET status = ? WHERE id = ?').run(spec.trans, id);
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(v.server_id);
  logActivity(session.username, `vps.${action}`, `Ação "${action}" iniciada na VPS "${v.nome}"`);

  host.power(server, v, action, (ok, err) => {
    const final = ok ? spec.to : spec.from;
    db.prepare('UPDATE vps SET status = ? WHERE id = ?').run(final, v.id);
    logActivity(
      session.username,
      ok ? `vps.${action}.ok` : `vps.${action}.erro`,
      ok ? `VPS "${v.nome}" agora está ${final}` : `VPS "${v.nome}": ${err}`
    );
  });
  sendJSON(res, 202, { ok: true, status: spec.trans });
}

// ---------------------------------------------------------------- atividade
async function apiActivity(_req, res, _body, _params, session) {
  const rows = session.role === 'admin'
    ? db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 200').all()
    : db.prepare('SELECT * FROM activity WHERE username = ? ORDER BY id DESC LIMIT 200').all(session.username);
  sendJSON(res, 200, { activity: rows });
}

// ---------------------------------------------------------------- configurações / senha
async function apiSettingsGet(_req, res, _body, _params, _session) {
  sendJSON(res, 200, { title: setting('title', 'Painel Gestor'), provider: 'simulacao' });
}
async function apiSettingsPut(_req, res, body, _params, session) {
  const changes = [];
  if (body.title !== undefined) {
    const title = String(body.title).trim();
    if (!title || title.length > 60) throw new HttpError(400, 'Título: 1 a 60 caracteres');
    db.prepare(`INSERT INTO settings (key, value) VALUES ('title', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(title);
    changes.push('título');
  }
  if (body.new_password) {
    if (session.role !== 'admin') throw new HttpError(400, 'Apenas o administrador pode usar esta ação');
    const me = getMe(session);
    const stored = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(me.id).password_hash;
    if (!verify(String(body.current_password || ''), stored)) throw new HttpError(400, 'Senha atual incorreta');
    if (String(body.new_password).length < 6) throw new HttpError(400, 'Nova senha: mínimo de 6 caracteres');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash(String(body.new_password)), me.id);
    changes.push('senha do administrador');
  }
  if (!changes.length) return sendJSON(res, 400, { error: 'Nada para alterar' });
  logActivity(session.username, 'config.editar', `Alterou: ${changes.join(', ')}`);
  sendJSON(res, 200, { ok: true, changes });
}
async function apiPasswordPut(_req, res, body, _params, session) {
  const me = getMe(session);
  const stored = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(me.id).password_hash;
  if (!verify(String(body.current_password || ''), stored)) throw new HttpError(400, 'Senha atual incorreta');
  if (String(body.new_password || '').length < 6) throw new HttpError(400, 'Nova senha: mínimo de 6 caracteres');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash(String(body.new_password)), me.id);
  logActivity(me.username, 'senha.alterar', 'Alterou a própria senha');
  sendJSON(res, 200, { ok: true });
}
async function apiMe(_req, res, _body, _params, session) {
  const me = getMe(session);
  sendJSON(res, 200, {
    me: { ...me, dias_restantes: me.data ? Math.ceil((Date.parse(me.data) - Date.parse(today())) / 864e5) : null },
    title: setting('title', 'Painel Gestor'),
  });
}
async function apiPublic(_req, res) {
  sendJSON(res, 200, {
    title: setting('title', 'Painel Gestor'),
    login_hint: setting('login_hint', 'admin / admin123 · cliente / 123456'),
  });
}

// ---------------------------------------------------------------- rotas
// Todos os handlers assinam: (req, res, body, params, session)
const routes = [
  { method: 'POST', pattern: '/api/login', auth: 'anon', handler: apiLogin },
  { method: 'GET', pattern: '/api/public', auth: 'anon', handler: apiPublic },
  { method: 'GET', pattern: '/api/me', auth: 'auth', handler: apiMe },
  { method: 'POST', pattern: '/api/logout', auth: 'auth', handler: apiLogout },
  { method: 'GET', pattern: '/api/dashboard', auth: 'auth', handler: apiDashboard },
  { method: 'GET', pattern: '/api/users', auth: 'admin', handler: apiUsersList },
  { method: 'POST', pattern: '/api/users', auth: 'admin', handler: apiUsersCreate },
  { method: 'PUT', pattern: '/api/users/:id', auth: 'admin', handler: apiUsersUpdate },
  { method: 'DELETE', pattern: '/api/users/:id', auth: 'admin', handler: apiUsersDelete },
  { method: 'GET', pattern: '/api/servers', auth: 'auth', handler: apiServersList },
  { method: 'POST', pattern: '/api/servers', auth: 'admin', handler: apiServersCreate },
  { method: 'PUT', pattern: '/api/servers/:id', auth: 'admin', handler: apiServersUpdate },
  { method: 'DELETE', pattern: '/api/servers/:id', auth: 'admin', handler: apiServersDelete },
  { method: 'POST', pattern: '/api/servers/:id/check', auth: 'auth', handler: apiServerCheck },
  { method: 'GET', pattern: '/api/vps', auth: 'auth', handler: apiVpsList },
  { method: 'POST', pattern: '/api/vps', auth: 'auth', handler: apiVpsCreate },
  { method: 'PUT', pattern: '/api/vps/:id', auth: 'auth', handler: apiVpsUpdate },
  { method: 'DELETE', pattern: '/api/vps/:id', auth: 'auth', handler: apiVpsDelete },
  { method: 'POST', pattern: '/api/vps/:id/action', auth: 'auth', handler: apiVpsAction },
  { method: 'GET', pattern: '/api/activity', auth: 'auth', handler: apiActivity },
  { method: 'GET', pattern: '/api/settings', auth: 'admin', handler: apiSettingsGet },
  { method: 'PUT', pattern: '/api/settings', auth: 'admin', handler: apiSettingsPut },
  { method: 'PUT', pattern: '/api/password', auth: 'auth', handler: apiPasswordPut },
];

function matchRoute(pattern, pathname) {
  const a = pattern.split('/');
  const b = pathname.split('/');
  if (a.length !== b.length) return null;
  const params = [];
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].startsWith(':')) {
      if (!/^\d+$/.test(b[i])) return null;
      params.push(b[i]);
    } else if (a[i] !== b[i]) return null;
  }
  return params;
}

async function handleApi(req, res, pathname) {
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const params = matchRoute(r.pattern, pathname);
    if (!params) continue;
    let session = null;
    if (r.auth !== 'anon') {
      session = getSession(req);
      if (!session) return sendJSON(res, 401, { error: 'Sessão expirada. Faz login novamente.' });
      if (r.auth === 'admin' && session.role !== 'admin')
        return sendJSON(res, 403, { error: 'Acesso restrito ao administrador.' });
    }
    const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req) : {};
    return await r.handler(req, res, body, params, session);
  }
  sendJSON(res, 404, { error: 'Rota não encontrada' });
}

// ---------------------------------------------------------------- estáticos
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return sendJSON(res, 404, { error: 'Não encontrado' });
  fs.readFile(file, (err, buf) => {
    if (err) return sendJSON(res, 404, { error: 'Não encontrado' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

// ---------------------------------------------------------------- boot
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname.startsWith('/api/')) return await handleApi(req, res, u.pathname);
    return serveStatic(req, res, u.pathname);
  } catch (e) {
    console.error('[erro]', e);
    const code = e instanceof HttpError ? e.code : 500;
    const msg = e instanceof HttpError ? e.message : 'Erro interno do servidor';
    if (!res.headersSent) sendJSON(res, code, { error: msg });
  }
});

process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  ┌──────────────────────────────────────────────────┐');
  console.log('  │  ⚡ Painel Gestor VPS                             │');
  console.log(`  │  http://0.0.0.0:${String(PORT).padEnd(31)}│`);
  console.log('  │  Admin:  admin / admin123                         │');
  console.log('  │  Demo:   cliente / 123456                         │');
  console.log('  └──────────────────────────────────────────────────┘');
  console.log('');
});
