/* Tema claro/escuro: usa o padrão da página (data-tema-padrao) ou o do sistema até o visitante escolher; a escolha fica neste navegador. */
(function () {
  var raiz = document.documentElement, chave = 'tema', escolhido = null;
  try { escolhido = localStorage.getItem(chave); } catch (e) {}
  var escuro = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function atual() { return escolhido || raiz.getAttribute('data-tema-padrao') || (escuro && escuro.matches ? 'dark' : 'light'); }
  raiz.setAttribute('data-theme', atual());
  var SOL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var LUA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';
  function iniciar() {
    var b = document.querySelector('.pc-theme');
    if (!b) {
      var h = document.querySelector('header');
      if (!h) return;
      b = document.createElement('button');
      b.className = 'pc-theme';
      h.appendChild(b);
    }
    b.type = 'button';
    function pinta() {
      var e = raiz.getAttribute('data-theme') === 'dark';
      b.innerHTML = e ? SOL : LUA;
      b.setAttribute('aria-label', e ? 'Usar tema claro' : 'Usar tema escuro');
      b.title = b.getAttribute('aria-label');
    }
    pinta();
    b.addEventListener('click', function () {
      escolhido = raiz.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(chave, escolhido); } catch (e) {}
      raiz.setAttribute('data-theme', escolhido);
      pinta();
    });
    if (escuro && escuro.addEventListener) escuro.addEventListener('change', function () {
      if (!escolhido) { raiz.setAttribute('data-theme', atual()); pinta(); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
