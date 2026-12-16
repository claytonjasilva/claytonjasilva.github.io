// Comunicação (fase F5): formulário de contato público e canal privado aluno → professor.
// Tudo na tabela dbo.mensagem:
//   origem 'visitante'  → formulário de contato (nome, e-mail, assunto, texto)
//   origem 'aluno'      → mensagem do aluno ao professor, por disciplina (só o professor vê)
//   origem 'professor'  → resposta; aluno_id = destinatário; assunto = 'resposta:<id da mensagem>'
// Mensagens ficam no painel do professor; a chegada de cada uma gera aviso por e-mail (../aviso.js).
const { app } = require('@azure/functions');
const crypto = require('crypto');
const { sql, getPool } = require('../db');
const { avisarProfessor } = require('../aviso');

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const lista = (v) => String(v || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

function resposta(status, corpo) {
  return { status, jsonBody: corpo, headers: { 'Cache-Control': 'no-store' } };
}
function lerCookie(request, nome) {
  const c = request.headers.get('cookie') || '';
  const m = c.split(';').map((s) => s.trim()).find((s) => s.startsWith(nome + '='));
  return m ? decodeURIComponent(m.slice(nome.length + 1)) : null;
}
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
async function alunoIdDaSessao(pool, request) {
  const token = lerCookie(request, 'sessao');
  if (!token) return null;
  const r = await pool.request().input('h', sql.Char(64), sha256(token))
    .query(`SELECT a.id FROM dbo.sessao s JOIN dbo.aluno a ON a.id = s.aluno_id
            WHERE s.token_hash = @h AND s.expira_em > SYSUTCDATETIME() AND a.status = 'ativo'`);
  return r.recordset[0] ? r.recordset[0].id : null;
}
const erro500 = (context, err) => { context.error(err); return resposta(500, { erro: 'Serviço indisponível no momento. Tente novamente em instantes.' }); };
const limpo = (v, max) => String(v || '').replace(/\u0000/g, '').trim().slice(0, max);

// ---------- POST /api/contato (público) ----------
app.http('contato', {
  methods: ['POST'], authLevel: 'anonymous', route: 'contato',
  handler: async (request, context) => {
    try {
      const b = await request.json().catch(() => ({}));
      // Anti-robô: campo invisível preenchido ou envio rápido demais → finge sucesso e descarta.
      if (b.site || Number(b.t) < 3000) return resposta(200, { ok: true });
      const nome = limpo(b.nome, 150), email = limpo(b.email, 254).toLowerCase();
      const assunto = limpo(b.assunto, 200), texto = limpo(b.texto, 4000);
      if (!nome) return resposta(400, { erro: 'Informe o seu nome.' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return resposta(400, { erro: 'Informe um e-mail válido para a resposta.' });
      if (texto.length < 10) return resposta(400, { erro: 'Escreva a mensagem (mínimo de 10 caracteres).' });
      const pool = await getPool();
      const lim = await pool.request().input('e', sql.VarChar(254), email).query(`
SELECT SUM(IIF(email = @e, 1, 0)) AS do_email, COUNT(*) AS total
FROM dbo.mensagem WHERE origem = 'visitante' AND criado_em > DATEADD(HOUR, -1, SYSUTCDATETIME())`);
      const l = lim.recordset[0];
      if ((l.do_email || 0) >= 3 || (l.total || 0) >= 30) {
        return resposta(429, { erro: 'Muitas mensagens em pouco tempo. Tente novamente mais tarde.' });
      }
      await pool.request()
        .input('n', sql.NVarChar(150), nome).input('e', sql.VarChar(254), email)
        .input('a', sql.NVarChar(200), assunto || null).input('t', sql.NVarChar(4000), texto)
        .query(`INSERT INTO dbo.mensagem (origem, nome, email, assunto, texto) VALUES ('visitante', @n, @e, @a, @t)`);
      await avisarProfessor({ tipo: 'Nova mensagem pelo formulário de contato', de: `${nome} <${email}>`, assunto, texto }, context);
      return resposta(201, { ok: true });
    } catch (err) { return erro500(context, err); }
  },
});

// ---------- GET/POST /api/aluno/mensagens (aluno logado) ----------
app.http('alunoMensagens', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'aluno/mensagens',
  handler: async (request, context) => {
    try {
      if (!lerCookie(request, 'sessao')) return resposta(401, { erro: 'Sessão expirada.' });
      const pool = await getPool();
      const alunoId = await alunoIdDaSessao(pool, request);
      if (!alunoId) return resposta(401, { erro: 'Sessão expirada.' });

      if (request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const texto = limpo(b.texto, 4000), assunto = limpo(b.assunto, 200);
        const disc = Number(b.disciplina_id);
        if (texto.length < 5) return resposta(400, { erro: 'Escreva a mensagem.' });
        const ok = await pool.request().input('a', sql.Int, alunoId).input('d', sql.Int, disc).query(`
SELECT
  (SELECT COUNT(*) FROM dbo.matricula_turma mt JOIN dbo.turma t ON t.id = mt.turma_id
    WHERE mt.aluno_id = @a AND t.disciplina_id = @d AND t.ativa = 1) AS matriculado,
  (SELECT COUNT(*) FROM dbo.mensagem WHERE origem = 'aluno' AND aluno_id = @a
    AND criado_em > DATEADD(DAY, -1, SYSUTCDATETIME())) AS hoje`);
        const x = ok.recordset[0];
        if (!x.matriculado) return resposta(403, { erro: 'Você não está matriculado nesta disciplina.' });
        if (x.hoje >= 10) return resposta(429, { erro: 'Limite de 10 mensagens por dia atingido.' });
        const ins = await pool.request()
          .input('a', sql.Int, alunoId).input('d', sql.Int, disc)
          .input('s', sql.NVarChar(200), assunto || null).input('t', sql.NVarChar(4000), texto)
          .query(`INSERT INTO dbo.mensagem (origem, aluno_id, disciplina_id, assunto, texto) VALUES ('aluno', @a, @d, @s, @t);
SELECT a.nome, a.matricula, d.nome AS disciplina FROM dbo.aluno a, dbo.disciplina d WHERE a.id = @a AND d.id = @d;`);
        const q = ins.recordset[0] || {};
        await avisarProfessor({ tipo: `Nova mensagem de aluno — ${q.disciplina || 'disciplina'}`,
          de: `${q.nome || 'aluno'} (matrícula ${q.matricula || '?'})`, assunto, texto }, context);
        return resposta(201, { ok: true });
      }

      const r = await pool.request().input('a', sql.Int, alunoId).query(`
SELECT m.id, m.assunto, m.texto, m.status, m.criado_em, d.nome AS disciplina,
       (SELECT r.texto, r.criado_em FROM dbo.mensagem r
         WHERE r.origem = 'professor' AND r.aluno_id = @a AND r.assunto = CONCAT('resposta:', m.id)
         ORDER BY r.criado_em FOR JSON PATH) AS respostas
FROM dbo.mensagem m LEFT JOIN dbo.disciplina d ON d.id = m.disciplina_id
WHERE m.origem = 'aluno' AND m.aluno_id = @a
  AND ISNULL(m.assunto, '') <> N'Redefinição de senha'
ORDER BY m.criado_em DESC`);
      return resposta(200, { mensagens: r.recordset.map((m) => ({ ...m, respostas: m.respostas ? JSON.parse(m.respostas) : [] })) });
    } catch (err) { return erro500(context, err); }
  },
});

// ---------- Professor ----------
function rotaProf(nome, metodos, caminho, fn) {
  app.http(nome, {
    methods: metodos, authLevel: 'anonymous', route: caminho,
    handler: async (request, context) => {
      if (!ehProfessor(request)) return resposta(403, { erro: 'Acesso restrito ao professor.' });
      try { return await fn(request, context); } catch (err) { return erro500(context, err); }
    },
  });
}

// GET /api/prof/mensagens?filtro=novas|abertas|todas&pagina=0 — 100 por página, com o total do filtro
// ("Arquivar" vale só para o painel: o aluno continua vendo a conversa e a resposta.)
const POR_PAGINA = 100;
rotaProf('profMensagens', ['GET'], 'prof/mensagens', async (request) => {
  const filtro = request.query.get('filtro') || 'abertas';
  const cond = filtro === 'novas' ? "m.status = 'nova'" : filtro === 'todas' ? '1 = 1' : "m.status <> 'arquivada'";
  const pagina = Math.max(0, Math.min(1000, parseInt(request.query.get('pagina'), 10) || 0));
  const pool = await getPool();
  const r = await pool.request().input('de', sql.Int, pagina * POR_PAGINA).input('qt', sql.Int, POR_PAGINA).query(`
SELECT m.id, m.origem, m.aluno_id, m.nome, m.email, m.assunto, m.texto, m.status, m.criado_em,
       a.nome AS aluno, a.matricula, i.sigla AS instituicao, d.nome AS disciplina,
       (SELECT r.texto, r.criado_em FROM dbo.mensagem r
         WHERE r.origem = 'professor' AND r.assunto = CONCAT('resposta:', m.id)
         ORDER BY r.criado_em FOR JSON PATH) AS respostas
FROM dbo.mensagem m
LEFT JOIN dbo.aluno a ON a.id = m.aluno_id
LEFT JOIN dbo.instituicao i ON i.id = a.instituicao_id
LEFT JOIN dbo.disciplina d ON d.id = m.disciplina_id
WHERE m.origem IN ('visitante', 'aluno') AND ${cond}
ORDER BY IIF(m.status = 'nova', 0, 1), m.criado_em DESC, m.id DESC
OFFSET @de ROWS FETCH NEXT @qt ROWS ONLY`);
  const n = await pool.request().query(`SELECT SUM(IIF(m.status = 'nova', 1, 0)) AS novas, SUM(IIF(${cond}, 1, 0)) AS total
FROM dbo.mensagem m WHERE m.origem IN ('visitante','aluno')`);
  return resposta(200, {
    novas: n.recordset[0].novas || 0, total: n.recordset[0].total || 0, pagina, por_pagina: POR_PAGINA,
    mensagens: r.recordset.map((m) => ({ ...m, respostas: m.respostas ? JSON.parse(m.respostas) : [] })),
  });
});

// POST /api/prof/mensagens/{id}/status  { status: "nova" | "lida" | "respondida" | "arquivada" }
rotaProf('profMensagemStatus', ['POST'], 'prof/mensagens/{id}/status', async (request) => {
  const b = await request.json().catch(() => ({}));
  if (!['nova', 'lida', 'respondida', 'arquivada'].includes(b.status)) return resposta(400, { erro: 'Situação inválida.' });
  const pool = await getPool();
  await pool.request().input('id', sql.Int, Number(request.params.id)).input('s', sql.VarChar(12), b.status)
    .query(`UPDATE dbo.mensagem SET status = @s WHERE id = @id AND origem IN ('visitante', 'aluno')`);
  return resposta(200, { ok: true });
});

// POST /api/prof/mensagens/{id}/responder  { texto } — só para mensagens de alunos
rotaProf('profMensagemResponder', ['POST'], 'prof/mensagens/{id}/responder', async (request) => {
  const b = await request.json().catch(() => ({}));
  const texto = limpo(b.texto, 4000);
  if (texto.length < 2) return resposta(400, { erro: 'Escreva a resposta.' });
  const id = Number(request.params.id);
  const pool = await getPool();
  const r = await pool.request().input('id', sql.Int, id).input('t', sql.NVarChar(4000), texto).query(`
SET XACT_ABORT ON; BEGIN TRAN;
DECLARE @a INT, @d INT;
SELECT @a = aluno_id, @d = disciplina_id FROM dbo.mensagem WHERE id = @id AND origem = 'aluno';
IF @a IS NULL BEGIN ROLLBACK; SELECT 0 AS ok; RETURN; END
INSERT INTO dbo.mensagem (origem, aluno_id, disciplina_id, assunto, texto, status)
VALUES ('professor', @a, @d, CONCAT('resposta:', @id), @t, 'enviada');
UPDATE dbo.mensagem SET status = 'respondida' WHERE id = @id;
COMMIT; SELECT 1 AS ok;`);
  if (!r.recordset[0].ok) return resposta(400, { erro: 'Só mensagens de alunos podem ser respondidas pelo site. Para visitantes, responda pelo e-mail informado.' });
  return resposta(201, { ok: true });
});
