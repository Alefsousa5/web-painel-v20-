# 🖥️ SSH Web Panel

Painel web de administração para VPS **Ubuntu 20.04 / 22.04 / 24.04**.

- **Backend:** Python + Flask
- **Banco:** SQLite (`database/panel.db`)
- **Frontend:** HTML + CSS + JavaScript (sem CDN, tema dark)
- **Serviço:** systemd (usuário não-root `sshpanel` + sudoers restrito)
- **Acesso:** `http://IP-DA-VPS:8080`

## 🚀 Instalação

### Opção 0 — Linha mágica (VPS limpa, 1 comando)

Na VPS vazia, cole isto (troque o token se o repositório for privado):

```bash
export GITHUB_TOKEN="seu-token-do-github"   # repositório privado
sudo apt-get update -qq && sudo apt-get install -y -qq curl git && \
curl -sSL -H "Authorization: Bearer $GITHUB_TOKEN" \
  "https://raw.githubusercontent.com/Alefsousa5/web-painel-v20-/arena/01a03a16-web-painel-v20/scripts/gerenciador.sh" \
  -o /tmp/gerenciador.sh && \
GITHUB_TOKEN="$GITHUB_TOKEN" BRANCH="arena/01a03a16-web-painel-v20" bash /tmp/gerenciador.sh install
```

Ele: instala `curl`/`git` via apt → baixa o `gerenciador.sh` do GitHub →
o gerenciador clona o projeto (com o token), **gera o `install.sh`** e instala
tudo. Ao final, o gerenciador fica em `/opt/ssh-panel/gerenciador.sh`.

> Se o código já estiver na branch `main` (após merge), use `main` no URL do
> `curl` e remova `BRANCH=...`.

### Opção A — Gerenciador único (recomendado)

O `scripts/gerenciador.sh` (na raiz do repositório) é um script **único e universal**
para **Ubuntu/Debian (apt) e RHEL/Alma/CentOS (dnf)**:

```bash
# Na VPS (com a pasta do projeto copiada ou clonada):
bash scripts/gerenciador.sh install    # localiza o painel, GERA o install.sh e instala tudo
bash scripts/gerenciador.sh status     # status do serviço + URL
bash scripts/gerenciador.sh logs       # logs (logs -f ao vivo)
bash scripts/gerenciador.sh restart    # reinicia
bash scripts/gerenciador.sh painel     # mostra URL e credenciais
bash scripts/gerenciador.sh update     # atualiza os arquivos
bash scripts/gerenciador.sh uninstall  # remove tudo
```

O comando `install` localiza a pasta do painel (ou clona do GitHub via
`REPO=owner/repo`), **gera o `install.sh` universal** dentro dela e o executa —
com sudoers, systemd, liberação de porta no ufw/firewalld e banner com credenciais.

### Opção B — install.sh direto

Com a pasta `ssh-panel/` completa na VPS:

```bash
cd ssh-panel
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
