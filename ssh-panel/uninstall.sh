#!/usr/bin/env bash
# =============================================================================
#  SSH WEB PANEL — desinstalador
#      sudo ./uninstall.sh
#
#  Remove: serviço systemd, unit, sudoers, /etc/ssh-panel, /opt/ssh-panel
#  e o usuário de sistema sshpanel.
#  Com KEEP_DATA=1 o diretório /opt/ssh-panel (com o banco) é mantido.
# =============================================================================
set -euo pipefail

c_grn=$'\033[32m'; c_rst=$'\033[0m'
ok() { echo "${c_grn}✔${c_rst} $*"; }
die() { echo "✖ $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Rode com sudo: sudo ./uninstall.sh"

echo "Isto vai remover o SSH Web Panel (serviço, arquivos e usuário 'sshpanel')."
if [ "${KEEP_DATA:-0}" != "1" ]; then
  read -rp "Confirmar? [s/N] " ans
  [ "$ans" = "s" ] || [ "$ans" = "S" ] || die "Cancelado"
fi

systemctl disable --now ssh-panel 2>/dev/null || true
rm -f /etc/systemd/system/ssh-panel.service
systemctl daemon-reload
ok "Serviço systemd removido"

rm -f /etc/sudoers.d/ssh-panel
ok "sudoers removido"

rm -rf /etc/ssh-panel
ok "/etc/ssh-panel removido"

if [ "${KEEP_DATA:-0}" != "1" ]; then
  rm -rf /opt/ssh-panel
  ok "/opt/ssh-panel removido (inclui o banco de dados)"
else
  ok "/opt/ssh-panel mantido (KEEP_DATA=1)"
fi

userdel -r sshpanel 2>/dev/null || true
ok "Usuário 'sshpanel' removido"

echo
echo "Desinstalação concluída."
