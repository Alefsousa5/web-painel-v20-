# 🖥️ SSH Web Panel

Painel web de administração para VPS **Ubuntu 20.04 / 22.04 / 24.04**.

- **Backend:** Python + Flask
- **Banco:** SQLite (`database/panel.db`)
- **Frontend:** HTML + CSS + JavaScript (sem CDN, tema dark)
- **Serviço:** systemd (usuário não-root `sshpanel` + sudoers restrito)
- **Acesso:** `http://IP-DA-VPS:8080`

## 🚀 Instalação (1 comando)

Numa VPS Ubuntu limpa:

```bash
chmod +x install.sh
sudo ./install.sh
```

O instalador:
1. Atualiza o Ubuntu (`SKIP_UPGRADE=1` pula)
2. Instala Python 3, venv, pip e curl
3. Cria o usuário de sistema `sshpanel`
4. Copia o painel para `/opt/ssh-panel` (venv + dependências)
5. Cria o banco SQLite e o **admin com senha gerada** (mostrada no final)
6. Configura sudoers restrito + serviço systemd `ssh-panel`
7. Inicia o painel e mostra o endereço e as credenciais:

```
================================
       SSH WEB PANEL
================================

Painel instalado com sucesso!

Acesse:
http://151.244.xxx.xxx:8080

Usuário:
admin

Senha:
********

Status:
ONLINE
================================
```

Variáveis opcionais: `PORT=8080` · `ADMIN_USER=admin` · `ADMIN_PASS=...`

Desinstalar: `sudo /opt/ssh-panel/uninstall.sh`

## 🔐 Funções

| Seção | O que faz |
|---|---|
| **Dashboard** | Status da VPS (Online/Offline por escuta do sshd), CPU, RAM, disco, uptime, IPs (público/interno), carga, sessões ativas, ações recentes — atualização a cada 5 s |
| **Usuários SSH** | Criar, excluir (com home), bloquear/desbloquear (`usermod -L/-U`), alterar senha, definir **validade da conta** (`usermod -e`), definir **limite de conexões simultâneas** (pam_limits), visualização de usuários ativos e sessões conectadas |
| **Terminal** | Terminal web com **whitelist de comandos** (`config.py`), resultado em tempo real via SSE, cada comando auditado |
| **VPS** | Reiniciar / desligar servidor, informações do sistema, portas em uso (`ss -tulpn`), processos (top por CPU) |
| **Segurança** | Login admin, senha com hash (pbkdf2), sessão assinada HttpOnly+SameSite, token CSRF, throttle de login (8/min/IP), firewall básico (ufw: habilitar, permitir SSH e porta do painel), painel roda como usuário não-root, registro de auditoria de todas as ações |

## 🔒 Como o não-root funciona

O serviço roda como `sshpanel` (nologin). O sudoers em `/etc/sudoers.d/ssh-panel`
permite **apenas** os comandos de administração:
`useradd`, `usermod`, `userdel`, `chage`, `chpasswd`, `getent`, `ss`,
`tee` (só no arquivo de limites), `systemctl reboot/poweroff/halt`,
`shutdown -r/-h now` e `ufw`. Sem sudoers, o painel degrada graciosamente
(mostra aviso e mantém as funções de leitura).

## 📁 Estrutura

```
ssh-panel/
├── app.py                  # aplicação Flask (rotas, auth, CSRF, SSE)
├── config.py               # porta, SSH, whitelist do terminal
├── requirements.txt        # Flask
├── install.sh              # instalador para VPS (sudo ./install.sh)
├── uninstall.sh            # desinstalador
├── database/               # panel.db (criado em runtime)
├── services/
│   ├── db.py               # SQLite: admins, auditoria, limites
│   └── ssh_manager.py      # usuários SSH, métricas, energia, ufw, terminal
├── templates/              # base, login, dashboard, users, user_create,
│   ...                     # user_edit, terminal, vps, settings
├── static/
│   ├── css/style.css
│   └── js/dashboard.js, terminal.js
└── systemd/ssh-panel.service
```

## ⚠️ Produção

- Libere a porta `8080` (ou a escolhida) no firewall/security group do provedor
- Troque a senha do admin após o primeiro acesso (aba Segurança)
- O terminal web só executa comandos da whitelist — edite `ALLOWED_COMMANDS`
  em `config.py` para ampliar/reduzir
- Logs do serviço: `journalctl -u ssh-panel -f`
