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
SELECT t.id, t.semestre, t.nome, t.horario, t.inicio, t.fim, t.ativa, t.bonus_maximo,
       t.disciplina_id, t.instituicao_id, d.nome AS disciplina, i.sigla AS instituicao,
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
GROUP BY t.id, t.semestre, t.nome, t.horario, t.inicio, t.fim, t.ativa, t.bonus_maximo, t.disciplina_id, t.instituicao_id, d.nome, i.sigla
ORDER BY t.ativa DESC, t.semestre DESC, d.nome, t.nome`);
  return resposta(200, { turmas: r.recordset });
});

// Validação comum (criar e editar turma)
function dadosTurma(b) {
  const semestre = String(b.semestre || '').trim();
  const nome = String(b.nome || '').trim();
  const horario = String(b.horario || '').trim();
  if (!/^\d{4}\.[12]$/.test(semestre)) return { erro: 'Semestre no formato 2027.1.' };
  if (!nome || nome.length > 80) return { erro: 'Informe o nome da turma (até 80 caracteres).' };
  if (horario.length > 80) return { erro: 'Dia e turno com até 80 caracteres.' };
  const bonus = b.bonus_maximo === '' || b.bonus_maximo == null ? 0 : Number(b.bonus_maximo);
  if (!(bonus >= 0 && bonus <= 10)) return { erro: 'Bônus máximo entre 0 e 10 pontos.' };
  if (!Number(b.disciplina_id) || !Number(b.instituicao_id)) return { erro: 'Escolha a disciplina e a instituição.' };
  return { semestre, nome, horario: horario || null, bonus, disciplina_id: Number(b.disciplina_id), instituicao_id: Number(b.instituicao_id),
    inicio: b.inicio || null, fim: b.fim || null, ativa: b.ativa === false || b.ativa === 0 || b.ativa === '0' ? 0 : 1 };
}
const entradasTurma = (req, x) => req
  .input('d', sql.Int, x.disciplina_id).input('i', sql.Int, x.instituicao_id)
  .input('s', sql.Char(6), x.semestre).input('n', sql.NVarChar(80), x.nome).input('h', sql.NVarChar(80), x.horario)
  .input('ini', sql.Date, x.inicio).input('fim', sql.Date, x.fim).input('b', sql.Decimal(4, 2), x.bonus).input('at', sql.Bit, x.ativa);

// POST /api/prof/turmas/nova — cria turma
rota('profNovaTurma', ['POST'], 'prof/turmas/nova', async (request) => {
  const x = dadosTurma(await request.json().catch(() => ({})));
  if (x.erro) return resposta(400, x);
  const pool = await getPool();
  const r = await entradasTurma(pool.request(), x)
    .query(`INSERT INTO dbo.turma (disciplina_id, instituicao_id, semestre, nome, horario, inicio, fim, bonus_maximo)
            OUTPUT INSERTED.id VALUES (@d, @i, @s, @n, @h, @ini, @fim, @b)`);
  return resposta(201, { id: r.recordset[0].id });
});

// POST /api/prof/turmas/{id}/editar — altera a turma. A instituição só muda se a turma não tiver alunos
// (o aluno pertence a uma instituição; trocar a da turma deixaria a matrícula incoerente).
rota('profEditarTurma', ['POST'], 'prof/turmas/{id}/editar', async (request) => {
  const id = Number(request.params.id);
  const x = dadosTurma(await request.json().catch(() => ({})));
  if (x.erro) return resposta(400, x);
  const pool = await getPool();
  const r = await entradasTurma(pool.request().input('t', sql.Int, id), x).query(`
DECLARE @inst INT, @qtd INT;
SELECT @inst = instituicao_id FROM dbo.turma WHERE id = @t;
IF @inst IS NULL BEGIN SELECT 'nao_existe' AS r; RETURN; END
SELECT @qtd = COUNT(*) FROM dbo.matricula_turma WHERE turma_id = @t;
IF @inst <> @i AND @qtd > 0 BEGIN SELECT 'instituicao' AS r; RETURN; END
UPDATE dbo.turma SET disciplina_id = @d, instituicao_id = @i, semestre = @s, nome = @n, horario = @h,
       inicio = @ini, fim = @fim, bonus_maximo = @b, ativa = @at WHERE id = @t;
SELECT 'ok' AS r;`);
  const st = r.recordset[0].r;
  if (st === 'nao_existe') return resposta(404, { erro: 'Turma não encontrada.' });
  if (st === 'instituicao') return resposta(409, { erro: 'A turma já tem alunos: a instituição não pode ser trocada. Crie outra turma na nova instituição.' });
  return resposta(200, { ok: true });
});

// POST /api/prof/turmas/{id}/remover  { aluno_id } — tira o aluno da turma (o cadastro do aluno continua)
rota('profRemoverDaTurma', ['POST'], 'prof/turmas/{id}/remover', async (request) => {
  const b = await request.json().catch(() => ({}));
  const pool = await getPool();
  await pool.request().input('t', sql.Int, Number(request.params.id)).input('a', sql.Int, Number(b.aluno_id))
    .query('DELETE FROM dbo.matricula_turma WHERE turma_id = @t AND aluno_id = @a');
  return resposta(200, { ok: true });
});

// POST /api/prof/alunos/{id}/editar  { nome, matricula, email } — corrige o cadastro do aluno
rota('profEditarAluno', ['POST'], 'prof/alunos/{id}/editar', async (request) => {
  const b = await request.json().catch(() => ({}));
  const nome = String(b.nome || '').trim(), matricula = String(b.matricula || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  if (!nome || nome.length > 150) return resposta(400, { erro: 'Nome vazio ou longo demais.' });
  if (!matricula || matricula.length > 30) return resposta(400, { erro: 'Matrícula vazia ou longa demais.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return resposta(400, { erro: 'E-mail inválido (pode ficar em branco).' });
  const pool = await getPool();
  const r = await pool.request().input('a', sql.Int, Number(request.params.id)).input('n', sql.NVarChar(150), nome)
    .input('m', sql.VarChar(30), matricula).input('e', sql.VarChar(254), email || null).query(`
IF EXISTS (SELECT 1 FROM dbo.aluno x JOIN dbo.aluno y ON y.instituicao_id = x.instituicao_id
           WHERE x.id = @a AND y.matricula = @m AND y.id <> @a) BEGIN SELECT 'duplicada' AS r; RETURN; END
UPDATE dbo.aluno SET nome = @n, matricula = @m, email = @e WHERE id = @a;
SELECT IIF(@@ROWCOUNT = 1, 'ok', 'nao_existe') AS r;`);
  const st = r.recordset[0].r;
  if (st === 'duplicada') return resposta(409, { erro: 'Já existe outro aluno com essa matrícula na instituição.' });
  if (st === 'nao_existe') return resposta(404, { erro: 'Aluno não encontrado.' });
  return resposta(200, { ok: true });
});

// ---------- Instituições parceiras ----------
// GET /api/prof/instituicoes — com contagens; a exclusão só é possível sem turmas e sem alunos
rota('profInstituicoes', ['GET'], 'prof/instituicoes', async () => {
  const pool = await getPool();
  const r = await pool.request().query(`
SELECT i.id, i.sigla, i.nome,
       (SELECT COUNT(*) FROM dbo.turma t WHERE t.instituicao_id = i.id) AS turmas,
       (SELECT COUNT(*) FROM dbo.aluno a WHERE a.instituicao_id = i.id) AS alunos
FROM dbo.instituicao i ORDER BY i.nome`);
  return resposta(200, { instituicoes: r.recordset });
});

// POST /api/prof/instituicoes/salvar  { id?, sigla, nome }
rota('profInstituicaoSalvar', ['POST'], 'prof/instituicoes/salvar', async (request) => {
  const b = await request.json().catch(() => ({}));
  const sigla = String(b.sigla || '').trim();
  const nome = String(b.nome || '').trim();
  if (!/^[A-Za-z0-9À-ÿ .\-]{2,20}$/.test(sigla)) return resposta(400, { erro: 'Sigla de 2 a 20 caracteres (letras, números, espaço, ponto ou hífen).' });
  if (!nome || nome.length > 150) return resposta(400, { erro: 'Informe o nome da instituição (até 150 caracteres).' });
  const pool = await getPool();
  const r = await pool.request().input('id', sql.Int, Number(b.id) || null).input('s', sql.VarChar(20), sigla)
    .input('n', sql.NVarChar(150), nome).query(`
IF EXISTS (SELECT 1 FROM dbo.instituicao WHERE sigla = @s AND (@id IS NULL OR id <> @id)) BEGIN SELECT 'duplicada' AS r; RETURN; END
IF @id IS NULL INSERT INTO dbo.instituicao (sigla, nome) VALUES (@s, @n);
ELSE UPDATE dbo.instituicao SET sigla = @s, nome = @n WHERE id = @id;
SELECT 'ok' AS r;`);
  if (r.recordset[0].r === 'duplicada') return resposta(409, { erro: 'Já existe uma instituição com essa sigla.' });
  return resposta(200, { ok: true });
});

// POST /api/prof/instituicoes/{id}/excluir — só sem turmas e sem alunos
rota('profInstituicaoExcluir', ['POST'], 'prof/instituicoes/{id}/excluir', async (request) => {
  const pool = await getPool();
  const r = await pool.request().input('id', sql.Int, Number(request.params.id)).query(`
IF EXISTS (SELECT 1 FROM dbo.turma WHERE instituicao_id = @id) OR EXISTS (SELECT 1 FROM dbo.aluno WHERE instituicao_id = @id)
  BEGIN SELECT 'em_uso' AS r; RETURN; END
DELETE FROM dbo.instituicao WHERE id = @id;
SELECT IIF(@@ROWCOUNT = 1, 'ok', 'nao_existe') AS r;`);
  const st = r.recordset[0].r;
  if (st === 'em_uso') return resposta(409, { erro: 'A instituição tem turmas ou alunos cadastrados. Exclua ou mova as turmas e os alunos antes.' });
  if (st === 'nao_existe') return resposta(404, { erro: 'Instituição não encontrada.' });
  return resposta(200, { ok: true });
});

// GET /api/prof/turmas/{id}/alunos — alunos da turma com engajamento
rota('profAlunos', ['GET'], 'prof/turmas/{id}/alunos', async (request) => {
  const id = Number(request.params.id);
  const pool = await getPool();
  const r = await pool.request().input('t', sql.Int, id).query(`
DECLARE @dia DATE = CAST(DATEADD(HOUR, -3, SYSUTCDATETIME()) AS DATE);
SELECT a.id, a.matricula, a.nome, a.nome_social, a.email, a.status,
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

// POST /api/prof/turmas/{id}/importar — linhas "matrícula;nome" e, opcionalmente, ";e-mail" (aceita vírgula ou tabulação)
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
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { resultado.erros.push(`Linha ${n + 1}: e-mail inválido (${email}). O e-mail é opcional.`); continue; }
    const r = await pool.request()
      .input('i', sql.Int, inst).input('m', sql.VarChar(30), matricula)
      .input('n', sql.NVarChar(150), nome).input('e', sql.VarChar(254), email ? email.toLowerCase() : null)
      .input('t', sql.Int, id)
      .query(`
SET XACT_ABORT ON; BEGIN TRAN;
DECLARE @a INT, @novo BIT = 0, @mat BIT = 0;
SELECT @a = id FROM dbo.aluno WITH (UPDLOCK, HOLDLOCK) WHERE instituicao_id = @i AND matricula = @m;
IF @a IS NULL BEGIN
  INSERT INTO dbo.aluno (instituicao_id, matricula, nome, email) VALUES (@i, @m, @n, @e);
  SET @a = SCOPE_IDENTITY(); SET @novo = 1;
END ELSE
  UPDATE dbo.aluno SET nome = @n, email = ISNULL(@e, email) WHERE id = @a;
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
    // Redefinir = o aluno volta ao "Primeiro acesso" e cria nova senha conferindo matrícula e nome da lista.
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

// ---------- Alertas (fase F4) ----------
// Calculados na hora, a partir do registro de tempo ativo; nada é gravado nem penaliza o aluno.
// Acompanhamento: sem primeiro acesso; sem estudo há 7 dias; queda forte de uma semana para outra.
// Para revisar (padrões incomuns nos últimos 14 dias): teto diário atingido; estudo de madrugada;
// mais de 90 min seguidos num capítulo sem nenhuma pausa; vários capítulos no teto no mesmo dia;
// muitos capítulos "abertos" no mesmo dia com menos de 2 min cada (cobertura inflada).
// "Revisado" grava uma linha em dbo.alerta_engajamento (revisado = 1) e esconde aquela ocorrência.
const SQL_ALERTAS = `
DECLARE @dia DATE = CAST(DATEADD(HOUR, -3, SYSUTCDATETIME()) AS DATE);
DECLARE @ini DATE, @disc INT;
SELECT @ini = inicio, @disc = disciplina_id FROM dbo.turma WHERE id = @t;

WITH al AS (
  SELECT a.id, a.nome, a.matricula, a.status
  FROM dbo.matricula_turma mt JOIN dbo.aluno a ON a.id = mt.aluno_id
  WHERE mt.turma_id = @t AND a.status <> 'inativo'
),
atv AS (            -- atividade na disciplina da turma
  SELECT ad.*, c.tempo_estimado_min
  FROM dbo.atividade_diaria ad JOIN dbo.conteudo c ON c.id = ad.conteudo_id
  JOIN al ON al.id = ad.aluno_id
  WHERE c.disciplina_id = @disc AND (@ini IS NULL OR ad.dia >= @ini)
),
resumo AS (
  SELECT al.id,
         MAX(atv.dia) AS ultimo_dia,
         SUM(IIF(atv.dia > DATEADD(DAY, -7, @dia), atv.segundos_ativos, 0)) AS s7,
         SUM(IIF(atv.dia <= DATEADD(DAY, -7, @dia) AND atv.dia > DATEADD(DAY, -14, @dia), atv.segundos_ativos, 0)) AS s14
  FROM al LEFT JOIN atv ON atv.aluno_id = al.id
  GROUP BY al.id
),
total_dia AS (      -- teto diário vale para o aluno em todas as disciplinas
  SELECT ad.aluno_id, ad.dia, SUM(ad.segundos_ativos) AS s
  FROM dbo.atividade_diaria ad JOIN al ON al.id = ad.aluno_id
  WHERE ad.dia > DATEADD(DAY, -14, @dia)
  GROUP BY ad.aluno_id, ad.dia
),
recente AS (SELECT * FROM atv WHERE dia > DATEADD(DAY, -14, @dia)),
achados AS (
  SELECT al.id AS aluno_id, 'sem_primeiro_acesso' AS tipo, 'acompanhamento' AS nivel,
         N'Ainda não criou a senha (primeiro acesso pendente).' AS detalhe, 'pendente' AS chave
  FROM al WHERE al.status = 'pendente'
  UNION ALL
  SELECT al.id, 'sem_estudo_7d', 'acompanhamento',
         IIF(r.ultimo_dia IS NULL, N'Nenhum estudo registrado nesta disciplina.',
             CONCAT(N'Último estudo em ', CONVERT(VARCHAR(10), r.ultimo_dia, 103), '.')),
         CONCAT('ultimo:', ISNULL(CONVERT(VARCHAR(10), r.ultimo_dia, 23), 'nunca'))
  FROM al JOIN resumo r ON r.id = al.id
  WHERE al.status = 'ativo' AND (@ini IS NULL OR @ini <= DATEADD(DAY, -7, @dia))
    AND (r.ultimo_dia IS NULL OR r.ultimo_dia <= DATEADD(DAY, -7, @dia))
  UNION ALL
  SELECT al.id, 'queda', 'acompanhamento',
         CONCAT(N'Estudou ', r.s7 / 60, N' min nos últimos 7 dias, contra ', r.s14 / 60, N' min na semana anterior.'),
         CONCAT('semana:', CONVERT(VARCHAR(10), @dia, 23))
  FROM al JOIN resumo r ON r.id = al.id
  WHERE r.s14 >= 3600 AND r.s7 < r.s14 * 0.3 AND r.ultimo_dia > DATEADD(DAY, -7, @dia)
  UNION ALL
  SELECT x.aluno_id, 'teto_diario', 'revisar',
         CONCAT(N'Atingiu o teto de 3 h por dia em ', x.n, N' dia(s); o último em ', CONVERT(VARCHAR(10), x.ult, 103), '.'),
         CONCAT('teto:', CONVERT(VARCHAR(10), x.ult, 23))
  FROM (SELECT aluno_id, COUNT(*) AS n, MAX(dia) AS ult FROM total_dia WHERE s >= 10500 GROUP BY aluno_id) x
  UNION ALL
  SELECT x.aluno_id, 'madrugada', 'revisar',
         CONCAT(N'Estudo registrado entre 1 h e 5 h em ', x.n, N' dia(s); o último em ', CONVERT(VARCHAR(10), x.ult, 103), '.'),
         CONCAT('madrugada:', CONVERT(VARCHAR(10), x.ult, 23))
  FROM (SELECT aluno_id, COUNT(DISTINCT dia) AS n, MAX(dia) AS ult FROM recente
        WHERE DATEPART(HOUR, DATEADD(HOUR, -3, ultimo_sinal)) BETWEEN 1 AND 4
           OR DATEPART(HOUR, DATEADD(HOUR, -3, primeiro_sinal)) BETWEEN 1 AND 4
        GROUP BY aluno_id) x
  UNION ALL
  SELECT x.aluno_id, 'sem_pausa', 'revisar',
         CONCAT(x.n, N' registro(s) com mais de 90 min seguidos no mesmo capítulo sem nenhuma pausa; o último em ',
                CONVERT(VARCHAR(10), x.ult, 103), '.'),
         CONCAT('sem_pausa:', CONVERT(VARCHAR(10), x.ult, 23))
  FROM (SELECT aluno_id, COUNT(*) AS n, MAX(dia) AS ult FROM recente
        WHERE DATEDIFF(MINUTE, primeiro_sinal, ultimo_sinal) >= 90
          AND sinais * 15 >= 0.9 * DATEDIFF(SECOND, primeiro_sinal, ultimo_sinal)
        GROUP BY aluno_id) x
  UNION ALL
  SELECT x.aluno_id, 'capitulos_no_teto', 'revisar',
         CONCAT(x.maxn, N' capítulos chegaram ao teto de tempo no mesmo dia (', CONVERT(VARCHAR(10), x.ult, 103), ').'),
         CONCAT('capitulos:', CONVERT(VARCHAR(10), x.ult, 23))
  FROM (SELECT aluno_id, MAX(n) AS maxn, MAX(dia) AS ult FROM (
          SELECT aluno_id, dia, COUNT(*) AS n FROM recente
          WHERE segundos_ativos >= tempo_estimado_min * 90 GROUP BY aluno_id, dia HAVING COUNT(*) >= 4) d
        GROUP BY aluno_id) x
  UNION ALL
  SELECT x.aluno_id, 'capitulos_rapidos', 'revisar',
         CONCAT(x.maxn, N' capítulos abertos no mesmo dia com menos de 2 min cada (', CONVERT(VARCHAR(10), x.ult, 103), ').'),
         CONCAT('rapidos:', CONVERT(VARCHAR(10), x.ult, 23))
  FROM (SELECT aluno_id, MAX(n) AS maxn, MAX(dia) AS ult FROM (
          SELECT aluno_id, dia, COUNT(*) AS n FROM recente
          WHERE segundos_ativos < 120 GROUP BY aluno_id, dia HAVING COUNT(*) >= 5) d
        GROUP BY aluno_id) x
)
SELECT ac.aluno_id, al.nome, al.matricula, ac.tipo, ac.nivel, ac.detalhe, ac.chave
FROM achados ac JOIN al ON al.id = ac.aluno_id
WHERE NOT EXISTS (SELECT 1 FROM dbo.alerta_engajamento r
                  WHERE r.aluno_id = ac.aluno_id AND r.tipo = ac.tipo AND r.detalhe = ac.chave AND r.revisado = 1)
ORDER BY IIF(ac.nivel = 'revisar', 0, 1), al.nome, ac.tipo;`;

// GET /api/prof/turmas/{id}/alertas
rota('profAlertas', ['GET'], 'prof/turmas/{id}/alertas', async (request) => {
  const pool = await getPool();
  const r = await pool.request().input('t', sql.Int, Number(request.params.id)).query(SQL_ALERTAS);
  return resposta(200, { alertas: r.recordset });
});

// POST /api/prof/alertas/revisar  { aluno_id, tipo, chave } — esconde aquela ocorrência
rota('profAlertaRevisar', ['POST'], 'prof/alertas/revisar', async (request) => {
  const b = await request.json().catch(() => ({}));
  const tipos = ['sem_primeiro_acesso', 'sem_estudo_7d', 'queda', 'teto_diario', 'madrugada', 'sem_pausa', 'capitulos_no_teto', 'capitulos_rapidos'];
  const chave = String(b.chave || '').slice(0, 60);
  if (!tipos.includes(b.tipo) || !chave || !Number(b.aluno_id)) return resposta(400, { erro: 'Alerta inválido.' });
  const pool = await getPool();
  await pool.request().input('a', sql.Int, Number(b.aluno_id)).input('tp', sql.VarChar(40), b.tipo)
    .input('c', sql.NVarChar(400), chave)
    .query(`IF NOT EXISTS (SELECT 1 FROM dbo.alerta_engajamento WHERE aluno_id = @a AND tipo = @tp AND detalhe = @c AND revisado = 1)
            INSERT INTO dbo.alerta_engajamento (aluno_id, tipo, detalhe, revisado) VALUES (@a, @tp, @c, 1);`);
  return resposta(200, { ok: true });
});

// ---------- Disciplinas e conteúdos (o que conta para o engajamento) ----------
// GET /api/prof/disciplinas — disciplinas com a quantidade de conteúdos cadastrados
rota('profDisciplinas', ['GET'], 'prof/disciplinas', async () => {
  const pool = await getPool();
  const r = await pool.request().query(`
SELECT d.id, d.codigo, d.nome, d.pagina, COUNT(c.id) AS conteudos, ISNULL(SUM(c.tempo_estimado_min), 0) AS minutos
FROM dbo.disciplina d LEFT JOIN dbo.conteudo c ON c.disciplina_id = d.id
GROUP BY d.id, d.codigo, d.nome, d.pagina ORDER BY d.nome`);
  return resposta(200, { disciplinas: r.recordset });
});

// POST /api/prof/disciplinas/salvar  { codigo, nome, pagina } — cria ou atualiza pelo código
rota('profDisciplinaSalvar', ['POST'], 'prof/disciplinas/salvar', async (request) => {
  const b = await request.json().catch(() => ({}));
  const codigo = String(b.codigo || '').trim().toUpperCase();
  const nome = String(b.nome || '').trim();
  const pagina = String(b.pagina || '').trim();
  if (!/^[A-Z0-9_-]{2,30}$/.test(codigo)) return resposta(400, { erro: 'Código de 2 a 30 caracteres (letras, números, - ou _).' });
  if (!nome || nome.length > 150) return resposta(400, { erro: 'Informe o nome da disciplina (até 150 caracteres).' });
  if (pagina && !/^\/[^\s]{1,199}$/.test(pagina)) return resposta(400, { erro: 'A página deve começar com / (ex.: /gaal.html).' });
  const pool = await getPool();
  const r = await pool.request().input('c', sql.VarChar(30), codigo).input('n', sql.NVarChar(150), nome)
    .input('p', sql.VarChar(200), pagina || null).query(`
SET XACT_ABORT ON; BEGIN TRAN;
DECLARE @id INT;
SELECT @id = id FROM dbo.disciplina WITH (UPDLOCK, HOLDLOCK) WHERE codigo = @c;
IF @id IS NULL BEGIN INSERT INTO dbo.disciplina (codigo, nome, pagina) VALUES (@c, @n, @p); SET @id = SCOPE_IDENTITY(); SELECT @id AS id, 1 AS nova; END
ELSE BEGIN UPDATE dbo.disciplina SET nome = @n, pagina = @p WHERE id = @id; SELECT @id AS id, 0 AS nova; END
COMMIT;`);
  return resposta(200, r.recordset[0]);
});

// POST /api/prof/disciplinas/{id}/editar  { codigo, nome, pagina } — edita a disciplina (inclusive o código)
rota('profDisciplinaEditar', ['POST'], 'prof/disciplinas/{id}/editar', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const codigo = String(b.codigo || '').trim().toUpperCase();
  const nome = String(b.nome || '').trim();
  const pagina = String(b.pagina || '').trim();
  if (!/^[A-Z0-9_-]{2,30}$/.test(codigo)) return resposta(400, { erro: 'Código de 2 a 30 caracteres (letras, números, - ou _).' });
  if (!nome || nome.length > 150) return resposta(400, { erro: 'Informe o nome da disciplina (até 150 caracteres).' });
  if (pagina && !/^\/[^\s]{1,199}$/.test(pagina)) return resposta(400, { erro: 'A página deve começar com / (ex.: /gaal.html).' });
  const pool = await getPool();
  const r = await pool.request().input('id', sql.Int, id).input('c', sql.VarChar(30), codigo).input('n', sql.NVarChar(150), nome)
    .input('p', sql.VarChar(200), pagina || null).query(`
SET XACT_ABORT ON; BEGIN TRAN;
IF NOT EXISTS (SELECT 1 FROM dbo.disciplina WHERE id = @id) BEGIN ROLLBACK; SELECT 'nao' AS r; RETURN; END
IF EXISTS (SELECT 1 FROM dbo.disciplina WITH (UPDLOCK, HOLDLOCK) WHERE codigo = @c AND id <> @id) BEGIN ROLLBACK; SELECT 'dup' AS r; RETURN; END
UPDATE dbo.disciplina SET codigo = @c, nome = @n, pagina = @p WHERE id = @id;
COMMIT; SELECT 'ok' AS r;`);
  const x = r.recordset[0].r;
  if (x === 'nao') return resposta(404, { erro: 'Disciplina não encontrada.' });
  if (x === 'dup') return resposta(400, { erro: 'Já existe outra disciplina com esse código.' });
  return resposta(200, { ok: true });
});

// GET /api/prof/disciplinas/{id}/conteudos — lista os conteúdos da disciplina
rota('profConteudosListar', ['GET'], 'prof/disciplinas/{id}/lista', async (request) => {
  const pool = await getPool();
  const r = await pool.request().input('d', sql.Int, Number(request.params.id)).query(`
SELECT id, caminho, titulo, tempo_estimado_min FROM dbo.conteudo WHERE disciplina_id = @d ORDER BY caminho`);
  return resposta(200, { conteudos: r.recordset });
});

// POST /api/prof/conteudos/{id}/editar  { caminho, titulo, minutos } — edita um conteúdo cadastrado
rota('profConteudoEditar', ['POST'], 'prof/conteudos/{id}/editar', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const caminho = String(b.caminho || '').trim().replace(/^https?:\/\/[^/]+/i, '');
  const titulo = String(b.titulo || '').trim();
  const minutos = Number(b.minutos);
  if (!/^\/[^\s?#]{1,299}$/.test(caminho)) return resposta(400, { erro: 'Caminho inválido (comece com /).' });
  if (!titulo || titulo.length > 200) return resposta(400, { erro: 'Título vazio ou longo demais (até 200 caracteres).' });
  if (!(minutos >= 5 && minutos <= 300)) return resposta(400, { erro: 'Tempo estimado entre 5 e 300 minutos.' });
  const pool = await getPool();
  const r = await pool.request().input('id', sql.Int, id).input('c', sql.VarChar(300), caminho)
    .input('t', sql.NVarChar(200), titulo).input('m', sql.SmallInt, minutos).query(`
SET XACT_ABORT ON; BEGIN TRAN;
IF NOT EXISTS (SELECT 1 FROM dbo.conteudo WHERE id = @id) BEGIN ROLLBACK; SELECT 'nao' AS r; RETURN; END
IF EXISTS (SELECT 1 FROM dbo.conteudo WITH (UPDLOCK, HOLDLOCK) WHERE caminho = @c AND id <> @id) BEGIN ROLLBACK; SELECT 'dup' AS r; RETURN; END
UPDATE dbo.conteudo SET caminho = @c, titulo = @t, tempo_estimado_min = @m WHERE id = @id;
COMMIT; SELECT 'ok' AS r;`);
  const x = r.recordset[0].r;
  if (x === 'nao') return resposta(404, { erro: 'Conteúdo não encontrado.' });
  if (x === 'dup') return resposta(400, { erro: 'Esse caminho já está cadastrado em outro conteúdo.' });
  return resposta(200, { ok: true });
});

// POST /api/prof/disciplinas/{id}/conteudos  { linhas: "caminho;título;minutos" } — cria ou atualiza pelo caminho
rota('profConteudos', ['POST'], 'prof/disciplinas/{id}/conteudos', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const linhas = String(b.linhas || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!linhas.length) return resposta(400, { erro: 'Cole ao menos uma linha.' });
  if (linhas.length > 200) return resposta(400, { erro: 'No máximo 200 linhas por vez.' });
  const pool = await getPool();
  const d = await pool.request().input('d', sql.Int, id).query('SELECT id FROM dbo.disciplina WHERE id = @d');
  if (!d.recordset[0]) return resposta(404, { erro: 'Disciplina não encontrada.' });
  const res = { novos: 0, atualizados: 0, erros: [] };
  for (const [n, linha] of linhas.entries()) {
    const sep = linha.includes('\t') ? '\t' : ';';
    const [caminhoBruto = '', titulo = '', minutosTxt = ''] = linha.split(sep).map((c) => c.trim());
    const caminho = caminhoBruto.replace(/^https?:\/\/[^/]+/i, '');
    const minutos = minutosTxt ? Number(minutosTxt) : 30;
    if (n === 0 && /caminho/i.test(caminho)) continue;              // cabeçalho
    if (!/^\/[^\s?#]{1,299}$/.test(caminho)) { res.erros.push(`Linha ${n + 1}: caminho inválido (comece com /).`); continue; }
    if (!titulo || titulo.length > 200) { res.erros.push(`Linha ${n + 1}: título vazio ou longo demais.`); continue; }
    if (!(minutos >= 5 && minutos <= 300)) { res.erros.push(`Linha ${n + 1}: tempo estimado entre 5 e 300 minutos.`); continue; }
    const r = await pool.request().input('d', sql.Int, id).input('c', sql.VarChar(300), caminho)
      .input('t', sql.NVarChar(200), titulo).input('m', sql.SmallInt, minutos).query(`
SET XACT_ABORT ON; BEGIN TRAN;
DECLARE @outra INT, @existe INT;
SELECT @existe = id, @outra = IIF(disciplina_id <> @d, 1, 0) FROM dbo.conteudo WITH (UPDLOCK, HOLDLOCK) WHERE caminho = @c;
IF @existe IS NULL BEGIN INSERT INTO dbo.conteudo (disciplina_id, caminho, titulo, tempo_estimado_min) VALUES (@d, @c, @t, @m); SELECT 'novo' AS r; END
ELSE IF @outra = 1 SELECT 'outra' AS r;
ELSE BEGIN UPDATE dbo.conteudo SET titulo = @t, tempo_estimado_min = @m WHERE id = @existe; SELECT 'atualizado' AS r; END
COMMIT;`);
    const x = r.recordset[0].r;
    if (x === 'novo') res.novos++; else if (x === 'atualizado') res.atualizados++;
    else res.erros.push(`Linha ${n + 1}: ${caminho} já pertence a outra disciplina.`);
  }
  return resposta(200, res);
});
