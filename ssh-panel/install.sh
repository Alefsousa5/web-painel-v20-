#!/usr/bin/env bash
# =============================================================================
#  ⚡ SSH WEB PANEL — instalador (Ubuntu 20.04 / 22.04 / 24.04)
#
#  Na VPS limpa, basta:
#      chmod +x install.sh
#      sudo ./install.sh
#
#  O instalador:
#    1. Atualiza o Ubuntu (use SKIP_UPGRADE=1 para pular)
#    2. Instala Python 3, venv, pip e curl
#    3. Cria o usuário de sistema "sshpanel"
#    4. Copia o painel para /opt/ssh-panel e cria o venv + dependências
#    5. Cria o banco SQLite e o admin (senha gerada, exibida no final)
#    6. Configura sudoers restrito + serviço systemd
#    7. Inicia o painel e mostra o endereço e as credenciais
#
#  Variáveis opcionais:
#      PORT=8080          porta do painel
#      ADMIN_USER=admin   usuário do painel
#      ADMIN_PASS=...     senha do admin (vazio = gera)
# =============================================================================
set -euo pipefail

c_grn=$'\033[32m'; c_ylw=$'\033[33m'; c_bld=$'\033[1m'; c_rst=$'\033[0m'
info() { echo "${c_bld}==>${c_rst} $*"; }
ok()   { echo "${c_grn}✔${c_rst} $*"; }
warn() { echo "${c_ylw}⚠${c_rst} $*"; }
die()  { echo "✖ $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Rode com sudo: sudo ./install.sh"

APP_DIR="/opt/ssh-panel"
PANEL_USER="sshpanel"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

PORT="${PORT:-8080}"
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-}"

case "$PORT" in ''|*[!0-9]*) die "PORT inválida: $PORT (use 1-65535)" ;; esac
[ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "PORT fora do intervalo"
printf '%s' "$ADMIN_USER" | grep -Eq '^[a-zA-Z0-9._-]{3,32}$' || die "ADMIN_USER inválido"
ADMIN_USER="$(printf '%s' "$ADMIN_USER" | tr '[:upper:]' '[:lower:]')"
[ -n "$ADMIN_PASS" ] || ADMIN_PASS="$(openssl rand -base64 18 | tr -dc 'a-zA-Z0-9' | head -c 16)"
[ "${#ADMIN_PASS}" -ge 6 ] || die "ADMIN_PASS muito curta"

# aviso se a porta já estiver ocupada
if command -v ss >/dev/null 2>&1 && ss -tln 2>/dev/null | grep -q ":$PORT "; then
  warn "A porta $PORT já está em uso. Se não for o painel antigo, instale com outra porta: PORT=8081 sudo ./install.sh"
fi

# ----------------------------- 1. atualização do Ubuntu -----------------------
if [ "${SKIP_UPGRADE:-0}" != "1" ]; then
  info "Atualizando o Ubuntu (pacotes)..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get -y -qq upgrade || warn "Algum pacote falhou no upgrade — continuando a instalação"
else
  warn "Pulando atualização do Ubuntu (SKIP_UPGRADE=1)"
fi

info "Instalando Python 3, venv, pip, curl e sudo..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3 python3-venv python3-pip curl sudo
ok "Dependências instaladas ($(python3 --version))"

# ----------------------------- 2. usuário do painel ----------------------------
if ! id "$PANEL_USER" >/dev/null 2>&1; then
  useradd -r -d "$APP_DIR" -m -s /usr/sbin/nologin "$PANEL_USER"
  ok "Usuário de sistema '$PANEL_USER' criado"
fi

# ----------------------------- 3. arquivos + venv ------------------------------
# em reinstalação, para o serviço antigo antes de sobrescrever os arquivos
systemctl stop ssh-panel 2>/dev/null || true

info "Copiando o painel para $APP_DIR ..."
mkdir -p "$APP_DIR"
cp -r "$SRC_DIR/app.py" "$SRC_DIR/config.py" "$SRC_DIR/requirements.txt" \
      "$SRC_DIR/services" "$SRC_DIR/templates" "$SRC_DIR/static" "$SRC_DIR/systemd" \
      "$APP_DIR/"
[ -f "$SRC_DIR/uninstall.sh" ] && cp "$SRC_DIR/uninstall.sh" "$APP_DIR/"
mkdir -p "$APP_DIR/database"

info "Criando venv e instalando dependências Python..."
python3 -m venv "$APP_DIR/venv"
"$APP_DIR/venv/bin/pip" install --quiet --upgrade pip || warn "pip não atualizou — continuando com a versão instalada"
"$APP_DIR/venv/bin/pip" install --quiet -r "$APP_DIR/requirements.txt"
chown -R "$PANEL_USER:$PANEL_USER" "$APP_DIR"
ok "Painel copiado e dependências instaladas"

# ----------------------------- 4. configuração + admin --------------------------
mkdir -p /etc/ssh-panel
SECRET="$(openssl rand -hex 32)"
cat > /etc/ssh-panel/panel.env <<EOF
SSH_PANEL_PORT=$PORT
SSH_PANEL_SECRET=$SECRET
EOF
chmod 600 /etc/ssh-panel/panel.env

info "Criando o banco SQLite e o administrador..."
sudo -u "$PANEL_USER" env \
  SSH_PANEL_PORT="$PORT" SSH_PANEL_SECRET="$SECRET" \
  SSH_PANEL_ADMIN_USER="$ADMIN_USER" SSH_PANEL_ADMIN_PASS="$ADMIN_PASS" \
  "$APP_DIR/venv/bin/python" -c \
  "import os, sys; sys.path.insert(0, '$APP_DIR')
from services import db; db.init_db()
db.create_admin_if_empty(os.environ['SSH_PANEL_ADMIN_USER'], os.environ['SSH_PANEL_ADMIN_PASS'])
print('banco ok')"
ok "Banco criado em $APP_DIR/database/panel.db"

# ----------------------------- 5. sudoers restrito ------------------------------
info "Configurando sudoers (comandos permitidos ao painel)..."
SUDOERS_TMP="$(mktemp)"
cat > "$SUDOERS_TMP" <<'EOF'
# SSH Web Panel — comandos permitidos para o usuário do painel (criado por install.sh)
sshpanel ALL=(root) NOPASSWD: \
  /usr/sbin/useradd, /usr/sbin/usermod, /usr/sbin/userdel, /usr/sbin/chage, \
  /usr/bin/chpasswd, /usr/bin/getent, /usr/sbin/ss, /usr/bin/tee /etc/security/limits.d/sshpanel-users.conf, \
  /usr/bin/systemctl reboot, /usr/bin/systemctl poweroff, /usr/bin/systemctl halt, \
  /usr/sbin/shutdown -r now, /usr/sbin/shutdown -h now, \
  /usr/sbin/ufw
EOF
visudo -cf "$SUDOERS_TMP" >/dev/null
install -m 440 "$SUDOERS_TMP" /etc/sudoers.d/ssh-panel
rm -f "$SUDOERS_TMP"
ok "sudoers configurado em /etc/sudoers.d/ssh-panel"

# ----------------------------- 6. serviço systemd -------------------------------
info "Instalando o serviço systemd..."
install -m 644 "$APP_DIR/systemd/ssh-panel.service" /etc/systemd/system/ssh-panel.service
systemctl daemon-reload
systemctl enable --now ssh-panel
ok "Serviço ssh-panel ativo (reinicia sozinho se cair)"

# ----------------------------- 7. verificação ------------------------------------
sleep 3
if curl -fsS "http://127.0.0.1:$PORT/login" >/dev/null 2>&1; then
  ok "Painel respondendo em http://127.0.0.1:$PORT"
else
  warn "O painel não respondeu — mostrando os últimos logs:"
  echo "────────────────────────────────────────────────────────"
  systemctl status ssh-panel --no-pager -l 2>&1 | head -15 || true
  echo "────────────────────────────────────────────────────────"
  journalctl -u ssh-panel --no-pager -n 30 2>&1 | tail -30 || true
  echo "────────────────────────────────────────────────────────"
  warn "Causas comuns: porta $PORT já em uso (tente PORT=8081 sudo ./install.sh),
       falha no apt/venv acima, ou firewall do provedor bloqueando a porta."
fi

# IP público para o banner
IP="$(curl -4s --max-time 4 https://api.ipify.org 2>/dev/null || true)"
[ -z "$IP" ] && IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -z "$IP" ] && IP="<ip-da-sua-vps>"

# credenciais em arquivo (só root lê)
CRED_FILE="/root/ssh-panel-credentials"
cat > "$CRED_FILE" <<EOF
# SSH Web Panel — credenciais (gerado em $(date '+%d/%m/%Y %H:%M'))
VPS_IP=$IP
PANEL_URL=http://$IP:$PORT
PANEL_PORT=$PORT
ADMIN_USER=$ADMIN_USER
ADMIN_PASS=$ADMIN_PASS
SYSTEMD=ssh-panel
#   systemctl status ssh-panel
#   journalctl -u ssh-panel -f
EOF
chmod 600 "$CRED_FILE"

# ----------------------------- 8. banner -----------------------------------------
STATUS="ONLINE"
curl -fsS "http://127.0.0.1:$PORT/login" >/dev/null 2>&1 || STATUS="VERIFICAR (journalctl -u ssh-panel)"

echo
echo "================================"
echo "       SSH WEB PANEL"
echo "================================"
echo
echo "Painel instalado com sucesso!"
echo
echo "Acesse:"
echo "http://$IP:$PORT"
echo
echo "Usuário:"
echo "$ADMIN_USER"
echo
echo "Senha:"
echo "$ADMIN_PASS"
echo
echo "Status:"
echo "$STATUS"
echo "================================"
echo
warn "Se o provedor da VPS tiver firewall/security group, libere a porta $PORT (TCP)."
warn "Credenciais também salvas em $CRED_FILE (chmod 600)."
ok "Desinstalar depois: sudo $APP_DIR/uninstall.sh"
