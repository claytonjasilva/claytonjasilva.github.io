// Coluna "Assuntos de interesse" da página principal: links curados pelo professor.
// Público: GET /api/destaques (só visíveis). Professor: listar, salvar e ocultar/mostrar (sem exclusão).
const { app } = require('@azure/functions');
const { sql, getPool } = require('../db');

const AREAS = {
  projetos: 'Gestão de projetos', processos: 'Gestão de processos', arquitetura: 'Arquitetura de computadores',
  'sistemas-digitais': 'Sistemas digitais', telecom: 'Telecomunicações', eletronica: 'Eletrônica',
  automacao: 'Automação e robótica',
};
const lista = (v) => String(v || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
function resposta(status, corpo, cache) {
  return { status, jsonBody: corpo, headers: { 'Cache-Control': cache || 'no-store' } };
}
function ehProfessor(request) {
  const h = request.headers.get('x-ms-client-principal');
  if (!h) return false;
  let p; try { p = JSON.parse(Buffer.from(h, 'base64').toString('utf8')); } catch (_) { return false; }
  if (!p || p.identityProvider !== 'aad') return false;
  const email = String(p.userDetails || '').toLowerCase();
  return lista(process.env.PROFESSOR_EMAILS).includes(email) || lista(process.env.PROFESSOR_IDS).includes(String(p.userId || '').toLowerCase());
}
const erro = (context, err) => { context.error(err); return resposta(500, { erro: 'Serviço indisponível no momento. Tente novamente em instantes.' }); };

app.http('destaquesPublico', {
  methods: ['GET'], authLevel: 'anonymous', route: 'destaques',
  handler: async (request, context) => {
    try {
      const pool = await getPool();
      const r = await pool.request().query(`SELECT TOP 60 id, area, titulo, resumo, url, fonte, publicado_em
        FROM dbo.destaque WHERE visivel = 1 ORDER BY publicado_em DESC, id DESC`);
      return resposta(200, { areas: AREAS, destaques: r.recordset }, 'public, max-age=300');
    } catch (err) { return erro(context, err); }
  },
});

app.http('profDestaques', {
  methods: ['GET'], authLevel: 'anonymous', route: 'prof/destaques',
  handler: async (request, context) => {
    if (!ehProfessor(request)) return resposta(403, { erro: 'Acesso restrito ao professor.' });
    try {
      const pool = await getPool();
      const r = await pool.request().query(`SELECT id, area, titulo, resumo, url, fonte, publicado_em, visivel
        FROM dbo.destaque ORDER BY publicado_em DESC, id DESC`);
      return resposta(200, { areas: AREAS, destaques: r.recordset });
    } catch (err) { return erro(context, err); }
  },
});

// POST /api/prof/destaques/salvar  { id?, area, titulo, resumo, url, fonte, publicado_em }
app.http('profDestaqueSalvar', {
  methods: ['POST'], authLevel: 'anonymous', route: 'prof/destaques/salvar',
  handler: async (request, context) => {
    if (!ehProfessor(request)) return resposta(403, { erro: 'Acesso restrito ao professor.' });
    try {
      const b = await request.json().catch(() => ({}));
      const id = Number(b.id) || null;
      const area = String(b.area || '');
      const titulo = String(b.titulo || '').trim();
      const resumo = String(b.resumo || '').trim();
      const url = String(b.url || '').trim();
      const fonte = String(b.fonte || '').trim();
      const data = String(b.publicado_em || '').trim();
      if (!AREAS[area]) return resposta(400, { erro: 'Escolha a área.' });
      if (!titulo || titulo.length > 200) return resposta(400, { erro: 'Informe o título (até 200 caracteres).' });
      if (resumo.length > 400) return resposta(400, { erro: 'Resumo com no máximo 400 caracteres.' });
      if (!/^https:\/\/[^\s]{4,490}$/i.test(url)) return resposta(400, { erro: 'O link deve começar com https://.' });
      if (fonte.length > 120) return resposta(400, { erro: 'Fonte com no máximo 120 caracteres.' });
      if (data && !/^\d{4}-\d{2}-\d{2}$/.test(data)) return resposta(400, { erro: 'Data inválida.' });
      const pool = await getPool();
      const q = pool.request().input('a', sql.VarChar(30), area).input('t', sql.NVarChar(200), titulo)
        .input('r', sql.NVarChar(400), resumo || null).input('u', sql.VarChar(500), url)
        .input('f', sql.NVarChar(120), fonte || null).input('d', sql.Date, data || null);
      if (id) {
        const r = await q.input('id', sql.Int, id).query(`UPDATE dbo.destaque SET area = @a, titulo = @t, resumo = @r, url = @u,
          fonte = @f, publicado_em = @d WHERE id = @id; SELECT @@ROWCOUNT AS n;`);
        if (!r.recordset[0].n) return resposta(404, { erro: 'Item não encontrado.' });
        return resposta(200, { id });
      }
      const r = await q.query(`INSERT INTO dbo.destaque (area, titulo, resumo, url, fonte, publicado_em)
        OUTPUT INSERTED.id VALUES (@a, @t, @r, @u, @f, ISNULL(@d, CAST(SYSUTCDATETIME() AS DATE)));`);
      return resposta(201, { id: r.recordset[0].id });
    } catch (err) { return erro(context, err); }
  },
});

// POST /api/prof/destaques/{id}/visivel  { visivel: true|false }
app.http('profDestaqueVisivel', {
  methods: ['POST'], authLevel: 'anonymous', route: 'prof/destaques/{id:int}/visivel',
  handler: async (request, context) => {
    if (!ehProfessor(request)) return resposta(403, { erro: 'Acesso restrito ao professor.' });
    try {
      const b = await request.json().catch(() => ({}));
      const pool = await getPool();
      const r = await pool.request().input('id', sql.Int, Number(request.params.id)).input('v', sql.Bit, b.visivel ? 1 : 0)
        .query('UPDATE dbo.destaque SET visivel = @v WHERE id = @id; SELECT @@ROWCOUNT AS n;');
      if (!r.recordset[0].n) return resposta(404, { erro: 'Item não encontrado.' });
      return resposta(200, { ok: true });
    } catch (err) { return erro(context, err); }
  },
});
