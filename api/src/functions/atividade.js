// Engajamento dos alunos (fase F4): sinais de tempo ativo e índice por turma.
// Regras contra "ganhar ponto à toa":
//  - o navegador só envia sinal com a aba visível e com interação real no último minuto;
//  - o servidor credita no máximo 15 s por sinal e ignora sinais com menos de 12 s
//    desde o último sinal do aluno (várias abas abertas não multiplicam o tempo);
//  - teto por conteúdo e por dia = 1,5 x tempo estimado do conteúdo;
//  - teto diário geral = 3 h;
//  - só conta conteúdo liberado de disciplina em que o aluno está matriculado.
const { app } = require('@azure/functions');
const crypto = require('crypto');
const { sql, getPool } = require('../db');

const CREDITO_MAX_S = 15;
const INTERVALO_MIN_S = 12;
const TETO_DIARIO_S = 3 * 3600;

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

function lerCookie(request, nome) {
  const c = request.headers.get('cookie') || '';
  const m = c.split(';').map((s) => s.trim()).find((s) => s.startsWith(nome + '='));
  return m ? decodeURIComponent(m.slice(nome.length + 1)) : null;
}

function resposta(status, corpo) {
  return { status, jsonBody: corpo, headers: { 'Cache-Control': 'no-store' } };
}

async function alunoIdDaSessao(pool, request) {
  const token = lerCookie(request, 'sessao');
  if (!token) return null;
  const r = await pool.request()
    .input('h', sql.Char(64), sha256(token))
    .query(`SELECT a.id FROM dbo.sessao s JOIN dbo.aluno a ON a.id = s.aluno_id
            WHERE s.token_hash = @h AND s.expira_em > SYSUTCDATETIME() AND a.status = 'ativo'`);
  return r.recordset[0] ? r.recordset[0].id : null;
}

function normalizarCaminho(c) {
  let p = String(c || '').split('#')[0].split('?')[0].trim();
  if (!p.startsWith('/') || p.length > 300) return null;
  if (p.endsWith('/')) p += 'index.html';
  return p;
}

// POST /api/atividade  { caminho: "/arq_aulas/cap1.html" }
app.http('atividade', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'atividade',
  handler: async (request, context) => {
    try {
      const corpo = await request.json().catch(() => ({}));
      const caminho = normalizarCaminho(corpo.caminho);
      if (!caminho) return resposta(400, { erro: 'Caminho inválido.' });

      if (!lerCookie(request, 'sessao')) return resposta(401, { erro: 'Sem sessão.' });  // não acorda o banco
      const pool = await getPool();
      const alunoId = await alunoIdDaSessao(pool, request);
      if (!alunoId) return resposta(401, { erro: 'Sessão expirada.' });

      const r = await pool.request()
        .input('a', sql.Int, alunoId)
        .input('caminho', sql.VarChar(300), caminho)
        .input('cmax', sql.Int, CREDITO_MAX_S)
        .input('imin', sql.Int, INTERVALO_MIN_S)
        .input('tetodia', sql.Int, TETO_DIARIO_S)
        .query(`
SET XACT_ABORT ON;
DECLARE @agora DATETIME2 = SYSUTCDATETIME();
DECLARE @dia DATE = CAST(DATEADD(HOUR, -3, @agora) AS DATE);   -- dia no horário de Brasília

DECLARE @conteudo INT, @teto INT;
SELECT TOP 1 @conteudo = c.id, @teto = c.tempo_estimado_min * 90      -- 1,5 x estimado, em segundos
FROM dbo.conteudo c
JOIN dbo.turma t ON t.disciplina_id = c.disciplina_id AND t.ativa = 1
JOIN dbo.matricula_turma mt ON mt.turma_id = t.id AND mt.aluno_id = @a
WHERE c.caminho = @caminho
  AND (c.liberado_em IS NULL OR c.liberado_em <= @dia);

IF @conteudo IS NULL BEGIN SELECT 0 AS creditado, 'fora_do_curso' AS motivo; RETURN; END

BEGIN TRAN;
DECLARE @ultimo DATETIME2, @totalDia INT;
SELECT @ultimo = MAX(ultimo_sinal), @totalDia = ISNULL(SUM(segundos_ativos), 0)
FROM dbo.atividade_diaria WITH (UPDLOCK, HOLDLOCK)
WHERE aluno_id = @a AND dia = @dia;

DECLARE @dt INT = IIF(@ultimo IS NULL, @cmax, DATEDIFF(SECOND, @ultimo, @agora));
IF @dt < @imin BEGIN COMMIT; SELECT 0 AS creditado, 'intervalo' AS motivo; RETURN; END

DECLARE @credito INT = IIF(@dt > @cmax, @cmax, @dt);
IF @totalDia + @credito > @tetodia SET @credito = IIF(@tetodia > @totalDia, @tetodia - @totalDia, 0);

MERGE dbo.atividade_diaria AS d
USING (SELECT @a AS aluno_id, @conteudo AS conteudo_id, @dia AS dia) AS s
   ON d.aluno_id = s.aluno_id AND d.conteudo_id = s.conteudo_id AND d.dia = s.dia
WHEN MATCHED THEN UPDATE SET
     segundos_ativos = IIF(d.segundos_ativos + @credito > @teto, IIF(d.segundos_ativos > @teto, d.segundos_ativos, @teto),
                           d.segundos_ativos + @credito),
     sinais = d.sinais + 1,
     ultimo_sinal = @agora
WHEN NOT MATCHED THEN INSERT (aluno_id, conteudo_id, dia, segundos_ativos, sinais, primeiro_sinal, ultimo_sinal)
     VALUES (@a, @conteudo, @dia, IIF(@credito > @teto, @teto, @credito), 1, @agora, @agora);
COMMIT;
SELECT @credito AS creditado, 'ok' AS motivo;`);

      const linha = r.recordset[0] || { creditado: 0, motivo: 'ok' };
      return resposta(200, linha);
    } catch (err) {
      context.error(err);
      return resposta(500, { erro: 'Serviço indisponível no momento.' });
    }
  },
});

// GET /api/aluno/engajamento → índice e tempo por turma do aluno logado
app.http('engajamento', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'aluno/engajamento',
  handler: async (request, context) => {
    try {
      if (!lerCookie(request, 'sessao')) return resposta(401, { erro: 'Sem sessão.' });  // não acorda o banco
      const pool = await getPool();
      const alunoId = await alunoIdDaSessao(pool, request);
      if (!alunoId) return resposta(401, { erro: 'Sessão expirada.' });

      const r = await pool.request()
        .input('a', sql.Int, alunoId)
        .query(`
DECLARE @dia DATE = CAST(DATEADD(HOUR, -3, SYSUTCDATETIME()) AS DATE);
SELECT t.id AS turma_id, d.nome AS disciplina, t.semestre, t.nome AS turma,
       ISNULL(v.indice, 0) AS indice,
       (SELECT ISNULL(SUM(ad.segundos_ativos), 0) / 60 FROM dbo.atividade_diaria ad
          JOIN dbo.conteudo c ON c.id = ad.conteudo_id
         WHERE ad.aluno_id = @a AND c.disciplina_id = t.disciplina_id
           AND (t.inicio IS NULL OR ad.dia >= t.inicio)) AS minutos_total,
       (SELECT ISNULL(SUM(ad.segundos_ativos), 0) / 60 FROM dbo.atividade_diaria ad
          JOIN dbo.conteudo c ON c.id = ad.conteudo_id
         WHERE ad.aluno_id = @a AND c.disciplina_id = t.disciplina_id
           AND ad.dia > DATEADD(DAY, -7, @dia)) AS minutos_7dias,
       (SELECT COUNT(*) FROM dbo.conteudo c WHERE c.disciplina_id = t.disciplina_id
           AND (c.liberado_em IS NULL OR c.liberado_em <= @dia)) AS conteudos_liberados,
       (SELECT COUNT(*) FROM (                 -- estudado = ao menos 30% do tempo estimado (como no índice)
          SELECT ad.conteudo_id FROM dbo.atividade_diaria ad
            JOIN dbo.conteudo c ON c.id = ad.conteudo_id
           WHERE ad.aluno_id = @a AND c.disciplina_id = t.disciplina_id
             AND (t.inicio IS NULL OR ad.dia >= t.inicio)
           GROUP BY ad.conteudo_id, c.tempo_estimado_min
          HAVING SUM(ad.segundos_ativos) >= c.tempo_estimado_min * 18) e) AS conteudos_acessados
FROM dbo.matricula_turma mt
JOIN dbo.turma t ON t.id = mt.turma_id
JOIN dbo.disciplina d ON d.id = t.disciplina_id
LEFT JOIN dbo.vw_indice_engajamento v ON v.turma_id = t.id AND v.aluno_id = @a
WHERE mt.aluno_id = @a AND t.ativa = 1
ORDER BY d.nome;`);
      return resposta(200, { turmas: r.recordset });
    } catch (err) {
      context.error(err);
      return resposta(500, { erro: 'Serviço indisponível no momento.' });
    }
  },
});
