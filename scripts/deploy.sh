#!/usr/bin/env bash
# =============================================================================
#  ⚡ Painel Gestor VPS — deploy remoto (da sua máquina → VPS)
#
#  Uso:
#    1) cp scripts/credentials.env.example scripts/credentials.env
#    2) edite o scripts/credentials.env com as credenciais da VPS
#       (o arquivo já é lido automaticamente por este script)
#    3) bash scripts/deploy.sh
#
#  Credenciais (env ou interativo):
#    VPS_IP      IP da VPS (obrigatório)
#    VPS_PORT    porta SSH          (padrão: 22)
#    VPS_USER    usuário SSH        (padrão: root)
#    VPS_PASS    senha do root/SSH  (ou use VPS_KEY)
#    VPS_KEY     caminho da chave SSH (recomendado, evita senha)
#    PANEL_PORT  porta do painel    (padrão: 3000)
#    ADMIN_USER  admin do painel    (padrão: admin)
#    ADMIN_PASS  senha do admin     (vazio = gera uma forte)
#
#  O deploy envia os arquivos e executa scripts/setup-vps.sh na VPS, que
#  instala Node 22, o serviço systemd e mostra todas as credenciais.
#  Rode de novo a qualquer momento para ATUALIZAR o painel na VPS.
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_SRC="/root/painel-src"

c_red=$'\033[31m'; c_grn=$'\033[32m'; c_ylw=$'\033[33m'; c_bld=$'\033[1m'; c_rst=$'\033[0m'
info() { echo "${c_bld}==>${c_rst} $*"; }
ok()   { echo "${c_grn}✔${c_rst} $*"; }
warn() { echo "${c_ylw}⚠${c_rst} $*"; }
die()  { echo "${c_red}✖ $*${c_rst}" >&2; exit 1; }

# carrega credentials.env se existir
if [ -f "$ROOT/scripts/credentials.env" ]; then
  info "Carregando scripts/credentials.env"
  # shellcheck disable=SC1091
  . "$ROOT/scripts/credentials.env"
fi

VPS_IP="${VPS_IP:-}"
VPS_PORT="${VPS_PORT:-22}"
VPS_USER="${VPS_USER:-root}"
VPS_PASS="${VPS_PASS:-}"
VPS_KEY="${VPS_KEY:-}"
PANEL_PORT="${PANEL_PORT:-3000}"
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-}"

[ -z "$VPS_IP" ] && [ -t 0 ] && read -rp "IP da VPS: " VPS_IP
[ -n "$VPS_IP" ] || die "VPS_IP é obrigatório (defina em scripts/credentials.env ou exporte)"
[ -n "$VPS_KEY" ] && [ ! -f "$VPS_KEY" ] && die "VPS_KEY não existe: $VPS_KEY"
if [ -z "$VPS_PASS" ] && [ -z "$VPS_KEY" ]; then
  if [ -t 0 ]; then
    read -rsp "Senha do $VPS_USER@$VPS_IP: " VPS_PASS; echo
  else
    die "Defina VPS_PASS (senha SSH) ou VPS_KEY (chave SSH)"
  fi
fi
if [ -z "$ADMIN_PASS" ]; then
  ADMIN_PASS="$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 16)"
  warn "ADMIN_PASS vazio — será usada a senha gerada: $ADMIN_PASS"
fi
case "$PANEL_PORT" in ''|*[!0-9]*) die "PANEL_PORT inválido: $PANEL_PORT" ;; esac

# ----------------------------- wrapper SSH ------------------------------------
SSH_OPTS="-p $VPS_PORT -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval=15"
if [ -n "$VPS_PASS" ]; then
  command -v sshpass >/dev/null 2>&1 || die "sshpass não encontrado. Instale:
  • Debian/Ubuntu: apt install sshpass
  • RHEL/Fedora:   dnf install sshpass
  • macOS (brew):  brew install hudochenkov/sshpass/sshpass"
  export SSHPASS="$VPS_PASS"
  ssh_run() { sshpass -e ssh $SSH_OPTS "$VPS_USER@$VPS_IP" "$@"; }
else
  SSH_OPTS="$SSH_OPTS -i $VPS_KEY"
  ssh_run() { ssh $SSH_OPTS "$VPS_USER@$VPS_IP" "$@"; }
fi

info "Conectando em $VPS_USER@$VPS_IP:$VPS_PORT ..."
ssh_run "echo ok" >/dev/null || die "Falha na conexão SSH (verifique IP, porta, usuário e senha)"
ok "Conectado"

# ----------------------------- envio dos arquivos ------------------------------
info "Enviando o painel para $REMOTE_SRC ..."
tar czf - -C "$ROOT" \
  --exclude='.git' --exclude='data' --exclude='node_modules' \
  --exclude='credentials.env' --exclude='*.credentials' . \
  | ssh_run "rm -rf $REMOTE_SRC && mkdir -p $REMOTE_SRC && tar xzf - -C $REMOTE_SRC"
ok "Arquivos enviados"

# ----------------------------- instalação na VPS --------------------------------
info "Instalando na VPS (Node 22, systemd, credenciais)..."
ENV_B64="$(printf 'PANEL_PORT=%s\nADMIN_USER=%s\nADMIN_PASS=%s\nSOURCE_DIR=%s\n' \
  "$PANEL_PORT" "$ADMIN_USER" "$ADMIN_PASS" "$REMOTE_SRC" | base64 | tr -d '\n')"

if ! ssh_run "echo '$ENV_B64' | base64 -d > /root/.painel-deploy.env && chmod 600 /root/.painel-deploy.env \
  && . /root/.painel-deploy.env \
  && export PANEL_PORT ADMIN_USER ADMIN_PASS SOURCE_DIR \
  && bash '$REMOTE_SRC/scripts/setup-vps.sh'"; then
  ssh_run "rm -f /root/.painel-deploy.env" || true
  die "Falha na instalação remota — veja as mensagens acima"
fi
ssh_run "rm -f /root/.painel-deploy.env" || true

echo
ok "Deploy concluído!"
echo
echo "  A VPS agora tem:"
echo "    • Painel em /opt/painel-gestor (serviço systemd: painel-gestor)"
echo "    • Todas as credenciais em /root/painel-gestor.credentials (na VPS)"
echo
echo "  Atualizar o painel depois:  bash scripts/deploy.sh   (rode de novo)"
echo "  Parar o painel:             ssh $VPS_USER@$VPS_IP -p $VPS_PORT 'systemctl stop painel-gestor'"
