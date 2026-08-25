"""
SSH Web Panel — gerenciamento do sistema
Usuários SSH, sessões, métricas, terminal (whitelist), portas, processos,
energia (reboot/poweroff) e firewall (ufw).

Operações de privilégio usam `sudo -n` com as permissões definidas em
/etc/sudoers.d/ssh-panel (criado pelo install.sh). Sem privilégio, as
funções degradam graciosamente (retornam erro amigável, nunca quebram a UI).
"""
import os
import pwd
import re
import shutil
import socket
import subprocess
import time
from collections import namedtuple

import config
from services import db

Result = namedtuple('Result', 'ok message')


def ok(message=''):
    return Result(True, message)


def err(message):
    return Result(False, message)


USER_RE = re.compile(r'^[a-z_][a-z0-9_-]{0,31}$')

# ------------------------------------------------------------------ execução
def _has_sudo():
    if not config.SUDO:
        return False
    try:
        p = subprocess.run([config.SUDO, '-n', 'true'], capture_output=True, timeout=5)
        return p.returncode == 0
    except Exception:
        return False


PRIVILEGED = _has_sudo()


def _run(cmd, sudo=False, timeout=30, stdin_text=None):
    """Executa um comando; retorna (returncode, stdout, stderr)."""
    full = ([config.SUDO, '-n'] if (sudo and config.SUDO) else []) + cmd
    try:
        p = subprocess.run(
            full, capture_output=True, text=True, timeout=timeout, input=stdin_text
        )
        return p.returncode, p.stdout.strip(), p.stderr.strip()
    except FileNotFoundError:
        return 127, '', f'comando não encontrado: {cmd[0]}'
    except subprocess.TimeoutExpired:
        return 124, '', 'tempo limite excedido'


def priv_required(message='Esta operação requer privilégios. Rode o install.sh na VPS.'):
    if not PRIVILEGED:
        return err(message)
    return None


# ------------------------------------------------------------------ usuários SSH
def user_exists(name):
    try:
        pwd.getpwnam(name)
        return True
    except KeyError:
        return False


def _expire_to_date(raw):
    """Converte o campo de expiração do shadow (dias desde epoch) para AAAA-MM-DD."""
    raw = (raw or '').strip()
    if not raw:
        return ''
    if raw.lstrip('-').isdigit():
        try:
            from datetime import datetime, timedelta
            d = datetime(1970, 1, 1) + timedelta(days=int(raw))
            return d.date().isoformat()
        except (ValueError, OverflowError):
            return ''
    return raw


def _shadow_info():
    """{username: (locked, expire_date)} lido de /etc/shadow (requer sudo)."""
    if not PRIVILEGED:
        return {}
    rc, out, _ = _run(['getent', 'shadow'], sudo=True, timeout=10)
    if rc != 0:
        return {}
    info = {}
    for line in out.splitlines():
        f = line.split(':')
        # /etc/shadow: 0=usuário 1=senha 2=última 3=mín 4=máx 5=aviso
        #              6=inativo 7=expiração (dias epoch) 8=reservado
        if len(f) >= 8:
            locked = f[1].startswith(('!', '*'))
            info[f[0]] = (locked, _expire_to_date(f[7]))
    return info


def list_users():
    """Usuários SSH gerenciáveis (uid >= MIN_UID, shell de login)."""
    users = []
    for entry in pwd.getpwall():
        if entry.pw_uid < config.MIN_UID:
            continue
        if entry.pw_shell in ('/usr/sbin/nologin', '/bin/false', '/sbin/nologin'):
            continue
        users.append({
            'username': entry.pw_name,
            'home': entry.pw_dir,
            'shell': entry.pw_shell,
        })
    users.sort(key=lambda u: u['username'])
    shadow = _shadow_info()
    limits = db.get_all_limits()
    for u in users:
        locked, expire = shadow.get(u['username'], (False, ''))
        u['locked'] = locked
        u['expire'] = expire
        u['limit'] = limits.get(u['username'], 0)
        u['privileged_available'] = PRIVILEGED
    return users


def create_user(name, password, expire=None, shell='/bin/bash', limit=0):
    name = (name or '').strip().lower()
    if not USER_RE.match(name):
        return err('Nome inválido: use 2-32 caracteres (letras minúsculas, números, _ -), começando por letra ou _')
    if user_exists(name):
        return err(f'O usuário "{name}" já existe')
    if shell not in ('/bin/bash', '/bin/sh', '/usr/sbin/nologin', '/bin/false'):
        return err('Shell inválido')
    p = priv_required()
    if p:
        return p
    rc, out, e = _run(['useradd', '-m', '-s', shell, name], sudo=True)
    if rc != 0:
        return err(e or out or f'useradd falhou (código {rc})')
    if password:
        rc, out, e = _run(['chpasswd'], sudo=True, stdin_text=f'{name}:{password}')
        if rc != 0:
            _run(['userdel', name], sudo=True)
            return err(e or out or 'falha ao definir a senha')
    if expire:
        rc, out, e = _run(['usermod', '-e', expire, name], sudo=True)
        if rc != 0:
            return err(e or out or 'falha ao definir a validade')
    if limit and int(limit) > 0:
        set_conn_limit(name, int(limit))
    return ok(f'Usuário "{name}" criado com sucesso')


def _write_limits_file():
    """Reescreve o arquivo de limites a partir do banco (requer sudo)."""
    content = ''.join(f'{u} - maxlogins {v}\n' for u, v in db.get_all_limits().items())
    rc, out, e = _run(['tee', config.LIMITS_FILE], sudo=True, stdin_text=content)
    if rc != 0:
        return err(e or out or 'falha ao gravar o arquivo de limites')
    return ok()


def delete_user(name, remove_home=True):
    name = (name or '').strip().lower()
    if not user_exists(name):
        return err(f'O usuário "{name}" não existe')
    p = priv_required()
    if p:
        return p
    cmd = ['userdel', '-r' if remove_home else '', name] if remove_home else ['userdel', name]
    rc, out, e = _run(cmd, sudo=True)
    if rc != 0:
        return err(e or out or f'userdel falhou (código {rc})')
    db.remove_limit(name)
    _write_limits_file()
    return ok(f'Usuário "{name}" excluído')


def set_password(name, password):
    if not user_exists(name):
        return err(f'O usuário "{name}" não existe')
    if not password or len(password) < 6:
        return err('A senha deve ter no mínimo 6 caracteres')
    p = priv_required()
    if p:
        return p
    rc, out, e = _run(['chpasswd'], sudo=True, stdin_text=f'{name}:{password}')
    if rc != 0:
        return err(e or out or 'falha ao alterar a senha')
    return ok('Senha alterada')


def set_locked(name, locked):
    if not user_exists(name):
        return err(f'O usuário "{name}" não existe')
    p = priv_required()
    if p:
        return p
    flag = '-L' if locked else '-U'
    rc, out, e = _run(['usermod', flag, name], sudo=True)
    if rc != 0:
        return err(e or out or 'falha ao alterar o bloqueio')
    return ok(f'Usuário "{name}" {"bloqueado" if locked else "desbloqueado"}')


def set_expire(name, date):
    """date = 'YYYY-MM-DD' ou '' para remover a validade."""
    if not user_exists(name):
        return err(f'O usuário "{name}" não existe')
    p = priv_required()
    if p:
        return p
    if date:
        if not re.match(r'^\d{4}-\d{2}-\d{2}$', date):
            return err('Data inválida (use AAAA-MM-DD)')
        rc, out, e = _run(['usermod', '-e', date, name], sudo=True)
    else:
        rc, out, e = _run(['chage', '-E', '-1', name], sudo=True)
    if rc != 0:
        return err(e or out or 'falha ao alterar a validade')
    return ok(f'Validade de "{name}" {"definida para " + date if date else "removida"}')


def set_conn_limit(name, limit):
    """Limite de conexões simultâneas (pam_limits / maxlogins)."""
    if not user_exists(name):
        return err(f'O usuário "{name}" não existe')
    limit = int(limit or 0)
    if limit < 0 or limit > 100:
        return err('O limite deve estar entre 0 (sem limite) e 100')
    db.set_limit(name, limit)
    p = priv_required()
    if p:
        return p
    r = _write_limits_file()
    if not r.ok:
        return r
    return ok(f'Limite de conexões de "{name}": {limit if limit else "removido"}')


# ------------------------------------------------------------------ sessões
def active_sessions():
    """Usuários com sessões ativas (w -h)."""
    rc, out, _ = _run(['w', '-h'], timeout=10)
    sessions = []
    if rc == 0:
        for line in out.splitlines():
            parts = line.split(None, 4)
            if len(parts) >= 4:
                sessions.append({
                    'user': parts[0],
                    'tty': parts[1],
                    'from': parts[2],
                    'since': parts[3],
                    'cmd': parts[4] if len(parts) > 4 else '',
                })
    return sessions


def ssh_connections():
    """Conexões TCP estabelecidas na porta SSH."""
    rc, out, _ = _run(['ss', '-tn'], timeout=10)
    conns = []
    if rc == 0:
        port = f':{config.SSH_PORT}'
        for line in out.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 5:
                local, remote = parts[3], parts[4]
                if local.endswith(port) or remote.endswith(port):
                    conns.append({'local': local, 'remote': remote})
    return conns


# ------------------------------------------------------------------ métricas
def _cpu_times():
    with open('/proc/stat') as f:
        parts = f.readline().split()[1:]
    vals = [int(x) for x in parts]
    idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
    return idle, sum(vals)


def cpu_percent(interval=0.3):
    try:
        i1, t1 = _cpu_times()
        time.sleep(interval)
        i2, t2 = _cpu_times()
        dt = t2 - t1
        if dt <= 0:
            return 0.0
        return round(100.0 * (1.0 - (i2 - i1) / dt), 1)
    except Exception:
        return 0.0


def mem_info():
    info = {}
    try:
        with open('/proc/meminfo') as f:
            for line in f:
                key, val = line.split(':', 1)
                info[key.strip()] = int(val.strip().split()[0])  # kB
        total = info.get('MemTotal', 0)
        avail = info.get('MemAvailable', info.get('MemFree', 0))
        used = max(0, total - avail)
        return {
            'total_mb': round(total / 1024),
            'used_mb': round(used / 1024),
            'percent': round(100.0 * used / total, 1) if total else 0.0,
        }
    except Exception:
        return {'total_mb': 0, 'used_mb': 0, 'percent': 0.0}


def disk_info():
    try:
        du = shutil.disk_usage('/')
        return {
            'total_gb': round(du.total / 1024 ** 3, 1),
            'used_gb': round(du.used / 1024 ** 3, 1),
            'percent': round(100.0 * du.used / du.total, 1),
        }
    except Exception:
        return {'total_gb': 0, 'used_gb': 0, 'percent': 0.0}


def uptime_str():
    try:
        with open('/proc/uptime') as f:
            secs = int(float(f.read().split()[0]))
        d, r = divmod(secs, 86400)
        h, r = divmod(r, 3600)
        m, _ = divmod(r, 60)
        parts = []
        if d:
            parts.append(f'{d}d')
        parts.append(f'{h}h {m}min')
        return ' '.join(parts)
    except Exception:
        return '—'


def loadavg():
    try:
        with open('/proc/loadavg') as f:
            l1, l5, l15, _ = f.read().split()[:4]
        return {'1': l1, '5': l5, '15': l15}
    except Exception:
        return {'1': '—', '5': '—', '15': '—'}


def local_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('8.8.8.8', 80))
        return s.getsockname()[0]
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return '127.0.0.1'
    finally:
        s.close()


_pub_ip_cache = {'ip': None, 'ts': 0}


def public_ip(timeout=4):
    if _pub_ip_cache['ip'] and time.time() - _pub_ip_cache['ts'] < 60:
        return _pub_ip_cache['ip']
    try:
        p = subprocess.run(
            ['curl', '-4s', '--max-time', str(timeout), 'https://api.ipify.org'],
            capture_output=True, text=True, timeout=timeout + 2,
        )
        ip = p.stdout.strip()
        if re.match(r'^\d+\.\d+\.\d+\.\d+$', ip):
            _pub_ip_cache.update(ip=ip, ts=time.time())
            return ip
    except Exception:
        pass
    return None


def os_info():
    pretty = ''
    try:
        with open('/etc/os-release') as f:
            for line in f:
                if line.startswith('PRETTY_NAME='):
                    pretty = line.split('=', 1)[1].strip().strip('"')
                    break
    except Exception:
        pass
    return {
        'hostname': socket.gethostname(),
        'os': pretty,
        'kernel': __import__('platform').release(),
        'cpus': os.cpu_count() or 0,
        'local_ip': local_ip(),
        'public_ip': public_ip(),
    }


def sshd_listening():
    """True se o sshd está escutando na porta SSH."""
    rc, out, _ = _run(['ss', '-tln'], timeout=10)
    if rc != 0:
        return True  # sem forma de verificar; assume online
    port = f':{config.SSH_PORT}'
    return any(port in line.split() for line in out.splitlines()[1:])


# ------------------------------------------------------------------ VPS
def system_info():
    return {
        **os_info(),
        'uptime': uptime_str(),
        'cpu': cpu_percent(),
        'mem': mem_info(),
        'disk': disk_info(),
        'loadavg': loadavg(),
    }


def ports_in_use():
    rc, out, _ = _run(['ss', '-tulpn'], sudo=PRIVILEGED, timeout=15)
    if rc != 0:
        return [], (out or 'sem permissão para listar portas')
    ports = []
    for line in out.splitlines()[1:]:
        # ss: Netid State Recv-Q Send-Q Local Peer Process
        parts = line.split()
        if len(parts) >= 5:
            ports.append({
                'proto': parts[0],
                'state': parts[1],
                'local': parts[4],
                'peer': parts[5] if len(parts) > 5 else '',
                'process': parts[6] if len(parts) > 6 else '',
            })
    return ports, None


def processes(limit=30):
    rc, out, _ = _run(['ps', 'aux', '--sort=-%cpu'], sudo=PRIVILEGED, timeout=15)
    if rc != 0:
        return []
    procs = []
    for line in out.splitlines()[1:limit + 1]:
        parts = line.split(None, 10)
        if len(parts) >= 11:
            procs.append({
                'user': parts[0], 'pid': parts[1], 'cpu': parts[2], 'mem': parts[3],
                'command': parts[10],
            })
    return procs


def reboot_server():
    p = priv_required()
    if p:
        return p
    try:
        subprocess.Popen([config.SUDO, '-n', 'systemctl', 'reboot'], start_new_session=True)
        return ok('Reinício iniciado — o servidor sairá do ar em instantes')
    except Exception as e:
        return err(str(e))


def poweroff_server():
    p = priv_required()
    if p:
        return p
    try:
        subprocess.Popen([config.SUDO, '-n', 'systemctl', 'poweroff'], start_new_session=True)
        return ok('Desligamento iniciado — o servidor sairá do ar em instantes')
    except Exception as e:
        return err(str(e))


# ------------------------------------------------------------------ firewall (ufw)
def ufw_status():
    rc, out, e = _run(['ufw', 'status', 'verbose'], sudo=PRIVILEGED, timeout=15)
    if rc != 0:
        return (e or out or 'ufw indisponível'), False
    active = 'Status: active' in out
    return out, active


def ufw_enable():
    p = priv_required()
    if p:
        return p
    rc, out, e = _run(['ufw', '--force', 'enable'], sudo=True, timeout=30)
    if rc != 0:
        return err(e or out or 'falha ao habilitar o ufw')
    return ok('Firewall (ufw) habilitado')


def ufw_allow(port):
    port = int(port)
    if not 1 <= port <= 65535:
        return err('Porta inválida')
    p = priv_required()
    if p:
        return p
    rc, out, e = _run(['ufw', 'allow', f'{port}/tcp'], sudo=True, timeout=15)
    if rc != 0:
        return err(e or out or 'falha ao liberar a porta')
    return ok(f'Porta {port}/tcp liberada')


# ------------------------------------------------------------------ terminal
def validate_command(cmd):
    """Retorna (True, descricao) se o comando está na whitelist, senão (False, motivo)."""
    cmd = (cmd or '').strip()
    if not cmd:
        return False, 'Informe um comando'
    if len(cmd) > 300:
        return False, 'Comando muito longo'
    for pattern, label in config.ALLOWED_COMMANDS:
        if re.fullmatch(pattern, cmd, flags=re.IGNORECASE):
            return True, label
    return False, 'Comando não permitido (veja a lista de comandos liberados abaixo)'
