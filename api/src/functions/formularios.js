// Fase F7 — formulários da avaliação continuada.
// Avaliação continuada (0 a 10) = 0,7 × [(índice de engajamento + média dos formulários) / 2] / 10 + 0,3 × teste em sala.
//  - Formulários: % de acerto só nas questões objetivas; discursivas ficam registradas para leitura, sem nota.
//  - Cada envio substitui o anterior; depois do encerramento não há envio, logo vale a última nota no encerramento.
//  - Enquanto o formulário está aberto o aluno não vê a nota nem o gabarito (evita tentativa e erro).
//  - Média dos formulários: formulários já encerrados para a turma; quem não respondeu fica com 0.
//  - Questão de múltipla escolha com várias corretas: (marcadas certas − marcadas erradas) / corretas, mínimo 0.
const { app } = require('@azure/functions');
const crypto = require('crypto');
const { sql, getPool } = require('../db');

// ---------- utilitários ----------
function resposta(status, corpo, headers = {}) {
  return { status, jsonBody: corpo, headers: { 'Cache-Control': 'no-store', ...headers } };
}
const lista = (v) => String(v || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
function principal(request) {
  const h = request.headers.get('x-ms-client-principal');
  if (!h) return null;
  try { return JSON.parse(Buffer.from(h, 'base64').toString('utf8')); } catch (_) { return null; }
}
function ehProfessor(request) {
  const p = principal(request);
  if (!p || p.identityProvider !== 'aad') return false;
  const email = String(p.userDetails || '').trim().toLowerCase();
  const id = String(p.userId || '').trim().toLowerCase();
  return (email && lista(process.env.PROFESSOR_EMAILS).includes(email)) ||
         (id && lista(process.env.PROFESSOR_IDS).includes(id));
}
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
function lerCookie(request, nome) {
  const c = request.headers.get('cookie') || '';
  const m = c.split(';').map((s) => s.trim()).find((s) => s.startsWith(nome + '='));
  return m ? decodeURIComponent(m.slice(nome.length + 1)) : null;
}
async function alunoDaSessao(pool, request) {
  const token = lerCookie(request, 'sessao');
  if (!token) return null;
  const r = await pool.request().input('h', sql.Char(64), sha256(token))
    .query(`SELECT a.id FROM dbo.sessao s JOIN dbo.aluno a ON a.id = s.aluno_id
            WHERE s.token_hash = @h AND s.expira_em > SYSUTCDATETIME() AND a.status = 'ativo'`);
  return r.recordset[0] ? r.recordset[0].id : null;
}

function rotaProf(nome, metodos, caminho, fn) {
  app.http(nome, {
    methods: metodos, authLevel: 'anonymous', route: caminho,
    handler: async (request, context) => {
      if (!ehProfessor(request)) return resposta(403, { erro: 'Acesso restrito ao professor.' });
      try { return await fn(request, context); } catch (err) {
        context.error(err);
        return resposta(500, { erro: 'Serviço indisponível no momento. Tente novamente em instantes.' });
      }
    },
  });
}
function rotaAluno(nome, metodos, caminho, fn) {
  app.http(nome, {
    methods: metodos, authLevel: 'anonymous', route: caminho,
    handler: async (request, context) => {
      if (!lerCookie(request, 'sessao')) return resposta(401, { erro: 'Sem sessão.' });   // não acorda o banco
      try {
        const pool = await getPool();
        const alunoId = await alunoDaSessao(pool, request);
        if (!alunoId) return resposta(401, { erro: 'Sessão expirada.' });
        return await fn(request, context, pool, alunoId);
      } catch (err) {
        context.error(err);
        return resposta(500, { erro: 'Serviço indisponível no momento. Tente novamente em instantes.' });
      }
    },
  });
}

const OBJETIVA = new Set([2, 3, 4]);       // múltipla escolha, lista, caixas de seleção
const DISCURSIVA = new Set([0, 1]);        // resposta curta, parágrafo
const jsonSeguro = (t, padrao) => { try { return JSON.parse(t); } catch (_) { return padrao; } };

// Valida e normaliza o conteúdo de um formulário vindo da importação.
function normalizarItens(itens) {
  if (!Array.isArray(itens) || !itens.length || itens.length > 200) throw new Error('Lista de itens inválida.');
  return itens.map((q) => {
    const tipo = Number(q.tipo);
    if (![0, 1, 2, 3, 4, 8, 11].includes(tipo)) throw new Error(`Tipo de item desconhecido: ${q.tipo}`);
    const x = { tipo, enunciado: String(q.enunciado || '').slice(0, 8000) };
    if (q.ajuda) x.ajuda = String(q.ajuda).slice(0, 4000);
    if (q.img && /^https:\/\//.test(q.img)) x.img = String(q.img);
    if (OBJETIVA.has(tipo)) {
      if (!Array.isArray(q.alt) || q.alt.length < 2 || q.alt.length > 20) throw new Error('Questão objetiva sem alternativas.');
      x.alt = q.alt.map((a) => {
        const y = { t: String(a.t || '').slice(0, 2000) };
        if (a.img && /^https:\/\//.test(a.img)) y.img = String(a.img);
        return y;
      });
      x.multipla = tipo === 4;
    }
    return x;
  });
}
// Gabarito: [{ i: índice do item, c: [índices corretos] }] — uma entrada por questão objetiva que conta nota.
function normalizarGabarito(gab, itens) {
  if (!Array.isArray(gab)) throw new Error('Gabarito inválido.');
  const vistos = new Set();
  return gab.map((g) => {
    const i = Number(g.i);
    const q = itens[i];
    if (!q || !OBJETIVA.has(q.tipo) || vistos.has(i)) throw new Error(`Gabarito aponta para item inválido (${g.i}).`);
    vistos.add(i);
    const c = [...new Set((g.c || []).map(Number))].sort((a, b) => a - b);
    if (!c.length || c.some((k) => !(k >= 0 && k < q.alt.length))) throw new Error(`Gabarito sem alternativa válida no item ${i}.`);
    if (!q.multipla && c.length !== 1) throw new Error(`Questão de escolha única com mais de uma correta (item ${i}).`);
    return { i, c };
  });
}

// Correção no servidor.
function corrigir(itens, gabarito, respostas) {
  let pontos = 0;
  const porQuestao = {};
  for (const g of gabarito) {
    const q = itens[g.i];
    const marcadas = [...new Set((Array.isArray(respostas[g.i]) ? respostas[g.i] : []).map(Number))];
    let p;
    if (q.multipla) {
      const certas = marcadas.filter((k) => g.c.includes(k)).length;
      const erradas = marcadas.length - certas;
      p = Math.max(0, (certas - erradas) / g.c.length);
    } else {
      p = marcadas.length === 1 && marcadas[0] === g.c[0] ? 1 : 0;
    }
    porQuestao[g.i] = Math.round(p * 1000) / 1000;
    pontos += p;
  }
  const questoes = gabarito.length;
  const percentual = questoes ? Math.round((1000 * pontos) / questoes) / 10 : 0;
  return { pontos: Math.round(pontos * 1000) / 1000, questoes, percentual, porQuestao };
}

// Só guarda o que pertence ao formulário: índices válidos para objetivas e texto limitado para discursivas.
function limparRespostas(itens, bruto) {
  const r = {};
  if (!bruto || typeof bruto !== 'object') return r;
  itens.forEach((q, i) => {
    const v = bruto[i];
    if (v == null) return;
    if (OBJETIVA.has(q.tipo)) {
      const arr = (Array.isArray(v) ? v : [v]).map(Number).filter((k) => Number.isInteger(k) && k >= 0 && k < q.alt.length);
      const uniq = [...new Set(arr)];
      if (uniq.length) r[i] = q.multipla ? uniq.sort((a, b) => a - b) : [uniq[0]];
    } else if (DISCURSIVA.has(q.tipo)) {
      const t = String(v).slice(0, 8000).trim();
      if (t) r[i] = t;
    }
  });
  return r;
}

async function recorrigirTudo(pool, formularioId, itens, gabarito) {
  const r = await pool.request().input('f', sql.Int, formularioId)
    .query('SELECT turma_id, aluno_id, respostas FROM dbo.resposta_formulario WHERE formulario_id = @f');
  for (const x of r.recordset) {
    const c = corrigir(itens, gabarito, jsonSeguro(x.respostas, {}));
    await pool.request().input('f', sql.Int, formularioId).input('t', sql.Int, x.turma_id).input('a', sql.Int, x.aluno_id)
      .input('p', sql.Decimal(7, 3), c.pontos).input('q', sql.SmallInt, c.questoes).input('pc', sql.Decimal(5, 1), c.percentual)
      .query('UPDATE dbo.resposta_formulario SET pontos = @p, questoes = @q, percentual = @pc WHERE formulario_id = @f AND turma_id = @t AND aluno_id = @a');
  }
  return r.recordset.length;
}

// Situação de uma liberação: agendado | aberto | encerrado
const SITUACAO = `CASE WHEN ft.encerrado_em IS NOT NULL OR ft.fecha_em <= SYSUTCDATETIME() THEN 'encerrado'
                       WHEN ft.abre_em > SYSUTCDATETIME() THEN 'agendado' ELSE 'aberto' END`;

// Notas de uma turma (ou de um aluno nela). Componente contínuo = (índice + média)/2; sem formulário
// encerrado ainda, usa só o índice. Nota final só aparece com o teste lançado.
const SQL_NOTAS = `
WITH al AS (
  SELECT a.id, a.matricula, a.nome, a.status
  FROM dbo.matricula_turma mt JOIN dbo.aluno a ON a.id = mt.aluno_id
  WHERE mt.turma_id = @t AND (@a IS NULL OR a.id = @a)
),
enc AS (
  SELECT ft.formulario_id FROM dbo.formulario_turma ft
  WHERE ft.turma_id = @t AND (ft.encerrado_em IS NOT NULL OR ft.fecha_em <= SYSUTCDATETIME())
),
med AS (
  SELECT al.id AS aluno_id, COUNT(enc.formulario_id) AS encerrados,
         AVG(CAST(ISNULL(r.percentual, 0) AS DECIMAL(6,2))) AS media
  FROM al CROSS JOIN enc
  LEFT JOIN dbo.resposta_formulario r ON r.formulario_id = enc.formulario_id AND r.turma_id = @t AND r.aluno_id = al.id
  GROUP BY al.id
)
SELECT al.id, al.matricula, al.nome, al.status,
       ISNULL(v.indice, 0) AS indice,
       CAST(m.media AS DECIMAL(5,1)) AS media_formularios, ISNULL(m.encerrados, 0) AS formularios_encerrados,
       nt.nota AS teste
FROM al
LEFT JOIN dbo.vw_indice_engajamento v ON v.turma_id = @t AND v.aluno_id = al.id
LEFT JOIN med m ON m.aluno_id = al.id
LEFT JOIN dbo.nota_teste nt ON nt.turma_id = @t AND nt.aluno_id = al.id
ORDER BY al.nome;`;

// Notas de todas as turmas ativas de um aluno, numa consulta só (área do aluno).
const SQL_NOTAS_ALUNO = `
WITH tu AS (
  SELECT mt.turma_id FROM dbo.matricula_turma mt JOIN dbo.turma t ON t.id = mt.turma_id
  WHERE mt.aluno_id = @a AND t.ativa = 1
),
enc AS (
  SELECT ft.turma_id, ft.formulario_id FROM dbo.formulario_turma ft JOIN tu ON tu.turma_id = ft.turma_id
  WHERE ft.encerrado_em IS NOT NULL OR ft.fecha_em <= SYSUTCDATETIME()
),
med AS (
  SELECT enc.turma_id, COUNT(*) AS encerrados, AVG(CAST(ISNULL(r.percentual, 0) AS DECIMAL(6,2))) AS media
  FROM enc LEFT JOIN dbo.resposta_formulario r ON r.formulario_id = enc.formulario_id AND r.turma_id = enc.turma_id AND r.aluno_id = @a
  GROUP BY enc.turma_id
)
SELECT tu.turma_id, ISNULL(v.indice, 0) AS indice,
       CAST(m.media AS DECIMAL(5,1)) AS media_formularios, ISNULL(m.encerrados, 0) AS formularios_encerrados,
       nt.nota AS teste
FROM tu
LEFT JOIN dbo.vw_indice_engajamento v ON v.turma_id = tu.turma_id AND v.aluno_id = @a
LEFT JOIN med m ON m.turma_id = tu.turma_id
LEFT JOIN dbo.nota_teste nt ON nt.turma_id = tu.turma_id AND nt.aluno_id = @a;`;

// As parcelas são arredondadas a 2 casas e a nota é a soma delas: o que o aluno vê sempre fecha.
const duas = (v) => Math.round(v * 100 + 1e-9) / 100;
function calcularNota(x) {
  const indice = Number(x.indice) || 0;
  const media = x.media_formularios == null ? null : Number(x.media_formularios);
  const base = media == null ? indice : (indice + media) / 2;          // 0 a 100
  const continua = duas(0.7 * base / 10);                               // 0 a 7
  const teste = x.teste == null ? null : Number(x.teste);
  const parcelaTeste = teste == null ? null : duas(0.3 * teste);        // 0 a 3
  return { ...x, parcela_continua: continua, parcela_teste: parcelaTeste, nota: teste == null ? null : duas(continua + parcelaTeste) };
}

// ======================= PROFESSOR =======================

// GET /api/prof/formularios — lista, com quantas turmas abertas/encerradas
rotaProf('profFormularios', ['GET'], 'prof/formularios', async () => {
  const pool = await getPool();
  const r = await pool.request().query(`
SELECT f.id, f.ordem, f.titulo, f.origem, f.atualizado_em, d.id AS disciplina_id, d.codigo, d.nome AS disciplina,
       LEN(f.gabarito) AS tam_gab, f.gabarito,
       (SELECT COUNT(*) FROM dbo.formulario_turma ft WHERE ft.formulario_id = f.id AND ${SITUACAO} = 'aberto') AS abertas,
       (SELECT COUNT(*) FROM dbo.formulario_turma ft WHERE ft.formulario_id = f.id AND ${SITUACAO} = 'encerrado') AS encerradas,
       (SELECT COUNT(*) FROM dbo.resposta_formulario rf WHERE rf.formulario_id = f.id) AS respostas
FROM dbo.formulario f JOIN dbo.disciplina d ON d.id = f.disciplina_id
ORDER BY d.nome, f.ordem`);
  return resposta(200, {
    formularios: r.recordset.map(({ gabarito, tam_gab, ...f }) => ({ ...f, objetivas: jsonSeguro(gabarito, []).length })),
  });
});

// GET /api/prof/formularios/{id} — conteúdo, gabarito e liberações nas turmas da disciplina
rotaProf('profFormulario', ['GET'], 'prof/formularios/{id:int}', async (request) => {
  const id = Number(request.params.id);
  const pool = await getPool();
  const f = await pool.request().input('f', sql.Int, id).query(`
SELECT f.*, d.codigo, d.nome AS disciplina FROM dbo.formulario f JOIN dbo.disciplina d ON d.id = f.disciplina_id WHERE f.id = @f`);
  if (!f.recordset[0]) return resposta(404, { erro: 'Formulário não encontrado.' });
  const x = f.recordset[0];
  const t = await pool.request().input('f', sql.Int, id).input('d', sql.Int, x.disciplina_id).query(`
SELECT t.id AS turma_id, t.semestre, t.nome, i.sigla AS instituicao, t.ativa,
       ft.abre_em, ft.fecha_em, ft.encerrado_em,
       IIF(ft.turma_id IS NULL, 'nao_liberado', ${SITUACAO}) AS situacao,
       (SELECT COUNT(*) FROM dbo.matricula_turma mt WHERE mt.turma_id = t.id) AS alunos,
       (SELECT COUNT(*) FROM dbo.resposta_formulario r WHERE r.formulario_id = @f AND r.turma_id = t.id) AS respostas,
       (SELECT CAST(AVG(r.percentual) AS DECIMAL(5,1)) FROM dbo.resposta_formulario r WHERE r.formulario_id = @f AND r.turma_id = t.id) AS media
FROM dbo.turma t JOIN dbo.instituicao i ON i.id = t.instituicao_id
LEFT JOIN dbo.formulario_turma ft ON ft.turma_id = t.id AND ft.formulario_id = @f
WHERE t.disciplina_id = @d
ORDER BY t.ativa DESC, t.semestre DESC, t.nome`);
  return resposta(200, {
    id: x.id, disciplina_id: x.disciplina_id, codigo: x.codigo, disciplina: x.disciplina, ordem: x.ordem,
    titulo: x.titulo, descricao: x.descricao, origem: x.origem, atualizado_em: x.atualizado_em,
    itens: jsonSeguro(x.itens, []), gabarito: jsonSeguro(x.gabarito, []), turmas: t.recordset,
  });
});

// POST /api/prof/formularios/importar  { formularios: [{ disciplina: "ARQ", ordem, titulo, descricao, itens, gabarito, origem }] }
// Cria ou substitui pelo par (disciplina, ordem). Respostas já existentes são corrigidas de novo.
rotaProf('profFormulariosImportar', ['POST'], 'prof/formularios/importar', async (request) => {
  const b = await request.json().catch(() => null);
  const lote = b && Array.isArray(b.formularios) ? b.formularios : null;
  if (!lote || !lote.length) return resposta(400, { erro: 'Nenhum formulário no texto colado.' });
  if (lote.length > 60) return resposta(400, { erro: 'No máximo 60 formulários por importação.' });
  const pool = await getPool();
  const discs = (await pool.request().query('SELECT id, codigo FROM dbo.disciplina')).recordset;
  const res = { novos: 0, atualizados: 0, recorrigidas: 0, erros: [] };
  for (const [n, f] of lote.entries()) {
    const rot = `${f.disciplina || '?'} F${f.ordem || '?'}`;
    try {
      const d = discs.find((x) => x.codigo === String(f.disciplina || '').toUpperCase());
      if (!d) throw new Error('disciplina não cadastrada');
      const ordem = Number(f.ordem);
      if (!(Number.isInteger(ordem) && ordem >= 1 && ordem <= 999)) throw new Error('número do formulário inválido');
      const titulo = String(f.titulo || '').trim().slice(0, 200);
      if (!titulo) throw new Error('sem título');
      const itens = normalizarItens(f.itens);
      const gabarito = normalizarGabarito(f.gabarito, itens);
      const r = await pool.request().input('d', sql.Int, d.id).input('o', sql.SmallInt, ordem)
        .input('ti', sql.NVarChar(200), titulo).input('de', sql.NVarChar(sql.MAX), f.descricao ? String(f.descricao).slice(0, 8000) : null)
        .input('it', sql.NVarChar(sql.MAX), JSON.stringify(itens)).input('g', sql.NVarChar(sql.MAX), JSON.stringify(gabarito))
        .input('or', sql.VarChar(100), f.origem ? String(f.origem).slice(0, 100) : null).query(`
SET XACT_ABORT ON; BEGIN TRAN;
DECLARE @id INT;
SELECT @id = id FROM dbo.formulario WITH (UPDLOCK, HOLDLOCK) WHERE disciplina_id = @d AND ordem = @o;
IF @id IS NOT NULL AND EXISTS (SELECT 1 FROM dbo.formulario_turma WHERE formulario_id = @id) BEGIN
  SELECT @id AS id, -1 AS novo;              -- liberado para alguma turma: não substitui
END ELSE IF @id IS NULL BEGIN
  INSERT INTO dbo.formulario (disciplina_id, ordem, titulo, descricao, itens, gabarito, origem) VALUES (@d, @o, @ti, @de, @it, @g, @or);
  SELECT SCOPE_IDENTITY() AS id, 1 AS novo;
END ELSE BEGIN
  UPDATE dbo.formulario SET titulo = @ti, descricao = @de, itens = @it, gabarito = @g, origem = ISNULL(@or, origem),
         atualizado_em = SYSUTCDATETIME() WHERE id = @id;
  SELECT @id AS id, 0 AS novo;
END
COMMIT;`);
      const { id, novo } = r.recordset[0];
      if (novo === -1) throw new Error('já existe um formulário com este número liberado para turma(s); cancele a liberação ou use outro número');
      if (novo) res.novos++; else { res.atualizados++; res.recorrigidas += await recorrigirTudo(pool, Number(id), itens, gabarito); }
    } catch (e) {
      res.erros.push(`Formulário ${n + 1} (${rot}): ${e.message}`);
    }
  }
  return resposta(200, res);
});

// POST /api/prof/formularios/{id}/gabarito  { gabarito: [{ i, c: [...] }] } — corrige de novo as respostas
rotaProf('profFormularioGabarito', ['POST'], 'prof/formularios/{id:int}/gabarito', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const pool = await getPool();
  const f = await pool.request().input('f', sql.Int, id).query('SELECT itens FROM dbo.formulario WHERE id = @f');
  if (!f.recordset[0]) return resposta(404, { erro: 'Formulário não encontrado.' });
  const itens = jsonSeguro(f.recordset[0].itens, []);
  let gabarito;
  try { gabarito = normalizarGabarito(b.gabarito, itens); } catch (e) { return resposta(400, { erro: e.message }); }
  await pool.request().input('f', sql.Int, id).input('g', sql.NVarChar(sql.MAX), JSON.stringify(gabarito))
    .query('UPDATE dbo.formulario SET gabarito = @g, atualizado_em = SYSUTCDATETIME() WHERE id = @f');
  const n = await recorrigirTudo(pool, id, itens, gabarito);
  return resposta(200, { ok: true, recorrigidas: n });
});

// POST /api/prof/formularios/{id}/liberar  { turma_id, abre_em?, fecha_em? } — libera (ou reabre) para a turma
rotaProf('profFormularioLiberar', ['POST'], 'prof/formularios/{id:int}/liberar', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const turma = Number(b.turma_id);
  const abre = b.abre_em ? new Date(b.abre_em) : new Date();
  const fecha = b.fecha_em ? new Date(b.fecha_em) : null;
  if (isNaN(abre) || (fecha && isNaN(fecha))) return resposta(400, { erro: 'Data inválida.' });
  if (fecha && fecha <= abre) return resposta(400, { erro: 'O prazo precisa ser depois da abertura.' });
  if (!Number.isInteger(turma) || turma <= 0) return resposta(400, { erro: 'Escolha a turma.' });
  const pool = await getPool();
  const ok = await pool.request().input('f', sql.Int, id).input('t', sql.Int, turma).query(`
SELECT 1 AS ok,
       (SELECT ${SITUACAO} FROM dbo.formulario_turma ft WHERE ft.formulario_id = @f AND ft.turma_id = @t) AS situacao
FROM dbo.formulario f JOIN dbo.turma t ON t.disciplina_id = f.disciplina_id WHERE f.id = @f AND t.id = @t`);
  if (!ok.recordset[0]) return resposta(400, { erro: 'A turma não é da disciplina deste formulário.' });
  // Encerrado = gabarito e notas já visíveis aos alunos: reabrir permitiria reenviar com a resposta certa.
  if (ok.recordset[0].situacao === 'encerrado') {
    return resposta(409, { erro: 'Este formulário já foi encerrado para a turma e o gabarito já está visível aos alunos; não é possível reabrir. Para dar mais prazo, altere o prazo antes do encerramento, ou importe uma nova versão com outro número.' });
  }
  await pool.request().input('f', sql.Int, id).input('t', sql.Int, turma)
    .input('ab', sql.DateTime2, abre).input('fe', sql.DateTime2, fecha).query(`
MERGE dbo.formulario_turma AS d USING (SELECT @f AS formulario_id, @t AS turma_id) AS s
ON d.formulario_id = s.formulario_id AND d.turma_id = s.turma_id
WHEN MATCHED THEN UPDATE SET abre_em = @ab, fecha_em = @fe, encerrado_em = NULL
WHEN NOT MATCHED THEN INSERT (formulario_id, turma_id, abre_em, fecha_em) VALUES (@f, @t, @ab, @fe);`);
  return resposta(200, { ok: true });
});

// POST /api/prof/formularios/{id}/encerrar  { turma_id } — congela as notas
rotaProf('profFormularioEncerrar', ['POST'], 'prof/formularios/{id:int}/encerrar', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const pool = await getPool();
  const r = await pool.request().input('f', sql.Int, id).input('t', sql.Int, Number(b.turma_id)).query(`
UPDATE dbo.formulario_turma SET encerrado_em = SYSUTCDATETIME() WHERE formulario_id = @f AND turma_id = @t AND encerrado_em IS NULL;
SELECT @@ROWCOUNT AS n;`);
  return resposta(200, { ok: true, alterado: r.recordset[0].n });
});

// POST /api/prof/formularios/{id}/cancelar  { turma_id } — desfaz a liberação, só se ninguém respondeu
rotaProf('profFormularioCancelar', ['POST'], 'prof/formularios/{id:int}/cancelar', async (request) => {
  const id = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const pool = await getPool();
  const r = await pool.request().input('f', sql.Int, id).input('t', sql.Int, Number(b.turma_id)).query(`
IF EXISTS (SELECT 1 FROM dbo.resposta_formulario WHERE formulario_id = @f AND turma_id = @t) SELECT 0 AS ok;
ELSE IF EXISTS (SELECT 1 FROM dbo.formulario_turma ft WHERE ft.formulario_id = @f AND ft.turma_id = @t AND ${SITUACAO} = 'encerrado') SELECT 2 AS ok;
ELSE BEGIN DELETE FROM dbo.formulario_turma WHERE formulario_id = @f AND turma_id = @t; SELECT 1 AS ok; END`);
  if (r.recordset[0].ok === 0) return resposta(400, { erro: 'Já há respostas nesta turma; use “Encerrar”.' });
  if (r.recordset[0].ok === 2) return resposta(409, { erro: 'O formulário já foi encerrado e o gabarito está visível aos alunos; a liberação não pode ser desfeita.' });
  return resposta(200, { ok: true });
});

// POST /api/prof/formularios/{id}/excluir — só se não estiver liberado para nenhuma turma.
// Respondido = a liberação não pode ser cancelada; fica protegido enquanto a turma existir.
rotaProf('profFormularioExcluir', ['POST'], 'prof/formularios/{id:int}/excluir', async (request) => {
  const id = Number(request.params.id);
  const pool = await getPool();
  const r = await pool.request().input('f', sql.Int, id).query(`
SET XACT_ABORT ON; BEGIN TRAN;
IF NOT EXISTS (SELECT 1 FROM dbo.formulario WITH (UPDLOCK, HOLDLOCK) WHERE id = @f) SELECT 'nao_existe' AS r;
ELSE IF EXISTS (SELECT 1 FROM dbo.formulario_turma WHERE formulario_id = @f)
     OR EXISTS (SELECT 1 FROM dbo.resposta_formulario WHERE formulario_id = @f) SELECT 'liberado' AS r;
ELSE BEGIN DELETE FROM dbo.formulario WHERE id = @f; SELECT 'ok' AS r; END
COMMIT;`);
  const x = r.recordset[0].r;
  if (x === 'nao_existe') return resposta(404, { erro: 'Formulário não encontrado.' });
  if (x === 'liberado') return resposta(409, { erro: 'O formulário está liberado para turma(s). Cancele a liberação antes; se já houver respostas, ele só pode ser excluído depois que a turma for excluída.' });
  return resposta(200, { ok: true });
});

// GET /api/prof/formularios/{id}/respostas?turma=ID — respostas individuais (inclui discursivas)
rotaProf('profFormularioRespostas', ['GET'], 'prof/formularios/{id:int}/respostas', async (request) => {
  const id = Number(request.params.id);
  const turma = Number(request.query.get('turma'));
  const pool = await getPool();
  const r = await pool.request().input('f', sql.Int, id).input('t', sql.Int, turma).query(`
SELECT a.id AS aluno_id, a.matricula, a.nome, r.respostas, r.percentual, r.envios, r.enviado_em
FROM dbo.matricula_turma mt JOIN dbo.aluno a ON a.id = mt.aluno_id
LEFT JOIN dbo.resposta_formulario r ON r.formulario_id = @f AND r.turma_id = @t AND r.aluno_id = a.id
WHERE mt.turma_id = @t ORDER BY a.nome`);
  return resposta(200, { respostas: r.recordset.map((x) => ({ ...x, respostas: x.respostas ? jsonSeguro(x.respostas, {}) : null })) });
});

// GET /api/prof/turmas/{id}/notas — índice, formulários, teste e avaliação continuada
rotaProf('profNotas', ['GET'], 'prof/turmas/{id:int}/notas', async (request) => {
  const t = Number(request.params.id);
  const pool = await getPool();
  const n = await pool.request().input('t', sql.Int, t).input('a', sql.Int, null).query(SQL_NOTAS);
  const f = await pool.request().input('t', sql.Int, t).query(`
SELECT f.id, f.ordem, f.titulo, ${SITUACAO} AS situacao, ft.fecha_em, ft.encerrado_em
FROM dbo.formulario_turma ft JOIN dbo.formulario f ON f.id = ft.formulario_id
WHERE ft.turma_id = @t ORDER BY f.ordem`);
  const p = await pool.request().input('t', sql.Int, t).query(
    'SELECT formulario_id, aluno_id, percentual FROM dbo.resposta_formulario WHERE turma_id = @t');
  const por = {};
  p.recordset.forEach((x) => { (por[x.aluno_id] = por[x.aluno_id] || {})[x.formulario_id] = Number(x.percentual); });
  return resposta(200, {
    formularios: f.recordset,
    alunos: n.recordset.map((x) => ({ ...calcularNota(x), por_formulario: por[x.id] || {} })),
  });
});

// GET /api/prof/turmas/{id}/notas.csv
rotaProf('profNotasCsv', ['GET'], 'prof/turmas/{id:int}/notas-csv', async (request) => {
  const t = Number(request.params.id);
  const pool = await getPool();
  const n = await pool.request().input('t', sql.Int, t).input('a', sql.Int, null).query(SQL_NOTAS);
  const num = (v) => (v == null ? '' : String(v).replace('.', ','));
  const esc = (v) => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const linhas = ['matricula;nome;situacao;indice_engajamento;media_formularios;formularios_encerrados;teste;parcela_continua_0a7;nota_0a10']
    .concat(n.recordset.map(calcularNota).map((x) => [x.matricula, x.nome, x.status, num(x.indice), num(x.media_formularios),
      x.formularios_encerrados, num(x.teste), num(x.parcela_continua), num(x.nota)].map(esc).join(';')));
  return {
    status: 200, body: '﻿' + linhas.join('\r\n'),
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="notas-turma-${t}.csv"` },
  };
});

// POST /api/prof/turmas/{id}/testes  { linhas: "matrícula;nota" } — lança ou corrige a nota do teste em sala
rotaProf('profTestes', ['POST'], 'prof/turmas/{id:int}/testes', async (request) => {
  const t = Number(request.params.id);
  const b = await request.json().catch(() => ({}));
  const linhas = String(b.linhas || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!linhas.length) return resposta(400, { erro: 'Cole ao menos uma linha.' });
  if (linhas.length > 300) return resposta(400, { erro: 'No máximo 300 linhas por vez.' });
  const pool = await getPool();
  const al = await pool.request().input('t', sql.Int, t).query(`
SELECT a.id, a.matricula FROM dbo.matricula_turma mt JOIN dbo.aluno a ON a.id = mt.aluno_id WHERE mt.turma_id = @t`);
  const mapa = new Map(al.recordset.map((x) => [String(x.matricula).toLowerCase(), x.id]));
  const res = { lancadas: 0, removidas: 0, erros: [] };
  for (const [n, linha] of linhas.entries()) {
    const sep = linha.includes('\t') ? '\t' : linha.includes(';') ? ';' : /\s/.test(linha) ? /\s+/ : ',';
    const partes = linha.split(sep).map((c) => c.trim());
    const matricula = partes[0];
    const notaTxt = partes[partes.length - 1].replace(',', '.');
    if (n === 0 && /matr/i.test(matricula)) continue;
    const aluno = mapa.get(String(matricula).toLowerCase());
    if (!aluno) { res.erros.push(`Linha ${n + 1}: matrícula ${matricula} não está nesta turma.`); continue; }
    if (notaTxt === '' || notaTxt === '-') {
      await pool.request().input('t', sql.Int, t).input('a', sql.Int, aluno).query('DELETE FROM dbo.nota_teste WHERE turma_id = @t AND aluno_id = @a');
      res.removidas++; continue;
    }
    const nota = Number(notaTxt);
    if (!(nota >= 0 && nota <= 10) || partes.length < 2) { res.erros.push(`Linha ${n + 1}: nota entre 0 e 10.`); continue; }
    await pool.request().input('t', sql.Int, t).input('a', sql.Int, aluno).input('n', sql.Decimal(4, 2), nota).query(`
MERGE dbo.nota_teste AS d USING (SELECT @t AS turma_id, @a AS aluno_id) AS s ON d.turma_id = s.turma_id AND d.aluno_id = s.aluno_id
WHEN MATCHED THEN UPDATE SET nota = @n, lancado_em = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT (turma_id, aluno_id, nota) VALUES (@t, @a, @n);`);
    res.lancadas++;
  }
  return resposta(200, res);
});

// ======================= ALUNO =======================

// GET /api/aluno/formularios — formulários liberados e a avaliação continuada de cada turma
rotaAluno('alunoFormularios', ['GET'], 'aluno/formularios', async (request, context, pool, alunoId) => {
  const f = await pool.request().input('a', sql.Int, alunoId).query(`
SELECT t.id AS turma_id, f.id, f.ordem, f.titulo, d.nome AS disciplina, ft.abre_em, ft.fecha_em, ${SITUACAO} AS situacao,
       r.enviado_em, r.envios, IIF(${SITUACAO} = 'encerrado', r.percentual, NULL) AS percentual
FROM dbo.matricula_turma mt
JOIN dbo.turma t ON t.id = mt.turma_id
JOIN dbo.disciplina d ON d.id = t.disciplina_id
JOIN dbo.formulario_turma ft ON ft.turma_id = t.id
JOIN dbo.formulario f ON f.id = ft.formulario_id
LEFT JOIN dbo.resposta_formulario r ON r.formulario_id = f.id AND r.turma_id = t.id AND r.aluno_id = @a
WHERE mt.aluno_id = @a AND t.ativa = 1 AND ft.abre_em <= SYSUTCDATETIME()
ORDER BY d.nome, f.ordem`);
  const n = await pool.request().input('a', sql.Int, alunoId).query(SQL_NOTAS_ALUNO);
  const notas = n.recordset.map((x) => calcularNota(x));
  return resposta(200, { formularios: f.recordset, notas });
});

async function carregarParaAluno(pool, formularioId, turmaId, alunoId) {
  const r = await pool.request().input('f', sql.Int, formularioId).input('t', sql.Int, turmaId).input('a', sql.Int, alunoId).query(`
SELECT f.id, f.titulo, f.descricao, f.itens, f.gabarito, d.nome AS disciplina, ft.fecha_em, ${SITUACAO} AS situacao,
       r.respostas, r.percentual, r.enviado_em, r.envios
FROM dbo.formulario f
JOIN dbo.disciplina d ON d.id = f.disciplina_id
JOIN dbo.formulario_turma ft ON ft.formulario_id = f.id AND ft.turma_id = @t
JOIN dbo.matricula_turma mt ON mt.turma_id = @t AND mt.aluno_id = @a
LEFT JOIN dbo.resposta_formulario r ON r.formulario_id = f.id AND r.turma_id = @t AND r.aluno_id = @a
WHERE f.id = @f AND ft.abre_em <= SYSUTCDATETIME()`);
  return r.recordset[0] || null;
}

// GET /api/aluno/formularios/{id}?turma=ID — sem gabarito enquanto aberto
rotaAluno('alunoFormulario', ['GET'], 'aluno/formularios/{id:int}', async (request, context, pool, alunoId) => {
  const x = await carregarParaAluno(pool, Number(request.params.id), Number(request.query.get('turma')), alunoId);
  if (!x) return resposta(404, { erro: 'Formulário não disponível para você.' });
  const itens = jsonSeguro(x.itens, []);
  const corpo = {
    id: x.id, titulo: x.titulo, descricao: x.descricao, disciplina: x.disciplina, situacao: x.situacao, fecha_em: x.fecha_em,
    itens, minhas: x.respostas ? jsonSeguro(x.respostas, {}) : null, enviado_em: x.enviado_em, envios: x.envios || 0,
    pontuadas: jsonSeguro(x.gabarito, []).map((g) => g.i),
  };
  if (x.situacao === 'encerrado') {
    const gab = jsonSeguro(x.gabarito, []);
    corpo.gabarito = gab;
    corpo.percentual = x.percentual == null ? 0 : Number(x.percentual);
    corpo.por_questao = corrigir(itens, gab, corpo.minhas || {}).porQuestao;
  }
  return resposta(200, corpo);
});

// POST /api/aluno/formularios/{id}/enviar  { turma_id, respostas: { "<índice do item>": [alternativas] | "texto" } }
rotaAluno('alunoFormularioEnviar', ['POST'], 'aluno/formularios/{id:int}/enviar', async (request, context, pool, alunoId) => {
  const b = await request.json().catch(() => ({}));
  const id = Number(request.params.id);
  const turma = Number(b.turma_id);
  const x = await carregarParaAluno(pool, id, turma, alunoId);
  if (!x) return resposta(404, { erro: 'Formulário não disponível para você.' });
  if (x.situacao !== 'aberto') return resposta(409, { erro: 'Este formulário já foi encerrado.' });
  const itens = jsonSeguro(x.itens, []);
  const respostas = limparRespostas(itens, b.respostas);
  const texto = JSON.stringify(respostas);
  if (texto.length > 60000) return resposta(400, { erro: 'Respostas longas demais.' });
  const c = corrigir(itens, jsonSeguro(x.gabarito, []), respostas);
  await pool.request().input('f', sql.Int, id).input('t', sql.Int, turma).input('a', sql.Int, alunoId)
    .input('r', sql.NVarChar(sql.MAX), texto).input('p', sql.Decimal(7, 3), c.pontos)
    .input('q', sql.SmallInt, c.questoes).input('pc', sql.Decimal(5, 1), c.percentual).query(`
MERGE dbo.resposta_formulario AS d USING (SELECT @f AS formulario_id, @t AS turma_id, @a AS aluno_id) AS s
ON d.formulario_id = s.formulario_id AND d.turma_id = s.turma_id AND d.aluno_id = s.aluno_id
WHEN MATCHED THEN UPDATE SET respostas = @r, pontos = @p, questoes = @q, percentual = @pc, envios = d.envios + 1, enviado_em = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT (formulario_id, turma_id, aluno_id, respostas, pontos, questoes, percentual) VALUES (@f, @t, @a, @r, @p, @q, @pc);`);
  const respondidas = Object.keys(respostas).length;
  return resposta(200, { ok: true, respondidas });
});

module.exports = { corrigir, limparRespostas, normalizarItens, normalizarGabarito, calcularNota };
