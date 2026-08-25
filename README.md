# ⚡ Painel Gestor VPS

Script de **painel web de gestão** para administrar **usuários** e **servidores VPS**,
com gerenciador de ações (iniciar / desligar / reiniciar) e monitoramento.

Feito em **Node.js puro** — **zero dependências** (usa apenas stdlib: `node:http`,
`node:sqlite`, `node:crypto`). Funciona 100% offline, sem CDN e sem `npm install`.

Requisito: **Node.js 22.5+** (por causa do módulo embutido `node:sqlite`).

---

## 🚀 Como rodar (local)

```bash
node server.js
```

- Painel: `http://localhost:3000` (troque a porta com `PORT=8080 node server.js`)
- O banco SQLite é criado automaticamente em `data/panel.db`

### Acessos iniciais (criados no primeiro start)

| Papel | Usuário   | Senha     | Observação                                  |
|-------|-----------|-----------|---------------------------------------------|
| Admin | `admin`   | `admin123`| Acesso total ao painel                      |
| Demo  | `cliente` | `123456`  | Cliente com validade de 30 dias e limite 3  |

> ⚠️ Troque a senha do administrador em **Configurações** antes de expor o painel.

---

## 📦 Deploy em VPS (com todas as credenciais)

Há dois scripts em `scripts/` para colocar o painel no ar numa VPS:

### Opção A — Deploy remoto (da sua máquina, recomendado)

```bash
# 1) crie o arquivo de credenciais
cp scripts/credentials.env.example scripts/credentials.env
nano scripts/credentials.env   # IP da VPS, porta SSH, root, senha, porta do painel...

# 2) rode o deploy
bash scripts/deploy.sh
```

O deploy:
1. Conecta na VPS via SSH (senha com `sshpass`, ou chave com `VPS_KEY=...`)
2. Envia os arquivos do painel para `/root/painel-src`
3. Executa o instalador na VPS (veja abaixo)
4. Mostra **todas as credenciais** no final

Rode de novo a qualquer momento para **atualizar** o painel na VPS.

### Opção B — Instalar direto na VPS

Copie o projeto para a VPS (git clone ou scp) e rode como root:

```bash
cd web-painel-v20-
bash scripts/setup-vps.sh
```

### O que o instalador (`setup-vps.sh`) faz

1. Instala **Node.js 22** se não houver (Debian/Ubuntu/RHEL via NodeSource)
2. Cria o usuário de sistema `painel` e instala em `/opt/painel-gestor`
3. Grava as credenciais em `/etc/painel-gestor.env` (`chmod 600`, só root lê)
4. Cria o **serviço systemd** `painel-gestor` (sobe com a VPS, reinicia se cair)
5. Libera a porta no `ufw` (se ativo) e verifica o painel
6. Gera/aceita a **senha do admin** (vazio = gera uma forte) e mostra tudo

Variáveis do instalador: `PANEL_PORT` (3000) · `ADMIN_USER` (admin) ·
`ADMIN_PASS` (vazio = gera) · `PANEL_DIR` (/opt/painel-gestor) ·
`SERVICE_NAME` (painel-gestor) · `SOURCE_DIR` / `REPO_URL` (origem dos arquivos).

### Credenciais geradas

| Onde | Conteúdo |
|---|---|
| Terminal (final do deploy) | URL, admin, senha, demo |
| `/etc/painel-gestor.env` (na VPS) | `PORT`, `PANEL_ADMIN_USER`, `PANEL_ADMIN_PASS` |
| `/root/painel-gestor.credentials` (na VPS, `chmod 600`) | todas as credenciais em um arquivo |
| Tela de login do painel | mostra o acesso inicial criado na instalação |

Gestão do serviço: `systemctl status|restart|stop painel-gestor` ·
logs ao vivo: `journalctl -u painel-gestor -f`

> 📌 Lembre de liberar a porta do painel no **security group** do provedor
> (AWS, GCP, DigitalOcean...) — o firewall interno (ufw) o script já cuida.

---

## 📥 Credenciais via GitHub → VPS

Quer guardar as credenciais (VPS + painéis) num repositório **privado** do GitHub
e jogar tudo dentro da VPS com um comando? Use:

```bash
export GITHUB_REPO=seu-usuario/minhas-credenciais   # repo PRIVADO
export GITHUB_TOKEN=ghp_xxxxxxxxxxxx                # PAT com escopo repo
./scripts/gh-push-credentials.sh
```

O script:
1. Baixa o arquivo do repo (padrão: `credentials.env` — use `GH_FILE=` para trocar)
2. Lê os dados da conexão **do próprio arquivo** (VPS_IP, VPS_PORT, VPS_USER, VPS_PASS)
3. Envia o arquivo para a VPS via SSH (padrão: `/root/vps-credentials.env`, permissão 600)
4. Mostra resumo **sem exibir as senhas**

Sem `GITHUB_TOKEN` ele usa as credenciais git já configuradas na máquina
(credential helper / `gh auth`). Com `VPS_KEY=...` usa chave SSH em vez de senha.
Modelo do arquivo: `scripts/github-credentials-template.env`.

> ⚠️ O repositório de credenciais precisa ser **privado** — nunca use público.

---

## 📋 O que o painel faz

### 👥 Usuários (gestão pelo admin)
Cada usuário tem exatamente os campos pedidos:

| Campo  | Descrição                                          |
|--------|----------------------------------------------------|
| **usuário** | login do cliente (3–32 caracteres)            |
| **senha**   | hash `scrypt` + salt (nunca em texto puro)       |
| **data**    | data de **expiração** do acesso (vazio = permanente) |
| **limite**  | **limite de VPS** que o cliente pode ter        |

Além de: bloquear/ativar, redefinir senha e ver VPS em uso.
Cliente com conta **expirada ou bloqueada não entra** no painel.

### 🖥️ Gerenciamento de servidor (inventário de hosts VPS)
Cada servidor de hospedagem é cadastrado com:

| Campo    | Descrição                       |
|----------|---------------------------------|
| **nome** | identificação interna          |
| **ip**   | IP do servidor                  |
| **porta** | porta de acesso (ex.: 22)     |
| **root** | usuário root do host            |
| **senha** | senha do root (oculta, com 👁) |

Com **checagem de status** (online/offline) e contagem de VPS alocadas.

### 🗄️ VPS
- Criar VPS para qualquer usuário (respeitando o **limite** dele)
- Escolher o servidor de destino (ou automático: primeiro online)
- IP e porta: manuais ou gerados automaticamente (sem colisão)
- Senha do root gerada automaticamente (ou manual)
- Recursos: CPU, RAM e disco
- Edição e exclusão

### 🎛️ Gerenciador de servidor
- Ações de energia por VPS: **▶ Iniciar · ⏹ Desligar · 🔄 Reiniciar**
- Estados com transição (`iniciando`, `parando`, `reiniciando`)
- **CPU/RAM em tempo real** (atualização automática a cada 3 s)
- Cards de status dos servidores de hospedagem
- Log completo de atividades (quem fez o quê e quando)

### 📊 Dashboard
- Visão geral (admin): usuários, servidores, VPS, utilização,
  contas **expirando em 7 dias** e atividades recentes
- Visão do cliente: dias restantes do plano, uso do limite e suas VPS

---

## 🔌 Conectando servidores REAIS (provedor)

Por padrão o painel roda em **modo simulação**: as ações mudam o estado
com um pequeno atraso (e uma pequena chance de falha), permitindo testar o
fluxo completo sem infraestrutura.

Para plugar o seu provedor real (Proxmox, OpenNebula, OVH, API própria...),
edite **`lib/host.js`** e implemente:

```js
power(server, vps, action, done)     // action: 'iniciar' | 'desligar' | 'reiniciar'
checkServer(server, done)            // done(true|false)
```

Um exemplo com `fetch` já está comentado no início do arquivo.
`server` traz `ip`, `porta`, `root` e `senha` do host cadastrado no painel —
é só usar para autenticar na API do provedor.

---

## 📁 Estrutura

```
web-painel-v20-
├── server.js          # servidor HTTP + API REST (rotas, sessão, validações)
├── lib/
│   ├── db.js          # schema SQLite + seed de demonstração
│   ├── auth.js        # hash scrypt de senhas + tokens de sessão
│   └── host.js        # motor de execução (simulação → troque pelo provedor real)
├── public/
│   ├── index.html     # SPA (login + painel)
│   ├── app.js         # lógica do frontend (vanilla JS)
│   └── style.css      # tema dark
└── data/              # criado em runtime: panel.db (fora do Git)
```

## 🔒 Segurança

- Senhas com **scrypt + salt**, comparação em tempo constante
- Sessão com token aleatório (64 hex) em cookie **HttpOnly** (7 dias)
- Limitação de login: 8 tentativas/ IP/minuto
- Cliente só enxerga/edita as **próprias** VPS (validado no servidor)
- Validação de IP, porta, data e tamanho em todas as rotas
- Log de auditoria de todas as ações

## 🧰 Endpoints da API (resumo)

```
POST   /api/login                 # { username, password }
GET    /api/me                    # sessão atual
GET    /api/dashboard             # métricas (diferente por papel)
CRUD   /api/users                 # admin — usuários (username, password, data, limite)
CRUD   /api/servers               # admin — servidores (nome, ip, porta, root, senha)
POST   /api/servers/:id/check     # checa status do host
CRUD   /api/vps                   # admin: todas · cliente: as próprias
POST   /api/vps/:id/action        # { action: iniciar | desligar | reiniciar }
GET    /api/activity              # auditoria
GET/PUT /api/settings             # admin — título e senha do admin
PUT    /api/password              # trocar a própria senha
```
