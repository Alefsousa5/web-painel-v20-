'use strict';
/* Terminal web — executa comandos da whitelist via SSE (tempo real) */
(function () {
  const out = document.getElementById('term-out');
  const input = document.getElementById('term-cmd');
  const state = document.getElementById('term-state');
  let running = false;

  function append(text) {
    out.textContent += text + '\n';
    out.scrollTop = out.scrollHeight;
  }

  function run(cmd) {
    if (running) return;
    running = true;
    state.textContent = 'executando…';
    append('$ ' + cmd);

    const es = new EventSource('/terminal/stream?cmd=' + encodeURIComponent(cmd));

    es.onmessage = (e) => {
      const d = e.data;
      if (d.startsWith('[exit')) {
        append(d);
        es.close();
        running = false;
        state.textContent = 'pronto';
        input.focus();
        return;
      }
      if (d.startsWith('data:')) append(d);
      else append(d);
    };

    es.onerror = () => {
      // se já terminou, ignora; senão o servidor fechou
      if (es.readyState === EventSource.CLOSED) return;
      setTimeout(() => {
        es.close();
        running = false;
        state.textContent = 'pronto';
        append('[conexão encerrada]');
      }, 200);
    };
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const c = input.value.trim();
      if (!c) return;
      input.value = '';
      run(c);
    }
  });

  document.querySelectorAll('.term-suggest [data-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (running) return;
      input.value = btn.dataset.cmd;
      run(btn.dataset.cmd);
    });
  });

  input.focus();
})();
