// Painel do professor (fase F3): turmas, importação de alunos, engajamento e ações por aluno.
// Acesso: login Microsoft do próprio Static Web Apps (/.auth/login/aad) + e-mail listado na
// variável PROFESSOR_EMAILS (separados por vírgula). Nada de conta nova.
const { app } = require('@azure/functions');
const { sql, getPool } = require('../db');

function resposta(status, corpo, headers = {}) {
  return { status, jsonBody: corpo, headers: { 'Cache-Control': 'no-store', ...headers } };
}

function principal(request) {
  const h = request.headers.get('x-ms-client-principal');
  if (!h) return null;
  try { return JSON.parse(Buffer.from(h, 'base64').toString('utf8')); } catch (_) { return null; }
}

const lista = (v) => String(v || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

// O Static Web Apps às vezes informa no userDetails um nome curto em vez do e-mail;
// por isso o professor também é reconhecido pelo identificador fixo da conta (PROFESSOR_IDS).
function emailProfessor(request) {
  const p = principal(request);
  if (!p || p.identityProvider !== 'aad') return null;
  const email = String(p.userDetails || '').trim().toLowerCase();
  const id = String(p.userId || '').trim().toLowerCase();
  if (email && lista(process.env.PROFESSOR_EMAILS).includes(email)) return email;
  if (id && lista(process.env.PROFESSOR_IDS).includes(id)) return email || id;
  return null;
}

// Envolve cada rota: confere o professor antes de tocar no banco.
function rota(nome, metodos, caminho, fn) {
  app.http(nome, {
    methods: metodos, authLevel: 'anonymous', route: caminho,
    handler: async (request, context) => {
      const email = emailProfessor(request);
      if (!email) return resposta(403, { erro: 'Acesso restrito ao professor.' });
      try { return await fn(request, context, email); } catch (err) {
        context.error(err);
        return resposta(500, { erro: 'Serviço indisponível no momento. Tente novamente em instantes.' });
      }
    },
  });
}

// GET /api/prof/me — sem banco: diz se quem está logado é o professor
app.http('profMe', {
  methods: ['GET'], authLevel: 'anonymous', route: 'prof/me',
  handler: async (request) => {
    const p = principal(request);
    const email = emailProfessor(request);
    return resposta(200, { logado: !!p, usuario: p ? p.userDetails : null, id: p ? p.userId : null, professor: !!email });
  },
});

// GET /api/prof/opcoes — instituições e disciplinas para os formulários
rota('profOpcoes', ['GET'], 'prof/opcoes', async () => {
  const pool = await getPool();
  const i = await pool.request().query('SELECT id, sigla, nome FROM dbo.instituicao ORDER BY nome');
  const d = await pool.request().query('SELECT id, codigo, nome FROM dbo.disciplina ORDER BY nome');
  return resposta(200, { instituicoes: i.recordset, disciplinas: d.recordset });
});

// GET /api/prof/turmas — turmas com contagens e média do índice
rota('profTurmas', ['GET'], 'prof/turmas', async () => {
  const pool = await getPool();
  const r = await pool.request().query(`
SELECT t.id, t.semestre, t.nome, t.inicio, t.fim, t.ativa, t.bonus_maximo,
       d.nome AS disciplina, i.sigla AS instituicao,
       COUNT(mt.aluno_id) AS alunos,
       SUM(IIF(a.status = 'ativo', 1, 0)) AS ativos,
       SUM(IIF(a.status = 'pendente', 1, 0)) AS pendentes,
       CAST(AVG(CAST(v.indice AS DECIMAL(6,2))) AS DECIMAL(5,1)) AS indice_medio
FROM dbo.turma t
JOIN dbo.disciplina d ON d.id = t.disciplina_id
JOIN dbo.instituicao i ON i.id = t.instituicao_id
LEFT JOIN dbo.matricula_turma mt ON mt.turma_id = t.id
LEFT JOIN dbo.aluno a ON a.id = mt.aluno_id
LEFT JOIN dbo.vw_indice_engajamento v ON v.turma_id = t.id AND v.aluno_id = mt.aluno_id
GROUP BY t.id, t.semestre, t.nome, t.inicio, t.fim, t.ativa, t.bonus_maximo, d.nome, i.sigla
ORDER BY t.ativa DESC, t.semestre DESC, d.nome, t.nome`);
  return resposta(200, { turmas: r.recordset });
});

// POST /api/prof/turmas — cria turma
rota('profNovaTurma', ['POST'], 'prof/turmas/nova', async (request) => {
  const b = await request.json().catch(() => ({}));
  const semestre = String(b.semestre || '').trim();
  const nome = String(b.nome || '').trim();
  if (!/^\d{4}\.[12]$/.test(semestre)) return resposta(400, { erro: 'Semestre no formato 2027.1.' });
  if (!nome || nome.length > 80) return resposta(400, { erro: 'Informe o nome da turma (até 80 caracteres).' });
  const bonus = b.bonus_maximo === '' || b.bonus_maximo == null ? 0 : Number(b.bonus_maximo);
  if (!(bonus >= 0 && bonus <= 10)) return resposta(400, { erro: 'Bônus máximo entre 0 e 10 pontos.' });
  const pool = await getPool();
  const r = await pool.request()
    .input('d', sql.Int, Number(b.disciplina_id)).input('i', sql.Int, Number(b.instituicao_id))
    .input('s', sql.Char(6), semestre).input('n', sql.NVarChar(80), nome)
    .input('ini', sql.Date, b.inicio || null).input('fim', sql.Date, b.fim || null)
    .input('b', sql.Decimal(4, 2), bonus)
    .query(`INSERT INTO dbo.turma (disciplina_id, instituicao_id, semestre, nome, inicio, fim, bonus_maximo)
            OUTPUT INSERTED.id VALUES (@d, @i, @s, @n, @ini, @fim, @b)`);
  return resposta(201, { id: r.recordset[0].id });
});

// GET /api/prof/turmas/{id}/alunos — alunos da turma com engajamento
rota('profAlunos', ['GET'], 'prof/turmas/{id}/alunos', async (request) => {
  const id = Number(request.params.id);
  const pool = await getPool();
  const r = await pool.request().input('t', sql.Int, id).query(`
DECLARE @dia DATE = CAST(DATEADD(HOUR, -3, SYSUTCDATETIME()) AS DATE);
SELECT a.id, a.matricula, a.nome, a.email, a.status,
       IIF(a.bloqueado_ate > SYSUTCDATETIME(), 1, 0) AS bloqueado,
       ISNULL(v.indice, 0) AS indice,
       ISNULL(x.minutos_total, 0) AS minutos_total, ISNULL(x.minutos_7dias, 0) AS minutos_7dias,
       ISNULL(x.conteudos, 0) AS conteudos_acessados, x.ultimo_acesso,
       (SELECT COUNT(*) FROM dbo.alerta_engajamento al WHERE al.aluno_id = a.id AND al.revisado = 0) AS alertas
FROM dbo.matricula_turma mt
JOIN dbo.turma t ON t.id = mt.turma_id
JOIN dbo.aluno a ON a.id = mt.aluno_id
LEFT JOIN dbo.vw_indice_engajamento v ON v.turma_id = t.id AND v.aluno_id = a.id
OUTER APPLY (
  SELECT SUM(ad.segundos_ativos) / 60 AS minutos_total,
         SUM(IIF(ad.dia > DATEADD(DAY, -7, @dia), ad.segundos_ativos, 0)) / 60 AS minutos_7dias,
         COUNT(DISTINCT ad.conteudo_id) AS conteudos, MAX(ad.ultimo_sinal) AS ultimo_acesso
  FROM dbo.atividade_diaria ad JOIN dbo.conteudo c ON c.id = ad.conteudo_id
  WHERE ad.aluno_id = a.id AND c.disciplina_id = t.disciplina_id AND (t.inicio IS NULL OR ad.dia >= t.inicio)
) x
WHERE mt.turma_id = @t
ORDER BY a.nome`);
  return resposta(200, { alunos: r.recordset });
});

// GET /api/prof/turmas/{id}/csv — exportação para planilha (separador ;)
rota('profCsv', ['GET'], 'prof/turmas/{id}/csv', async (request) => {
  const id = Number(request.params.id);
  const pool = await getPool();
  const r = await pool.request().input('t', sql.Int, id).query(`
SELECT a.matricula, a.nome, a.email, a.status, ISNULL(v.indice, 0) AS indice,
       CAST(ISNULL(v.indice, 0) / 100.0 * t.bonus_maximo AS DECIMAL(4,2)) AS bonus
FROM dbo.matricula_turma mt JOIN dbo.turma t ON t.id = mt.turma_id
JOIN dbo.aluno a ON a.id = mt.aluno_id
LEFT JOIN dbo.vw_indice_engajamento v ON v.turma_id = t.id AND v.aluno_id = a.id
WHERE mt.turma_id = @t ORDER BY a.nome`);
  const esc = (v) => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const linhas = ['matricula;nome;email;situacao;indice;bonus']
    .concat(r.recordset.map((x) => [x.matricula, x.nome, x.email, x.status,
      String(x.indice).replace('.', ','), String(x.bonus).replace('.', ',')].map(esc).join(';')));
  return {
    status: 200, body: '﻿' + linhas.join('\r\n'),
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="turma-${id}.csv"` },
  };
});

// POST /api/prof/turmas/{id}/importar — linhas "matrícula;nome;e-mail" (também aceita vírgula ou tabulação)
rota('profImportar', ['POST'], 'prof/turmas/{id}/importar', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const texto = String(b.linhas || '');
  const linhas = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!linhas.length) return resposta(400, { erro: 'Cole ao menos uma linha.' });
  if (linhas.length > 300) return resposta(400, { erro: 'No máximo 300 linhas por importação.' });

  const pool = await getPool();
  const t = await pool.request().input('t', sql.Int, id).query('SELECT instituicao_id FROM dbo.turma WHERE id = @t');
  if (!t.recordset[0]) return resposta(404, { erro: 'Turma não encontrada.' });
  const inst = t.recordset[0].instituicao_id;

  const resultado = { novos: 0, atualizados: 0, matriculados: 0, erros: [] };
  for (const [n, linha] of linhas.entries()) {
    const sep = linha.includes('\t') ? '\t' : linha.includes(';') ? ';' : ',';
    const [matricula = '', nome = '', email = ''] = linha.split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (n === 0 && /matr/i.test(matricula)) continue;           // cabeçalho
    if (!matricula || matricula.length > 30) { resultado.erros.push(`Linha ${n + 1}: matrícula vazia ou longa demais.`); continue; }
    if (!nome || nome.length > 150) { resultado.erros.push(`Linha ${n + 1}: nome vazio ou longo demais.`); continue; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { resultado.erros.push(`Linha ${n + 1}: e-mail inválido (${email || 'vazio'}).`); continue; }
    const r = await pool.request()
      .input('i', sql.Int, inst).input('m', sql.VarChar(30), matricula)
      .input('n', sql.NVarChar(150), nome).input('e', sql.VarChar(254), email.toLowerCase())
      .input('t', sql.Int, id)
      .query(`
SET XACT_ABORT ON; BEGIN TRAN;
DECLARE @a INT, @novo BIT = 0, @mat BIT = 0;
SELECT @a = id FROM dbo.aluno WITH (UPDLOCK, HOLDLOCK) WHERE instituicao_id = @i AND matricula = @m;
IF @a IS NULL BEGIN
  INSERT INTO dbo.aluno (instituicao_id, matricula, nome, email) VALUES (@i, @m, @n, @e);
  SET @a = SCOPE_IDENTITY(); SET @novo = 1;
END ELSE
  UPDATE dbo.aluno SET nome = @n, email = @e WHERE id = @a;
IF NOT EXISTS (SELECT 1 FROM dbo.matricula_turma WHERE aluno_id = @a AND turma_id = @t) BEGIN
  INSERT INTO dbo.matricula_turma (aluno_id, turma_id) VALUES (@a, @t); SET @mat = 1;
END
COMMIT;
SELECT @novo AS novo, @mat AS matriculado;`);
    const x = r.recordset[0];
    if (x.novo) resultado.novos++; else resultado.atualizados++;
    if (x.matriculado) resultado.matriculados++;
  }
  return resposta(200, resultado);
});

// POST /api/prof/alunos/{id}/acao — { acao: "inativar" | "reativar" | "redefinir" }
rota('profAcaoAluno', ['POST'], 'prof/alunos/{id}/acao', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const consultas = {
    inativar: `UPDATE dbo.aluno SET status = 'inativo' WHERE id = @a; DELETE FROM dbo.sessao WHERE aluno_id = @a;`,
    reativar: `UPDATE dbo.aluno SET status = IIF(senha_hash IS NULL, 'pendente', 'ativo'),
                 tentativas_falhas = 0, bloqueado_ate = NULL WHERE id = @a;`,
    // Redefinir = o aluno volta ao "Primeiro acesso" e cria nova senha conferindo o e-mail da lista.
    redefinir: `UPDATE dbo.aluno SET status = 'pendente', senha_hash = NULL, senha_definida_em = NULL,
                  tentativas_falhas = 0, bloqueado_ate = NULL WHERE id = @a;
                DELETE FROM dbo.sessao WHERE aluno_id = @a;`,
  };
  const q = consultas[b.acao];
  if (!q) return resposta(400, { erro: 'Ação inválida.' });
  const pool = await getPool();
  await pool.request().input('a', sql.Int, id).query(q);
  return resposta(200, { ok: true });
});
