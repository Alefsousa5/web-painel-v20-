#!/usr/bin/env python3
"""
SSH Web Panel — aplicação Flask
"""
import functools
import os
import secrets
import string
import subprocess
import tempfile
import time
from datetime import timedelta

from flask import (
    Flask, Response, abort, flash, jsonify, redirect, render_template,
    request, session, url_for,
)
from markupsafe import Markup

import config
from services import db, ssh_manager

app = Flask(__name__)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE='Lax',
    PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
)

# ------------------------------------------------------------------ secret
def _load_secret():
    s = os.environ.get('SSH_PANEL_SECRET')
    if s:
        return s
    f = os.path.join(os.path.dirname(config.DATABASE_PATH), 'secret.key')
    try:
        if os.path.exists(f):
            with open(f) as fh:
                s = fh.read().strip()
                if s:
                    return s
        s = secrets.token_hex(32)
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, 'w') as fh:
            fh.write(s)
        os.chmod(f, 0o600)
        return s
    except OSError:
        return s


app.secret_key = _load_secret()

# ------------------------------------------------------------------ boot
def _gen_password(n=14):
    rng = secrets.SystemRandom()
    chars = string.ascii_letters + string.digits + '#@!%&'
    return ''.join(rng.choice(chars) for _ in range(n))


def ensure_admin():
    db.init_db()
    if not db.get_admins():
        user = os.environ.get('SSH_PANEL_ADMIN_USER', 'admin')
        pwd = os.environ.get('SSH_PANEL_ADMIN_PASS') or _gen_password()
        db.create_admin_if_empty(user, pwd)
        print(f'[ssh-panel] Admin criado automaticamente: {user} / {pwd}')


ensure_admin()

# ------------------------------------------------------------------ segurança
_login_attempts = {}


def _throttle(ip):
    now = time.time()
    t = _login_attempts.get(ip, {'count': 0, 'until': 0})
    if now < t['until']:
        return False
    t['count'] += 1
    if t['count'] >= 8:
        t['until'] = now + 60
        t['count'] = 0
    _login_attempts[ip] = t
    return True


def csrf_token():
    if 'csrf' not in session:
        session['csrf'] = secrets.token_hex(16)
    return session['csrf']


app.jinja_env.globals['csrf_field'] = lambda: Markup(
    f'<input type="hidden" name="csrf" value="{csrf_token()}">'
)


def csrf_check(f):
    @functools.wraps(f)
    def wrapper(*args, **kwargs):
        if request.form.get('csrf') != session.get('csrf'):
            abort(400, description='Token CSRF inválido')
        return f(*args, **kwargs)
    return wrapper


def login_required(f):
    @functools.wraps(f)
    def wrapper(*args, **kwargs):
        if not session.get('admin'):
            return redirect(url_for('login'))
        return f(*args, **kwargs)
    return wrapper


def audit(action, detail=None):
    db.log_audit(
        session.get('admin', '?'), action, detail,
        request.headers.get('X-Forwarded-For', request.remote_addr),
    )


# ------------------------------------------------------------------ rotas: auth
@app.route('/')
def index():
    return redirect(url_for('dashboard'))


@app.route('/login', methods=['GET', 'POST'])
def login():
    if session.get('admin'):
        return redirect(url_for('dashboard'))
    error = None
    if request.method == 'POST':
        ip = request.headers.get('X-Forwarded-For', request.remote_addr)
        if not _throttle(ip):
            error = 'Muitas tentativas. Aguarde 1 minuto.'
        else:
            user = (request.form.get('username') or '').strip()
            pwd = request.form.get('password') or ''
            if db.verify_admin(user, pwd):
                session.permanent = True
                session['admin'] = user
                _login_attempts.pop(ip, None)
                db.log_audit(user, 'login', 'Entrou no painel', ip)
                return redirect(url_for('dashboard'))
            error = 'Usuário ou senha inválidos'
    return render_template('login.html', error=error)


@app.route('/logout', methods=['POST'])
@csrf_check
def logout():
    admin = session.get('admin')
    session.clear()
    if admin:
        db.log_audit(admin, 'logout', 'Saiu do painel', request.remote_addr)
    return redirect(url_for('login'))


# ------------------------------------------------------------------ dashboard
@app.route('/dashboard')
@login_required
def dashboard():
    sessions = ssh_manager.active_sessions()
    conns = ssh_manager.ssh_connections()
    recent = db.get_audit(limit=8)
    return render_template(
        'dashboard.html',
        sessions=sessions,
        ssh_conns=conns,
        recent=recent,
        ssh_port=config.SSH_PORT,
        port=config.PORT,
        privileged=ssh_manager.PRIVILEGED,
    )


@app.route('/api/metrics')
@login_required
def api_metrics():
    return jsonify({
        'online': ssh_manager.sshd_listening(),
        'cpu': ssh_manager.cpu_percent(0.25),
        'mem': ssh_manager.mem_info(),
        'disk': ssh_manager.disk_info(),
        'uptime': ssh_manager.uptime_str(),
        'loadavg': ssh_manager.loadavg(),
        'os': ssh_manager.os_info(),
        'sessions': ssh_manager.active_sessions(),
        'ssh_conns': ssh_manager.ssh_connections(),
        'privileged': ssh_manager.PRIVILEGED,
    })


# ------------------------------------------------------------------ usuários SSH
@app.route('/users')
@login_required
def users():
    user_list = ssh_manager.list_users()
    active = {s['user'] for s in ssh_manager.active_sessions()}
    return render_template('users.html', users=user_list, active=active)


@app.route('/user-create')
@login_required
def user_create():
    return render_template('user_create.html')


@app.route('/users', methods=['POST'])
@csrf_check
@login_required
def user_create_post():
    name = request.form.get('username', '')
    pwd = request.form.get('password') or ''
    if not pwd:
        pwd = _gen_password(16)
    expire = request.form.get('expire') or None
    shell = request.form.get('shell') or '/bin/bash'
    limit = int(request.form.get('limit') or 0)
    result = ssh_manager.create_user(name, pwd, expire=expire, shell=shell, limit=limit)
    audit('usuario.criar', f'{name} ({shell}, limite {limit})')
    flash(result.message, 'ok' if result.ok else 'error')
    if result.ok and pwd:
        flash(f'Senha gerada/definida para {name}: {pwd}', 'warn')
    return redirect(url_for('users'))


@app.route('/users/<name>/edit')
@login_required
def user_edit(name):
    user = next((u for u in ssh_manager.list_users() if u['username'] == name), None)
    if not user:
        abort(404)
    return render_template('user_edit.html', user=user)


@app.route('/users/<name>/update', methods=['POST'])
@csrf_check
@login_required
def user_update(name):
    actions = []
    pwd = request.form.get('password') or ''
    if pwd:
        r = ssh_manager.set_password(name, pwd)
        flash(r.message, 'ok' if r.ok else 'error')
        actions.append('senha')
    expire = request.form.get('expire') or ''
    r = ssh_manager.set_expire(name, expire)
    flash(r.message, 'ok' if r.ok else 'error')
    actions.append('validade')
    limit = int(request.form.get('limit') or 0)
    r = ssh_manager.set_conn_limit(name, limit)
    flash(r.message, 'ok' if r.ok else 'error')
    actions.append('limite')
    if actions:
        audit('usuario.editar', f'{name}: {", ".join(actions)}')
    return redirect(url_for('user_edit', name=name))


def _user_action(action):
    def wrapper(name):
        form = request.form
        locked = form.get('value') == '1'
        if action == 'lock':
            r = ssh_manager.set_locked(name, True)
        elif action == 'unlock':
            r = ssh_manager.set_locked(name, False)
        else:
            r = ssh_manager.delete_user(name, remove_home=form.get('remove_home') == '1')
        audit(f'usuario.{action}', name)
        flash(r.message, 'ok' if r.ok else 'error')
        return redirect(url_for('users'))
    return wrapper


app.add_url_rule('/users/<name>/lock', 'user_lock', _user_action('lock'), methods=['POST'])
app.add_url_rule('/users/<name>/unlock', 'user_unlock', _user_action('unlock'), methods=['POST'])
app.add_url_rule('/users/<name>/delete', 'user_delete', _user_action('delete'), methods=['POST'])


# ------------------------------------------------------------------ terminal
@app.route('/terminal')
@login_required
def terminal():
    allowed = [label for _, label in config.ALLOWED_COMMANDS]
    return render_template('terminal.html', allowed=allowed)


@app.route('/terminal/stream')
@login_required
def terminal_stream():
    cmd = request.args.get('cmd', '').strip()
    valid, label = ssh_manager.validate_command(cmd)
    if not valid:
        def denied():
            yield f'data: [erro] {label}\n\n'
            yield 'data: [exit 1]\n\n'
        return Response(denied(), mimetype='text/event-stream')

    audit('terminal.cmd', f'{cmd} ({label})')

    def gen():
        try:
            p = subprocess.Popen(
                cmd, shell=True,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, cwd=tempfile.gettempdir(),
                start_new_session=True,
            )
            yield f'data: ── {label} ──\n\n'
            for line in p.stdout:
                yield f'data: {line.rstrip()}\n\n'
            p.wait(timeout=35)
            yield f'data: [exit {p.returncode}]\n\n'
        except Exception as e:  # noqa: BLE001
            yield f'data: [erro] {e}\n\ndata: [exit 1]\n\n'

    return Response(
        gen(), mimetype='text/event-stream',
        headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'},
    )


# ------------------------------------------------------------------ VPS
@app.route('/vps')
@login_required
def vps():
    info = ssh_manager.system_info()
    ports, ports_err = ssh_manager.ports_in_use()
    procs = ssh_manager.processes(limit=30)
    return render_template(
        'vps.html', info=info, ports=ports, ports_err=ports_err,
        procs=procs, port=config.PORT,
    )


@app.route('/vps/reboot', methods=['POST'])
@csrf_check
@login_required
def vps_reboot():
    r = ssh_manager.reboot_server()
    audit('vps.reboot', None)
    flash(r.message, 'warn' if r.ok else 'error')
    return redirect(url_for('vps'))


@app.route('/vps/poweroff', methods=['POST'])
@csrf_check
@login_required
def vps_poweroff():
    r = ssh_manager.poweroff_server()
    audit('vps.poweroff', None)
    flash(r.message, 'warn' if r.ok else 'error')
    return redirect(url_for('vps'))


# ------------------------------------------------------------------ segurança / config
@app.route('/settings')
@login_required
def settings():
    fw_text, fw_active = ssh_manager.ufw_status()
    recent = db.get_audit(limit=50)
    return render_template(
        'settings.html', fw_text=fw_text, fw_active=fw_active,
        recent=recent, port=config.PORT, ssh_port=config.SSH_PORT,
    )


@app.route('/settings/password', methods=['POST'])
@csrf_check
@login_required
def settings_password():
    current = request.form.get('current_password') or ''
    new = request.form.get('new_password') or ''
    confirm = request.form.get('confirm') or ''
    if not db.verify_admin(session['admin'], current):
        flash('Senha atual incorreta', 'error')
    elif len(new) < 6:
        flash('Nova senha: mínimo de 6 caracteres', 'error')
    elif new != confirm:
        flash('A confirmação não confere', 'error')
    else:
        db.change_admin_password(session['admin'], new)
        audit('senha.alterar', None)
        flash('Senha do administrador alterada', 'ok')
    return redirect(url_for('settings'))


@app.route('/settings/firewall', methods=['POST'])
@csrf_check
@login_required
def settings_firewall():
    action = request.form.get('action')
    if action == 'enable':
        r = ssh_manager.ufw_enable()
    elif action == 'allow_ssh':
        r = ssh_manager.ufw_allow(config.SSH_PORT)
    elif action == 'allow_panel':
        r = ssh_manager.ufw_allow(config.PORT)
    else:
        abort(400)
    audit(f'firewall.{action}', None)
    flash(r.message, 'ok' if r.ok else 'error')
    return redirect(url_for('settings'))


# ------------------------------------------------------------------ erros
@app.errorhandler(404)
def not_found(_e):
    if request.path.startswith('/api/'):
        return jsonify(error='Não encontrado'), 404
    return render_template('login.html', error='Página não encontrada'), 404


@app.errorhandler(500)
def server_error(_e):
    return render_template('login.html', error='Erro interno do servidor'), 500


if __name__ == '__main__':
    if os.geteuid() == 0:
        print('[ssh-panel] AVISO: rodando como root — em produção use o serviço systemd (usuário não-root).')
    print(f'[ssh-panel] Iniciando em http://{config.HOST}:{config.PORT}')
    app.run(host=config.HOST, port=config.PORT, threaded=True)
