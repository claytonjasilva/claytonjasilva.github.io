// Registro de tempo ativo do aluno nas páginas de conteúdo.
// Uso na página: <script src="/aluno/rastreio.js" defer></script>
// Só envia sinal se: a aba está visível E houve interação (rolagem, tecla, clique,
// toque ou movimento do mouse) no último minuto. Visitante sem login: nada é enviado.
(function () {
  'use strict';
  var INTERVALO_MS = 15000;
  var JANELA_INTERACAO_MS = 60000;
  var ultimaInteracao = Date.now();
  var ativo = true;
  var timer = null;

  function marcar() { ultimaInteracao = Date.now(); }
  ['scroll', 'keydown', 'click', 'touchstart', 'mousemove', 'wheel'].forEach(function (ev) {
    window.addEventListener(ev, marcar, { passive: true });
  });

  function enviar() {
    if (!ativo) return;
    if (!/(?:^|;\s*)aluno=1(?:;|$)/.test(document.cookie)) return;   // visitante: nada é enviado
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - ultimaInteracao > JANELA_INTERACAO_MS) return;
    fetch('/api/atividade', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caminho: location.pathname })
    }).then(function (r) {
      if (r.status === 401 || r.status === 404) parar();   // sem login ou API ausente
      return r.ok ? r.json() : null;
    }).then(function (d) {
      if (d && d.motivo === 'fora_do_curso') parar();      // página que não conta para disciplina do aluno
    }).catch(function () { /* rede instável: tenta no próximo ciclo */ });
  }

  function parar() { ativo = false; if (timer) clearInterval(timer); }

  timer = setInterval(enviar, INTERVALO_MS);
})();
