'use strict';
/**
 * Camada de persistência — SQLite embutido do Node (node:sqlite).
 * O arquivo do banco fica em data/panel.db (criado automaticamente).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'panel.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user',
    data          TEXT,               -- data de expiração (YYYY-MM-DD); NULL = permanente
    limite        INTEGER NOT NULL DEFAULT 1,  -- limite de VPS do usuário
    ativo         INTEGER NOT NULL DEFAULT 1,
    criado_em     TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS servers (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    nome      TEXT NOT NULL UNIQUE,
    ip        TEXT NOT NULL,
    porta     INTEGER NOT NULL,
    root      TEXT NOT NULL,
    senha     TEXT NOT NULL,
    status    TEXT NOT NULL DEFAULT 'online',
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS vps (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    nome      TEXT NOT NULL UNIQUE,
    user_id   INTEGER NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE RESTRICT,
    ip        TEXT NOT NULL,
    porta     INTEGER NOT NULL,
    root      TEXT NOT NULL,
    senha     TEXT NOT NULL,
    status    TEXT NOT NULL DEFAULT 'desligado',
    cpu       INTEGER NOT NULL DEFAULT 1,
    ram_gb    INTEGER NOT NULL DEFAULT 2,
    disco_gb  INTEGER NOT NULL DEFAULT 20,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token     TEXT PRIMARY KEY,
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expira_em TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    username  TEXT NOT NULL,
    acao      TEXT NOT NULL,
    detalhe   TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Normaliza VPS presas em estado transitório (ex.: processo reiniciou no meio de uma ação)
db.prepare(`UPDATE vps SET status = 'desligado' WHERE status IN ('iniciando','parando')`).run();
db.prepare(`UPDATE vps SET status = 'ligado' WHERE status = 'reiniciando'`).run();

// ------------------------- Seed (somente na primeira execução) -------------------------
function daysFromNow(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
if (Number(n) === 0) {
  const { hash } = require('./auth');
  const genPass = () => crypto.randomBytes(9).toString('base64url');

  db.prepare("INSERT INTO settings (key, value) VALUES ('title', 'Painel Gestor VPS')").run();
  db.prepare("INSERT INTO users (username, password_hash, role, data, limite, ativo) VALUES (?,?,?,?,?,?)")
    .run('admin', hash('admin123'), 'admin', null, 0, 1);
  db.prepare('INSERT INTO servers (nome, ip, porta, root, senha, status) VALUES (?,?,?,?,?,?)')
    .run('Servidor Principal', '192.168.10.10', 22, 'root', 'S3rv!d0r#1', 'online');
  db.prepare('INSERT INTO servers (nome, ip, porta, root, senha, status) VALUES (?,?,?,?,?,?)')
    .run('Servidor Backup', '192.168.10.20', 22, 'root', 'B4ckup#2', 'online');
  db.prepare("INSERT INTO users (username, password_hash, role, data, limite, ativo) VALUES (?,?,?,?,?,?)")
    .run('cliente', hash('123456'), 'user', daysFromNow(30), 3, 1);

  const uid = db.prepare("SELECT id FROM users WHERE username = 'cliente'").get().id;
  db.prepare(`INSERT INTO vps (nome, user_id, server_id, ip, porta, root, senha, status, cpu, ram_gb, disco_gb)
              VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('vps-alfa', uid, 1, '10.10.0.2', 2201, 'root', genPass(), 'ligado', 2, 4, 40);
  db.prepare(`INSERT INTO vps (nome, user_id, server_id, ip, porta, root, senha, status, cpu, ram_gb, disco_gb)
              VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('vps-beta', uid, 2, '10.10.0.5', 2202, 'root', genPass(), 'desligado', 1, 2, 20);

  db.prepare('INSERT INTO activity (username, acao, detalhe) VALUES (?,?,?)')
    .run('system', 'seed', 'Base de dados inicial criada com dados de demonstração');
  console.log('[db] Banco criado com dados de demonstração (admin/admin123, cliente/123456)');
}

module.exports = db;
