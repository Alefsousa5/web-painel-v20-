'use strict';
/**
 * Motor de execução das ações nos servidores VPS.
 *
 * PADRÃO: modo SIMULAÇÃO — as ações (iniciar/desligar/reiniciar) mudam o
 * estado com um pequeno atraso e uma pequena taxa de falha, para que o
 * painel funcione de ponta a ponta sem infraestrutura real.
 *
 * Para integrar um provedor REAL (Proxmox, OpenNebula, OVH, VMWare, API
 * própria do host...), substitua as funções abaixo mantendo o mesmo
 * contrato:
 *
 *   power(server, vps, action, done)
 *     server = { nome, ip, porta, root, senha }  <- credenciais do host
 *     vps    = { id, nome, ip, porta }
 *     action = 'iniciar' | 'desligar' | 'reiniciar'
 *     done(ok, errorMessage)                     <- chamar quando terminar
 *
 *   checkServer(server, done)
 *     done(online)                                <- true/false
 *
 * Exemplo com fetch (API REST genérica):
 *
 *   function power(server, vps, action, done) {
 *     const verb = { iniciar: 'start', desligar: 'stop', reiniciar: 'reboot' }[action];
 *     fetch(`http://${server.ip}:${server.porta}/api/${vps.nome}/${verb}`, {
 *       method: 'POST',
 *       headers: { 'x-root': server.root, 'x-password': server.senha },
 *     }).then(r => r.ok ? done(true, null) : done(false, 'HTTP ' + r.status))
 *        .catch(e => done(false, e.message));
 *   }
 */

function power(server, vps, action, done) {
  const delay = 1200 + Math.random() * 1800;
  setTimeout(() => {
    const ok = Math.random() < 0.97;
    done(ok, ok ? null : 'Falha simulada ao executar a ação no host');
  }, delay);
}

function checkServer(server, done) {
  setTimeout(() => done(Math.random() < 0.92), 350 + Math.random() * 650);
}

module.exports = { power, checkServer };
