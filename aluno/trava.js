// Trava de navegação das páginas de disciplina.
// Inserida automaticamente pelo deploy (não é preciso editar as páginas).
// Sem o marcador de sessão do aluno, leva para a tela de login e volta depois para esta página.
// Observação: é uma trava de navegação; o conteúdo continua público no repositório do GitHub.
(function () {
  if (/^\/(professor|contato|sobre|privacidade|termos)\//.test(location.pathname)) return;   // painel (login Microsoft), contato, trajetória, privacidade e termos são públicos
  if (/(?:^|;\s*)aluno=1(?:;|$)/.test(document.cookie)) return;
  var aqui = location.pathname + location.search + location.hash;
  location.replace('/aluno/entrar.html?volta=' + encodeURIComponent(aqui));
})();
