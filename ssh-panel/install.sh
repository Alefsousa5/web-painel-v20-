#!/usr/bin/env bash
# =============================================================================
#  ⚡ SSH WEB PANEL — instalador (Ubuntu 20.04 / 22.04 / 24.04)
#
#  Na VPS, com a pasta ssh-panel/ COMPLETA no disco:
#      cd ssh-panel
#      chmod +x install.sh
#      sudo ./install.sh
#
#  O que ele faz:
#    1. Verifica pré-requisitos (root, arquivos do painel, systemd)
#    2. Atualiza o Ubuntu (SKIP_UPGRADE=1 pula) e instala as dependências
#    3. Cria o usuário de sistema "sshpanel"
#    4. Copia o painel para /opt/ssh-panel (venv + dependências Python)
#    5. Cria o banco SQLite e o admin (senha gerada, exibida no final)
#    6. Configura sudoers restrito + serviço systemd
#    7. Libera a porta no ufw (se ativo) — SSH + painel
#    8. Inicia o painel, verifica, e mostra endereço + credenciais
#       (se algo falhar, imprime os logs na hora)
#
#  Variáveis opcionais:
#      PORT=8080          porta do painel (use outra se 8080 estiver ocupada)
#      ADMIN_USER=admin   usuário do painel
#      ADMIN_PASS=...     senha do admin (vazio = gera uma forte)
# =============================================================================
set -euo pipefail

c_grn=$'\033[32m'; c_ylw=$'\033[33m'; c_red=$'\033[31m'; c_bld=$'\033[1m'; c_rst=$'\033[0m'
info() { echo "${c_bld}==>${c_rst} $*"; }
ok()   { echo "${c_grn}✔${c_rst} $*"; }
warn() { echo "${c_ylw}⚠${c_rst} $*"; }
die()  { echo "${c_red}✖ $*${c_rst}" >&2; exit 1; }

# ----------------------------- 0. pré-requisitos ------------------------------
[ "$(id -u)" = 0 ] || die "Rode com sudo:  sudo ./install.sh"

APP_DIR="/opt/ssh-panel"
PANEL_USER="sshpanel"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# todos os arquivos do painel precisam estar junto do script
for f in app.py config.py requirements.txt services templates static systemd; do
  [ -e "$SRC_DIR/$f" ] || die "Falta '$f' em $SRC_DIR.
Copie a pasta ssh-panel/ COMPLETA para a VPS antes de instalar (o install.sh
precisa dos arquivos do painel: app.py, services/, templates/, static/, systemd/)."
done

[ -d /run/systemd/system ] || die "systemd não detectado — este instalador é para VPS Ubuntu com systemd."

PORT="${PORT:-8080}"
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-}"

case "$PORT" in ''|*[!0-9]*) die "PORT inválida: $PORT (use 1-65535)" ;; esac
[ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "PORT fora do intervalo (1-65535)"
printf '%s' "$ADMIN_USER" | grep -Eq '^[a-zA-Z0-9._-]{3,32}$' || die "ADMIN_USER inválido (3-32 caracteres)"
ADMIN_USER="$(printf '%s' "$ADMIN_USER" | tr '[:upper:]' '[:lower:]')"
[ -n "$ADMIN_PASS" ] || ADMIN_PASS="$(openssl rand -base64 18 | tr -dc 'a-zA-Z0-9' | head -c 16)"
[ "${#ADMIN_PASS}" -ge 6 ] || die "ADMIN_PASS muito curta (mínimo 6)"

if command -v ss >/dev/null 2>&1 && ss -tln 2>/dev/null | grep -q ":$PORT "; then
  warn "A porta $PORT JÁ ESTÁ EM USO. O painel não vai conseguir subir nela.
Dica: instale com outra porta -> PORT=8081 sudo ./install.sh"
fi

# ----------------------------- 1. dependências --------------------------------
export DEBIAN_FRONTEND=noninteractive

if [ "${SKIP_UPGRADE:-0}" != "1" ]; then
  info "Atualizando o Ubuntu (pacotes)..."
  apt-get update -qq || warn "apt update falhou — tentando continuar com as fontes atuais"
  apt-get -y -qq upgrade || warn "Algum pacote falhou no upgrade — continuando a instalação"
else
  warn "Pulando atualização do Ubuntu (SKIP_UPGRADE=1)"
fi

info "Instalando Python 3, venv, pip, curl e sudo..."
apt-get update -qq || true
apt-get install -y -qq python3 python3-venv python3-pip curl sudo \
  || die "Falha ao instalar pacotes com apt. Verifique a conexão da VPS e as fontes apt."
# ufw é opcional (só a seção de firewall do painel usa) — não derruba a instalação
apt-get install -y -qq ufw 2>/dev/null || warn "ufw não disponível — a seção de firewall do painel ficará indisponível"
ok "Dependências instaladas ($(python3 --version 2>&1))"

# ----------------------------- 2. usuário do painel ----------------------------
if ! id "$PANEL_USER" >/dev/null 2>&1; then
  useradd -r -d "$APP_DIR" -m -s /usr/sbin/nologin "$PANEL_USER"
  ok "Usuário de sistema '$PANEL_USER' criado"
else
  ok "Usuário '$PANEL_USER' já existe"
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

info "Criando venv e instalando o Flask..."
python3 -m venv "$APP_DIR/venv"
"$APP_DIR/venv/bin/pip" install --quiet --upgrade pip || warn "pip não atualizou — continuando com a versão instalada"
"$APP_DIR/venv/bin/pip" install --quiet -r "$APP_DIR/requirements.txt" \
  || die "Falha ao instalar o Flask no venv. Verifique se a VPS tem acesso à internet (PyPI)."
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
visudo -cf "$SUDOERS_TMP" >/dev/null || die "Sudoers inválido — instalação abortada"
install -m 440 "$SUDOERS_TMP" /etc/sudoers.d/ssh-panel
rm -f "$SUDOERS_TMP"
ok "sudoers configurado em /etc/sudoers.d/ssh-panel"

# ----------------------------- 6. serviço systemd -------------------------------
info "Instalando o serviço systemd..."
install -m 644 "$APP_DIR/systemd/ssh-panel.service" /etc/systemd/system/ssh-panel.service
systemctl daemon-reload
systemctl enable ssh-panel >/dev/null
# start tolerante: se falhar, o diagnóstico da seção 7 mostra o motivo
systemctl start ssh-panel || warn "O serviço não iniciou de primeira — veja o diagnóstico abaixo"
ok "Serviço ssh-panel habilitado (reinicia sozinho se cair)"

# ----------------------------- 7. firewall local (ufw) --------------------------
if ufw status 2>/dev/null | grep -q "Status: active"; then
  info "ufw ativo — liberando SSH e a porta do painel..."
  ufw allow 22/tcp >/dev/null 2>&1 || true
  ufw allow "$PORT/tcp" >/dev/null 2>&1 || true
  ok "Portas liberadas no ufw (22 e $PORT)"
else
  info "ufw inativo (ou ausente) — nenhum firewall local a liberar"
fi

# ----------------------------- 8. verificação -----------------------------------
sleep 3
PANEL_OK=0
if curl -fsS "http://127.0.0.1:$PORT/login" >/dev/null 2>&1; then
  ok "Painel respondendo em http://127.0.0.1:$PORT"
  PANEL_OK=1
else
  warn "O painel NÃO respondeu na porta $PORT — últimos logs:"
  echo "────────────────────────────────────────────────────────────"
  systemctl status ssh-panel --no-pager -l 2>&1 | head -15
  echo "────────────────────────────────────────────────────────────"
  journalctl -u ssh-panel --no-pager -n 30 2>&1 | tail -30
  echo "────────────────────────────────────────────────────────────"
  warn "Causas mais comuns:
  • porta $PORT já em uso  -> PORT=8081 sudo ./install.sh
  • 'Address already in use', 'ModuleNotFoundError', 'Permission denied' nos logs acima"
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

# ----------------------------- 9. banner ----------------------------------------
STATUS="ONLINE"
[ "$PANEL_OK" = 1 ] || STATUS="PROBLEMA — veja os logs acima (journalctl -u ssh-panel)"

echo
echo "================================"
echo "       SSH WEB PANEL"
echo "================================"
echo
[ "$PANEL_OK" = 1 ] && echo "Painel instalado com sucesso!" || echo "Instalação concluída COM AVISOS (veja os logs acima)."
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
warn "Se não abrir no navegador: libere a porta $PORT (TCP) no firewall/security group
do provedor da VPS (AWS, GCP, DigitalOcean, Hostinger...). Dica: teste da própria VPS:
  curl -I http://$IP:$PORT"
warn "Credenciais também salvas em $CRED_FILE (chmod 600)."
ok "Desinstalar depois: sudo $APP_DIR/uninstall.sh"
