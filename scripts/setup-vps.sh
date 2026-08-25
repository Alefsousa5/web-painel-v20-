#!/usr/bin/env bash
# =============================================================================
#  ⚡ Painel Gestor VPS — instalador para VPS
#  Suporte: Debian/Ubuntu (apt) e RHEL/Fedora/AlmaLinux (dnf/yum)
#
#  RODE NA VPS COMO ROOT:
#      bash setup-vps.sh
#
#  Credenciais e opções (variáveis de ambiente, com padrões):
#      SOURCE_DIR    pasta com os arquivos do painel
#                    (padrão: pasta onde este script está)
#      REPO_URL      clona do git se os arquivos não estiverem no SOURCE_DIR
#      PANEL_DIR     diretório de instalação        (padrão: /opt/painel-gestor)
#      PANEL_PORT    porta HTTP do painel           (padrão: 3000)
#      ADMIN_USER    usuário admin do painel        (padrão: admin)
#      ADMIN_PASS    senha do admin                 (vazio = gera uma forte)
#      SERVICE_NAME  nome do serviço systemd        (padrão: painel-gestor)
#
#  O que o script faz:
#    1. Instala Node.js 22.x se não houver (NodeSource)
#    2. Cria usuário de sistema "painel" e instala os arquivos em PANEL_DIR
#    3. Grava as credenciais em /etc/<serviço>.env (chmod 600)
#    4. Cria e inicia o serviço systemd (reinicia sozinho se cair)
#    5. Libera a porta no ufw (se ativo) e verifica o painel
#    6. Mostra todas as credenciais no final e salva em
#       /root/<serviço>.credentials (chmod 600)
# =============================================================================
set -euo pipefail

c_red=$'\033[31m'; c_grn=$'\033[32m'; c_ylw=$'\033[33m'; c_bld=$'\033[1m'; c_rst=$'\033[0m'
info() { echo "${c_bld}==>${c_rst} $*"; }
ok()   { echo "${c_grn}✔${c_rst} $*"; }
warn() { echo "${c_ylw}⚠${c_rst} $*"; }
die()  { echo "${c_red}✖ $*${c_rst}" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Rode como root (sudo bash $0)"

# ----------------------------- 1. credenciais ---------------------------------
PANEL_DIR="${PANEL_DIR:-/opt/painel-gestor}"
PANEL_PORT="${PANEL_PORT:-3000}"
SERVICE_NAME="${SERVICE_NAME:-painel-gestor}"
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-}"
GENERATED_PASS=0

case "$PANEL_PORT" in
  ''|*[!0-9]*) die "PANEL_PORT inválido: '$PANEL_PORT' (use 1-65535)" ;;
esac
[ "$PANEL_PORT" -ge 1 ] && [ "$PANEL_PORT" -le 65535 ] || die "PANEL_PORT fora do intervalo (1-65535)"

printf '%s' "$ADMIN_USER" | grep -Eq '^[a-zA-Z0-9._-]{3,32}$' || die "ADMIN_USER inválido (3-32: letras, números, . _ -)"
ADMIN_USER="$(printf '%s' "$ADMIN_USER" | tr '[:upper:]' '[:lower:]')"

if [ -z "$ADMIN_PASS" ]; then
  if [ -t 0 ]; then
    read -rsp "Senha do admin do painel (Enter para gerar automaticamente): " ADMIN_PASS
    echo
  fi
  if [ -z "$ADMIN_PASS" ]; then
    ADMIN_PASS="$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 16)"
    GENERATED_PASS=1
  fi
fi
[ "${#ADMIN_PASS}" -ge 6 ] || die "ADMIN_PASS muito curta (mínimo 6 caracteres)"

# ----------------------------- 2. arquivos do painel ---------------------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="${SOURCE_DIR:-}"
[ -z "$SOURCE_DIR" ] && [ -f "$SCRIPT_DIR/../server.js" ] && SOURCE_DIR="$(dirname "$SCRIPT_DIR")"

if [ -z "$SOURCE_DIR" ] || [ ! -f "$SOURCE_DIR/server.js" ]; then
  if [ -n "${REPO_URL:-}" ]; then
    command -v git >/dev/null 2>&1 || {
      if command -v apt-get >/dev/null; then apt-get update -qq && apt-get install -y -qq git
      else dnf install -y git; fi
    }
    info "Clonando o painel de $REPO_URL"
    rm -rf /tmp/painel-src && mkdir -p /tmp/painel-src
    git clone --depth 1 "$REPO_URL" /tmp/painel-src/repo
    SOURCE_DIR="/tmp/painel-src/repo"
  else
    die "Arquivos do painel não encontrados. Rode dentro da pasta do projeto, ou defina SOURCE_DIR=/caminho, ou REPO_URL=<url do repositório>"
  fi
fi
[ -f "$SOURCE_DIR/server.js" ] && [ -d "$SOURCE_DIR/lib" ] && [ -d "$SOURCE_DIR/public" ] \
  || die "SOURCE_DIR não parece ser o painel (faltando server.js, lib/ ou public/): $SOURCE_DIR"
info "Arquivos do painel: $SOURCE_DIR"

# ----------------------------- 3. Node.js 22+ ----------------------------------
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local ok
  ok="$(node -p 'const v=process.versions.node.split(".").map(Number); (v[0]>22||(v[0]===22&&v[1]>=5))?1:0' 2>/dev/null || echo 0)"
  [ "$ok" = "1" ]
}

if ! node_ok; then
  info "Instalando Node.js 22.x (NodeSource)..."
  if ! command -v curl >/dev/null 2>&1; then
    if command -v apt-get >/dev/null; then apt-get update -qq && apt-get install -y -qq curl
    else dnf install -y curl; fi
  fi
  if command -v apt-get >/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y -qq nodejs
  elif command -v dnf >/dev/null; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    dnf install -y nodejs
  elif command -v yum >/dev/null; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    yum install -y nodejs
  else
    die "Gerenciador de pacotes não reconhecido (apt/dnf/yum). Instale Node.js 22+ manualmente e rode novamente."
  fi
fi
node_ok || die "Node.js 22+ não ficou disponível. Instale manualmente e rode novamente."
ok "Node.js $(node --version) pronto"

# ----------------------------- 4. usuário de sistema + instalação ---------------
if ! id painel >/dev/null 2>&1; then
  useradd -r -d "$PANEL_DIR" -m -s /usr/sbin/nologin painel 2>/dev/null \
    || useradd -r -d "$PANEL_DIR" -m -s /sbin/nologin painel
  ok "Usuário de sistema 'painel' criado"
fi

info "Instalando em $PANEL_DIR"
mkdir -p "$PANEL_DIR"
cp -r "$SOURCE_DIR/server.js" "$SOURCE_DIR/lib" "$SOURCE_DIR/public" "$PANEL_DIR/"
[ -f "$SOURCE_DIR/README.md" ] && cp "$SOURCE_DIR/README.md" "$PANEL_DIR/"
mkdir -p "$PANEL_DIR/data"
chown -R painel:painel "$PANEL_DIR"
ok "Arquivos instalados"

# ----------------------------- 5. credenciais do serviço ------------------------
ENV_FILE="/etc/${SERVICE_NAME}.env"
cat > "$ENV_FILE" <<EOF
PORT=$PANEL_PORT
PANEL_ADMIN_USER=$ADMIN_USER
PANEL_ADMIN_PASS=$ADMIN_PASS
EOF
chmod 600 "$ENV_FILE"
ok "Credenciais gravadas em $ENV_FILE (apenas root lê)"

# ----------------------------- 6. serviço systemd --------------------------------
NODE_BIN="$(command -v node)"
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=Painel Gestor VPS (web)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=painel
Group=painel
WorkingDirectory=$PANEL_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN --no-warnings $PANEL_DIR/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now "$SERVICE_NAME"
ok "Serviço '$SERVICE_NAME' criado e ativo (reinicia sozinho em caso de queda)"

# ----------------------------- 7. firewall --------------------------------------
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow "$PANEL_PORT/tcp" >/dev/null 2>&1
  ok "ufw: porta $PANEL_PORT/tcp liberada"
fi

# ----------------------------- 8. verificação ------------------------------------
sleep 2
if curl -fsS "http://127.0.0.1:$PANEL_PORT/api/public" >/dev/null 2>&1; then
  ok "Painel respondendo em http://127.0.0.1:$PANEL_PORT"
else
  warn "O painel ainda não respondeu — verifique: journalctl -u $SERVICE_NAME -n 30"
fi

# ----------------------------- 9. resumo + credenciais ---------------------------
IP_PUBLIC="$(curl -fsS --max-time 4 https://api.ipify.org 2>/dev/null || true)"
[ -z "$IP_PUBLIC" ] && IP_PUBLIC="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -z "$IP_PUBLIC" ] && IP_PUBLIC="<ip-da-sua-vps>"

CRED_FILE="/root/${SERVICE_NAME}.credentials"
cat > "$CRED_FILE" <<EOF
# ────────────────────────────────────────────────────
#  Painel Gestor VPS — credenciais
#  Gerado em: $(date '+%d/%m/%Y %H:%M')
# ────────────────────────────────────────────────────

# VPS
VPS_IP=$IP_PUBLIC

# Acesso ao painel (ADMIN)
PANEL_URL=http://$IP_PUBLIC:$PANEL_PORT
PANEL_PORT=$PANEL_PORT
ADMIN_USER=$ADMIN_USER
ADMIN_PASS=$ADMIN_PASS

# Usuário de demonstração (remova em "Usuários" em produção)
DEMO_USER=cliente
DEMO_PASS=123456

# Gestão do serviço
SYSTEMD=$SERVICE_NAME
#   systemctl status $SERVICE_NAME
#   systemctl restart $SERVICE_NAME
#   journalctl -u $SERVICE_NAME -f
EOF
chmod 600 "$CRED_FILE"

echo
echo "╔═══════════════════════════════════════════════════════════╗"
echo "║   ⚡ PAINEL GESTOR VPS — INSTALADO COM SUCESSO            ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo
echo "  URL do painel : ${c_bld}http://$IP_PUBLIC:$PANEL_PORT${c_rst}"
echo "  Admin usuário : ${c_bld}$ADMIN_USER${c_rst}"
echo "  Admin senha   : ${c_bld}$ADMIN_PASS${c_rst}"
[ "$GENERATED_PASS" = 1 ] && echo "  (senha gerada automaticamente)"
echo "  Demo usuário  : cliente"
echo "  Demo senha    : 123456"
echo
echo "  📄 Credenciais salvas em: $CRED_FILE"
echo "  📊 Status do serviço   : systemctl status $SERVICE_NAME"
echo "  📜 Logs ao vivo        : journalctl -u $SERVICE_NAME -f"
echo
warn "Libere a porta $PANEL_PORT no firewall/security group do provedor da VPS (AWS, GCP, DigitalOcean...)"
warn "Em produção: remova o usuário demo 'cliente' e troque as senhas em Configurações."
