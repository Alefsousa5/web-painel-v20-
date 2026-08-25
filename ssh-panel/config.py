"""
SSH Web Panel — configuração
"""
import os

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# Banco de dados (pode ser sobrescrito por variável de ambiente)
DATABASE_PATH = os.environ.get(
    'SSH_PANEL_DB', os.path.join(BASE_DIR, 'database', 'panel.db')
)

# Servidor
HOST = '0.0.0.0'
PORT = int(os.environ.get('SSH_PANEL_PORT', '8080'))

# SSH
SSH_PORT = int(os.environ.get('SSH_PANEL_SSH_PORT', '22'))

# Arquivo de limites por usuário (limite de conexões simultâneas)
LIMITS_FILE = '/etc/security/limits.d/sshpanel-users.conf'

# Binário sudo (em ambiente de desenvolvimento sem sudo, defina vazio
# para o painel degradar graciosamente nas funções de privilégio)
SUDO = os.environ.get('SSH_PANEL_SUDO', 'sudo')

# Mínimo de UID considerado "usuário SSH" gerenciável (ignora usuários de sistema)
MIN_UID = 1000

# ---------------------------------------------------------------------------
# Terminal web: comandos administrativos PERMITIDOS (whitelist)
# Cada entrada: (regex, descrição). A linha inteira do comando precisa
# casar com o regex (re.fullmatch) — nada de pipes arbitrários, ;, && etc.
# ---------------------------------------------------------------------------
ALLOWED_COMMANDS = [
    (r'^uptime$', 'Uptime e carga do servidor'),
    (r'^uname\s+(-a|\w+)$', 'Informações do kernel'),
    (r'^hostname$', 'Hostname da VPS'),
    (r'^date$', 'Data e hora do sistema'),
    (r'^free\s+(-m|-h|-g)?$', 'Uso de RAM'),
    (r'^df\s+(-h|-H)?(\s+/)?$', 'Uso de disco'),
    (r'^ps\s+(aux|ef)(\s+--sort=-%cpu)?$', 'Processos em execução'),
    (r'^top\s+-bn1$', 'Snapshot de recursos (top)'),
    (r'^ss\s+-[tulnp]+(\s+\S+)?$', 'Portas em uso'),
    (r'^who$', 'Usuários conectados'),
    (r'^w$', 'Sessões ativas detalhadas'),
    (r'^cat\s+/etc/(os-release|hostname|hosts|resolv.conf)$', 'Arquivos básicos do sistema'),
    (r'^head\s+-n\s+[0-9]{1,3}\s+/var/log/auth\.log$', 'Início do log de autenticação'),
    (r'^tail\s+-n\s+[0-9]{1,4}\s+/var/log/(auth\.log|syslog)$', 'Fim dos logs do sistema'),
    (r'^journalctl\s+-n\s+[0-9]{1,4}(\s+--no-pager)?$', 'Últimas linhas do journal'),
    (r'^systemctl\s+status\s+[a-zA-Z0-9._-]+$', 'Status de um serviço'),
    (r'^systemctl\s+list-units\s+--type=service(\s+--state=active)?$', 'Serviços ativos'),
    (r'^whoami$', 'Usuário atual'),
]
