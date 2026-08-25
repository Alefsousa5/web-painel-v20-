"""
SSH Web Panel — camada de banco de dados (SQLite)
Admins do painel, registro de auditoria e limites de conexões por usuário SSH.
"""
import os
import sqlite3
import time

from werkzeug.security import check_password_hash, generate_password_hash

import config


def get_conn():
    os.makedirs(os.path.dirname(config.DATABASE_PATH), exist_ok=True)
    conn = sqlite3.connect(config.DATABASE_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    return conn


def init_db():
    conn = get_conn()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS admins (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            username      TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            criado_em     TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS audit (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            admin     TEXT NOT NULL,
            action    TEXT NOT NULL,
            detail    TEXT,
            ip        TEXT,
            criado_em TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS ssh_limits (
            username  TEXT PRIMARY KEY,
            maxlogins INTEGER NOT NULL
        );
        """
    )
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- admins
def get_admins():
    conn = get_conn()
    rows = conn.execute('SELECT id, username FROM admins').fetchall()
    conn.close()
    return rows


def create_admin_if_empty(username, password):
    """Cria o admin somente se nenhum existir (primeira instalação/dev)."""
    conn = get_conn()
    n = conn.execute('SELECT COUNT(*) AS n FROM admins').fetchone()['n']
    if n == 0:
        conn.execute(
            'INSERT INTO admins (username, password_hash) VALUES (?, ?)',
            (username, generate_password_hash(password)),
        )
        conn.commit()
    conn.close()


def create_admin(username, password):
    conn = get_conn()
    try:
        conn.execute(
            'INSERT INTO admins (username, password_hash) VALUES (?, ?)',
            (username, generate_password_hash(password)),
        )
        conn.commit()
        return True
    except sqlite3.IntegrityError:
        return False
    finally:
        conn.close()


def verify_admin(username, password):
    conn = get_conn()
    row = conn.execute('SELECT password_hash FROM admins WHERE username = ?', (username,)).fetchone()
    conn.close()
    return bool(row) and check_password_hash(row['password_hash'], password)


def change_admin_password(username, new_password):
    conn = get_conn()
    cur = conn.execute(
        'UPDATE admins SET password_hash = ? WHERE username = ?',
        (generate_password_hash(new_password), username),
    )
    conn.commit()
    changed = cur.rowcount > 0
    conn.close()
    return changed


# ---------------------------------------------------------------- auditoria
def log_audit(admin, action, detail=None, ip=None):
    conn = get_conn()
    conn.execute(
        'INSERT INTO audit (admin, action, detail, ip) VALUES (?, ?, ?, ?)',
        (admin, action, detail, ip),
    )
    conn.commit()
    conn.close()


def get_audit(limit=100):
    conn = get_conn()
    rows = conn.execute(
        'SELECT * FROM audit ORDER BY id DESC LIMIT ?', (limit,)
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- limites de conexão
def set_limit(username, maxlogins):
    conn = get_conn()
    if maxlogins and maxlogins > 0:
        conn.execute(
            'INSERT INTO ssh_limits (username, maxlogins) VALUES (?, ?) '
            'ON CONFLICT(username) DO UPDATE SET maxlogins = excluded.maxlogins',
            (username, maxlogins),
        )
    else:
        conn.execute('DELETE FROM ssh_limits WHERE username = ?', (username,))
    conn.commit()
    conn.close()


def get_limit(username):
    conn = get_conn()
    row = conn.execute('SELECT maxlogins FROM ssh_limits WHERE username = ?', (username,)).fetchone()
    conn.close()
    return row['maxlogins'] if row else 0


def get_all_limits():
    conn = get_conn()
    rows = conn.execute('SELECT username, maxlogins FROM ssh_limits').fetchall()
    conn.close()
    return {r['username']: r['maxlogins'] for r in rows}


def remove_limit(username):
    conn = get_conn()
    conn.execute('DELETE FROM ssh_limits WHERE username = ?', (username,))
    conn.commit()
    conn.close()
