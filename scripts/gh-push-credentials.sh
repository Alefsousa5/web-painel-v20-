#!/usr/bin/env bash
# =============================================================================
#  📥 CREDENCIAIS GITHUB → VPS
#
#  Puxa um arquivo de credenciais de um repositório GitHub (pode ser PRIVADO)
#  e "joga" dentro da VPS via SSH.
#
#  FLUXO:
#    1. Clona (shallow) o repositório GitHub usando o GITHUB_TOKEN
#    2. Lê o arquivo de credenciais (GH_FILE, padrão: credentials.env)
#    3. Conecta na VPS via SSH — os dados da conexão (IP, porta, root,
#       senha ou chave) são lidos DO PRÓPRIO arquivo, se não passados
#    4. Escreve o arquivo na VPS (padrão: /root/vps-credentials.env, 600)
#    5. Verifica e mostra um resumo (sem exibir as senhas)
#
#  USO:
#    export GITHUB_REPO=seu-usuario/credenciais
#    export GITHUB_TOKEN=ghp_xxxxxxxxxxxx      # PAT com escopo repo
#    ./scripts/gh-push-credentials.sh
#
#  OBRIGATÓRIAS (só estas 2!):
#    GITHUB_REPO    owner/nome do repositório
#    GITHUB_TOKEN   token do GitHub (Settings → Developer settings → PATs)
#
#  OPCIONAIS (sobrescrevem o conteúdo do arquivo):
#    GH_FILE        arquivo de credenciais no repo (padrão: credentials.env)
#    VPS_IP / VPS_PORT / VPS_USER / VPS_PASS / VPS_KEY
#    REMOTE_FILE    destino na VPS (padrão: /root/vps-credentials.env)
#    BRANCH         branch do repo (padrão: main)
#
#  O repositório DEVE ser privado e conter um arquivo estilo:
#    VPS_IP=151.244.xxx.xxx
#    VPS_PORT=22
#    VPS_USER=root
#    VPS_PASS=sua-senha-do-root
#    # ...e as credenciais do(s) painel(is), no mesmo arquivo ou outros
# =============================================================================
set -euo pipefail

c_grn=$'\033[32m'; c_ylw=$'\033[33m'; c_red=$'\033[31m'; c_bld=$'\033[1m'; c_rst=$'\033[0m'
info() { echo "${c_bld}==>${c_rst} $*"; }
ok()   { echo "${c_grn}✔${c_rst} $*"; }
warn() { echo "${c_ylw}⚠${c_rst} $*"; }
die()  { echo "${c_red}✖ $*${c_rst}" >&2; exit 1; }

# ----------------------------- 1. entrada -------------------------------------
GITHUB_REPO="${GITHUB_REPO:-}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
GH_FILE="${GH_FILE:-credentials.env}"
BRANCH="${BRANCH:-main}"
REMOTE_FILE="${REMOTE_FILE:-/root/vps-credentials.env}"

[ -n "$GITHUB_REPO" ] || die "GITHUB_REPO não definido (export GITHUB_REPO=owner/repo)"
printf '%s' "$GITHUB_REPO" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' \
  || die "GITHUB_REPO inválido: use owner/nome-do-repo"

command -v git >/dev/null 2>&1 || die "git não encontrado (instale o git)"

# com token → autenticação explícita; sem token → usa as credenciais git
# já configuradas na máquina (credential helper / gh auth)
if [ -n "$GITHUB_TOKEN" ]; then
  CLONE_URL="https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPO}.git"
else
  CLONE_URL="https://github.com/${GITHUB_REPO}.git"
  info "Sem GITHUB_TOKEN — usando as credenciais git já configuradas na máquina"
fi

# ----------------------------- 2. baixar do GitHub ----------------------------
info "Baixando o repositório $GITHUB_REPO (branch: $BRANCH)..."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git clone --quiet --depth 1 --branch "$BRANCH" "$CLONE_URL" "$TMP/repo" 2>/dev/null \
  || die "Falha no clone — verifique GITHUB_REPO${GITHUB_TOKEN:+ e GITHUB_TOKEN} e se o repo existe/é acessível"

FILE="$TMP/repo/${GH_FILE#./}"
[ -f "$FILE" ] || die "Arquivo '$GH_FILE' não encontrado no repositório"
ok "Arquivo '$GH_FILE' baixado do GitHub"

# ----------------------------- 3. ler credenciais do arquivo -------------------
get_var() {
  # extrai valor de CHAVE=valor (ignora comentários, aceita aspas)
  grep -E "^[[:space:]]*$1=" "$FILE" | head -1 | cut -d= -f2- \
    | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
          -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

VPS_IP="${VPS_IP:-$(get_var VPS_IP)}"
VPS_PORT="${VPS_PORT:-$(get_var VPS_PORT)}"
VPS_USER="${VPS_USER:-$(get_var VPS_USER)}"
VPS_PASS="${VPS_PASS:-$(get_var VPS_PASS)}"
VPS_KEY="${VPS_KEY:-$(get_var VPS_KEY)}"

# prioridade: chave explícita no ambiente > senha (ambiente ou arquivo) > chave do arquivo
KEY_FROM_ENV="${VPS_KEY:-}"
[ -n "$KEY_FROM_ENV" ] && [ -n "$VPS_PASS" ] && VPS_PASS=""

VPS_PORT="${VPS_PORT:-22}"
VPS_USER="${VPS_USER:-root}"
[ -n "$VPS_IP" ] || die "VPS_IP não definido (nem no ambiente nem no arquivo)"
if [ -z "$VPS_PASS" ] && [ -z "$VPS_KEY" ]; then
  die "Defina VPS_PASS ou VPS_KEY (no ambiente ou no arquivo de credenciais)"
fi
[ -n "$VPS_KEY" ] && [ ! -f "$VPS_KEY" ] && die "VPS_KEY não existe: $VPS_KEY"

info "Alvo: $VPS_USER@$VPS_IP:$VPS_PORT → $REMOTE_FILE"

# ----------------------------- 4. enviar para a VPS ----------------------------
SSH_OPTS="-p $VPS_PORT -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15"
if [ -n "$VPS_KEY" ]; then
  SSH_OPTS="$SSH_OPTS -i $VPS_KEY"
  ssh_run() { ssh $SSH_OPTS "$VPS_USER@$VPS_IP" "$@"; }
else
  command -v sshpass >/dev/null 2>&1 || die "sshpass não encontrado. Instale:
  • Debian/Ubuntu: apt install sshpass
  • macOS (brew):  brew install hudochenkov/sshpass/sshpass"
  export SSHPASS="$VPS_PASS"
  ssh_run() { sshpass -e ssh $SSH_OPTS "$VPS_USER@$VPS_IP" "$@"; }
fi

info "Conectando na VPS..."
ssh_run "echo ok" >/dev/null || die "Falha na conexão SSH (verifique IP, porta, usuário e senha)"
ok "Conectado"

# envia via base64 (imune a caracteres especiais) → decodifica na VPS → 600
info "Enviando as credenciais para $REMOTE_FILE ..."
base64 -w0 < "$FILE" | ssh_run \
  "base64 -d > \"\$HOME/.cred-upload.tmp\" \
   && chmod 600 \"\$HOME/.cred-upload.tmp\" \
   && mv \"\$HOME/.cred-upload.tmp\" '$REMOTE_FILE'"
ok "Arquivo gravado na VPS (permissão 600)"

# ----------------------------- 5. verificação + resumo -------------------------
SIZE=$(ssh_run "wc -c < '$REMOTE_FILE'")
LINES=$(ssh_run "grep -cE '^[A-Za-z_]+=' '$REMOTE_FILE' || true")
PERM=$(ssh_run "stat -c '%a %U' '$REMOTE_FILE' 2>/dev/null || stat -f '%A %Su' '$REMOTE_FILE'")

# lista apenas os NOMES das chaves encontradas (nunca os valores)
KEYS=$(grep -oE '^[A-Za-z_][A-Za-z0-9_]*=' "$FILE" | sed 's/=$//' | tr '\n' ' ')

echo
echo "╔══════════════════════════════════════════════════════╗"
echo "║  📥 CREDENCIAIS ENVIADAS PARA A VPS                  ║"
echo "╚══════════════════════════════════════════════════════╝"
echo
echo "  Origem (GitHub) : $GITHUB_REPO ($BRANCH) → $GH_FILE"
echo "  VPS             : $VPS_USER@$VPS_IP:$VPS_PORT"
echo "  Destino         : $REMOTE_FILE"
echo "  Tamanho         : $SIZE bytes · $LINES variáveis · permissão $PERM"
echo "  Variáveis       : $KEYS"
echo
warn "As senhas ficam apenas na VPS (arquivo 600) e no repo privado do GitHub."
ok "Concluído! Veja na VPS: cat $REMOTE_FILE"
