// Login dos alunos: matrícula + instituição + senha (prova de conceito, fase F3).
const { app } = require('@azure/functions');
const crypto = require('crypto');
const { sql, getPool } = require('../db');
const { avisarProfessor } = require('../aviso');

const SESSAO_HORAS = 8;
const MAX_FALHAS = 5;
const BLOQUEIO_MIN = 15;

// ---------- utilitários ----------
function resposta(status, corpo, extras = {}) {
  return {
    status,
    jsonBody: corpo,
    headers: { 'Cache-Control': 'no-store', ...(extras.headers || {}) },
    cookies: extras.cookies,
  };
}

// scrypt assíncrono: o cálculo roda fora da linha principal, sem travar as outras requisições
// quando muitos alunos entram ao mesmo tempo (hard test de 16/12/2026). Mesmo formato e custo de antes.
const scrypt = (senha, sal, tam, opcoes) => new Promise((ok, erro) =>
  crypto.scrypt(senha, sal, tam, opcoes, (e, h) => (e ? erro(e) : ok(h))));

async function hashSenha(senha) {
  const sal = crypto.randomBytes(16);
  const h = await scrypt(senha, sal, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${sal.toString('base64')}$${h.toString('base64')}`;
}

async function confereSenha(senha, armazenado) {
  if (!armazenado || !armazenado.startsWith('scrypt$')) return false;
  const [, n, salB64, hB64] = armazenado.split('$');
  const esperado = Buffer.from(hB64, 'base64');
  const h = await scrypt(senha, Buffer.from(salB64, 'base64'), esperado.length, { N: Number(n), r: 8, p: 1 });
  return crypto.timingSafeEqual(h, esperado);
}

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

// Confere o nome digitado com o da lista da turma: sem acentos, sem maiúsculas, primeiro e último nomes iguais.
const normaliza = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
function nomeConfere(digitado, cadastrado) {
  const a = normaliza(digitado), b = normaliza(cadastrado);
  if (a.length < 2 || b.length < 2) return false;
  return a[0] === b[0] && a[a.length - 1] === b[b.length - 1];
}
const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

function lerCookie(request, nome) {
  const c = request.headers.get('cookie') || '';
  const m = c.split(';').map((s) => s.trim()).find((s) => s.startsWith(nome + '='));
  return m ? decodeURIComponent(m.slice(nome.length + 1)) : null;
}

// Marcador visível ao navegador (sem segredo): só diz "há sessão" para a trava de navegação
// das páginas de disciplina decidir sem consultar a API. A autorização real é o cookie 'sessao'.
const marcador = (ativo) => ({
  name: 'aluno', value: ativo ? '1' : '', path: '/', httpOnly: false, secure: true,
  sameSite: 'Lax', maxAge: ativo ? SESSAO_HORAS * 3600 : 0,
});

async function criarSessao(pool, alunoId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.request()
    .input('h', sql.Char(64), sha256(token))
    .input('a', sql.Int, alunoId)
    .input('horas', sql.Int, SESSAO_HORAS)
    .query(`INSERT INTO dbo.sessao (token_hash, aluno_id, expira_em) VALUES (@h, @a, DATEADD(HOUR, @horas, SYSUTCDATETIME()));
DELETE TOP (200) FROM dbo.sessao WHERE expira_em < DATEADD(DAY, -1, SYSUTCDATETIME());   -- limpeza das sessões vencidas`);
  return {
    name: 'sessao', value: token, path: '/', httpOnly: true, secure: true,
    sameSite: 'Lax', maxAge: SESSAO_HORAS * 3600,
  };
}

async function alunoDaSessao(request) {
  const token = lerCookie(request, 'sessao');
  if (!token) return null;
  const pool = await getPool();
  const r = await pool.request()
    .input('h', sql.Char(64), sha256(token))
    .query(`SELECT a.id, a.nome, a.matricula, i.sigla AS instituicao, a.nome_social, a.email,
                   IIF(a.foto IS NULL, 0, 1) AS tem_foto
            FROM dbo.sessao s JOIN dbo.aluno a ON a.id = s.aluno_id
            JOIN dbo.instituicao i ON i.id = a.instituicao_id
            WHERE s.token_hash = @h AND s.expira_em > SYSUTCDATETIME() AND a.status = 'ativo'`);
  return r.recordset[0] || null;
}

async function buscarAluno(pool, instituicao, matricula) {
  const r = await pool.request()
    .input('i', sql.VarChar(20), String(instituicao || '').trim())
    .input('m', sql.VarChar(30), String(matricula || '').trim())
    .query(`SELECT a.* FROM dbo.aluno a JOIN dbo.instituicao i ON i.id = a.instituicao_id
            WHERE i.sigla = @i AND a.matricula = @m`);
  return r.recordset[0] || null;
}

const erroInterno = (context, err) => {
  context.error(err);
  return resposta(500, { erro: 'Serviço indisponível no momento. Tente novamente em instantes.' });
};

// ---------- GET /api/instituicoes ----------
app.http('instituicoes', {
  methods: ['GET'], authLevel: 'anonymous', route: 'instituicoes',
  handler: async (request, context) => {
    try {
      const pool = await getPool();
      const r = await pool.request().query('SELECT sigla, nome FROM dbo.instituicao ORDER BY nome');
      return resposta(200, r.recordset);
    } catch (err) { return erroInterno(context, err); }
  },
});

// ---------- POST /api/auth/primeiro-acesso ----------
// O aluno confirma a identidade com a instituição, a matrícula e o nome como consta na lista da turma
// (primeiro e último nomes). O e-mail é opcional: se informado, fica guardado no cadastro.
app.http('primeiroAcesso', {
  methods: ['POST'], authLevel: 'anonymous', route: 'auth/primeiro-acesso',
  handler: async (request, context) => {
    try {
      const b = await request.json().catch(() => ({}));
      const senha = String(b.senha || '');
      if (senha.length < 10) return resposta(400, { erro: 'A senha deve ter pelo menos 10 caracteres.' });
      const email = String(b.email || '').trim().toLowerCase();
      if (email && (!emailValido(email) || email.length > 254)) return resposta(400, { erro: 'E-mail inválido. Ele é opcional: pode deixar em branco.' });
      const pool = await getPool();
      const aluno = await buscarAluno(pool, b.instituicao, b.matricula);
      if (!aluno || aluno.status !== 'pendente' || !nomeConfere(b.nome, aluno.nome)) {
        return resposta(400, { erro: 'Não encontramos um primeiro acesso pendente com esses dados. Confira a instituição, a matrícula e o nome (primeiro e último) como consta na lista da turma.' });
      }
      await pool.request()
        .input('id', sql.Int, aluno.id)
        .input('h', sql.VarChar(255), await hashSenha(senha))
        .input('e', sql.VarChar(254), email || null)
        .query(`UPDATE dbo.aluno SET senha_hash = @h, senha_definida_em = SYSUTCDATETIME(),
                status = 'ativo', tentativas_falhas = 0, bloqueado_ate = NULL,
                email = ISNULL(@e, email) WHERE id = @id`);
      const cookie = await criarSessao(pool, aluno.id);
      return resposta(200, { ok: true, nome: aluno.nome }, { cookies: [cookie, marcador(true)] });
    } catch (err) { return erroInterno(context, err); }
  },
});

// ---------- POST /api/auth/login ----------
app.http('login', {
  methods: ['POST'], authLevel: 'anonymous', route: 'auth/login',
  handler: async (request, context) => {
    try {
      const b = await request.json().catch(() => ({}));
      const pool = await getPool();
      const aluno = await buscarAluno(pool, b.instituicao, b.matricula);
      const generico = { erro: 'Instituição, matrícula ou senha incorretas.' };
      if (!aluno) return resposta(401, generico);
      if (aluno.status === 'pendente') {
        return resposta(409, { erro: 'Este é o seu primeiro acesso: use a aba "Primeiro acesso" para criar a sua senha.' });
      }
      if (aluno.bloqueado_ate && new Date(aluno.bloqueado_ate) > new Date()) {
        return resposta(429, { erro: `Muitas tentativas. Tente de novo em até ${BLOQUEIO_MIN} minutos.` });
      }
      if (aluno.status !== 'ativo' || !(await confereSenha(String(b.senha || ''), aluno.senha_hash))) {
        const falhas = aluno.tentativas_falhas + 1;
        await pool.request()
          .input('id', sql.Int, aluno.id).input('f', sql.TinyInt, falhas >= MAX_FALHAS ? 0 : falhas)
          .input('bloq', sql.Bit, falhas >= MAX_FALHAS ? 1 : 0).input('min', sql.Int, BLOQUEIO_MIN)
          .query(`UPDATE dbo.aluno SET tentativas_falhas = @f,
                  bloqueado_ate = CASE WHEN @bloq = 1 THEN DATEADD(MINUTE, @min, SYSUTCDATETIME()) ELSE bloqueado_ate END
                  WHERE id = @id`);
        return resposta(401, generico);
      }
      await pool.request().input('id', sql.Int, aluno.id)
        .query('UPDATE dbo.aluno SET tentativas_falhas = 0, bloqueado_ate = NULL WHERE id = @id');
      const cookie = await criarSessao(pool, aluno.id);
      return resposta(200, { ok: true, nome: aluno.nome }, { cookies: [cookie, marcador(true)] });
    } catch (err) { return erroInterno(context, err); }
  },
});

// ---------- POST /api/auth/esqueci ----------
// O aluno pede nova senha; o pedido aparece no painel do professor, que libera com "Redefinir senha".
// A resposta é sempre a mesma, para não revelar quais matrículas existem.
// Cada aluno gera no máximo um pedido por dia; o teto geral (150/hora) só protege contra abuso.
const ASSUNTO_SENHA = 'Redefinição de senha';
app.http('esqueciSenha', {
  methods: ['POST'], authLevel: 'anonymous', route: 'auth/esqueci',
  handler: async (request, context) => {
    const ok = resposta(200, { ok: true, mensagem: 'Pedido registrado. Se os dados conferirem com a lista da turma, o professor recebe o pedido. Quando ele liberar, use a aba "Primeiro acesso" para criar a nova senha.' });
    try {
      const b = await request.json().catch(() => ({}));
      if (b.site) return ok;                                    // campo invisível: robô
      if (!b.instituicao || !b.matricula || normaliza(b.nome).length < 2) {
        return resposta(400, { erro: 'Informe a instituição, a matrícula e o seu nome (primeiro e último).' });
      }
      const pool = await getPool();
      const lim = await pool.request().input('s', sql.NVarChar(200), ASSUNTO_SENHA).query(`
SELECT COUNT(*) AS n FROM dbo.mensagem
WHERE origem = 'aluno' AND assunto = @s AND criado_em > DATEADD(HOUR, -1, SYSUTCDATETIME())`);
      if (lim.recordset[0].n >= 150) return resposta(429, { erro: 'Muitos pedidos em pouco tempo. Tente novamente mais tarde.' });
      const aluno = await buscarAluno(pool, b.instituicao, b.matricula);
      const confere = aluno && aluno.status === 'ativo' && nomeConfere(b.nome, aluno.nome);
      if (!confere) return ok;
      const r = await pool.request().input('a', sql.Int, aluno.id).input('s', sql.NVarChar(200), ASSUNTO_SENHA).query(`
INSERT INTO dbo.mensagem (origem, aluno_id, assunto, texto)
SELECT 'aluno', @a, @s, N'Pedido feito na página de login; instituição, matrícula e nome conferem com a lista da turma.'
WHERE NOT EXISTS (SELECT 1 FROM dbo.mensagem WHERE origem = 'aluno' AND aluno_id = @a AND assunto = @s
                  AND status IN ('nova', 'lida') AND criado_em > DATEADD(DAY, -1, SYSUTCDATETIME()));
SELECT @@ROWCOUNT AS novo;`);
      if (r.recordset[0] && r.recordset[0].novo) {
        await avisarProfessor({ tipo: 'Pedido de redefinição de senha', de: `${aluno.nome} (matrícula ${aluno.matricula})`,
          assunto: '', texto: 'O aluno pediu nova senha na página de login. Libere em "Redefinir senha" no painel.' }, context);
      }
      return ok;
    } catch (err) { return erroInterno(context, err); }
  },
});

// ---------- POST /api/auth/logout ----------
app.http('logout', {
  methods: ['POST'], authLevel: 'anonymous', route: 'auth/logout',
  handler: async (request, context) => {
    try {
      const token = lerCookie(request, 'sessao');
      if (token) {
        const pool = await getPool();
        await pool.request().input('h', sql.Char(64), sha256(token))
          .query('DELETE FROM dbo.sessao WHERE token_hash = @h');
      }
      return resposta(200, { ok: true }, {
        cookies: [{ name: 'sessao', value: '', path: '/', httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 0 }, marcador(false)],
      });
    } catch (err) { return erroInterno(context, err); }
  },
});

// ---------- GET /api/aluno/me ----------
app.http('alunoMe', {
  methods: ['GET'], authLevel: 'anonymous', route: 'aluno/me',
  handler: async (request, context) => {
    try {
      const aluno = await alunoDaSessao(request);
      if (!aluno) return resposta(401, { erro: 'Sessão expirada. Entre novamente.' });
      const pool = await getPool();
      const t = await pool.request().input('a', sql.Int, aluno.id)
        .query(`SELECT d.id AS disciplina_id, d.nome AS disciplina, d.pagina, t.nome AS turma, t.semestre
                FROM dbo.matricula_turma mt JOIN dbo.turma t ON t.id = mt.turma_id
                JOIN dbo.disciplina d ON d.id = t.disciplina_id
                WHERE mt.aluno_id = @a AND t.ativa = 1 ORDER BY d.nome`);
      return resposta(200, { ...aluno, turmas: t.recordset });
    } catch (err) { return erroInterno(context, err); }
  },
});

// ---------- Perfil do aluno: nome social, e-mail (opcional) e foto ----------
// POST /api/aluno/perfil  { nome_social, email }
app.http('alunoPerfil', {
  methods: ['POST'], authLevel: 'anonymous', route: 'aluno/perfil',
  handler: async (request, context) => {
    try {
      const aluno = await alunoDaSessao(request);
      if (!aluno) return resposta(401, { erro: 'Sessão expirada. Entre novamente.' });
      const b = await request.json().catch(() => ({}));
      const social = String(b.nome_social || '').trim().replace(/\s+/g, ' ');
      const email = String(b.email || '').trim().toLowerCase();
      if (social.length > 150) return resposta(400, { erro: 'Nome social com até 150 caracteres.' });
      if (email && (!emailValido(email) || email.length > 254)) return resposta(400, { erro: 'E-mail inválido.' });
      const pool = await getPool();
      await pool.request().input('a', sql.Int, aluno.id)
        .input('s', sql.NVarChar(150), social || null).input('e', sql.VarChar(254), email || null)
        .query('UPDATE dbo.aluno SET nome_social = @s, email = @e WHERE id = @a');
      return resposta(200, { ok: true });
    } catch (err) { return erroInterno(context, err); }
  },
});

// GET /api/aluno/foto — foto do próprio aluno; POST envia { imagem: "data:image/jpeg;base64,..." }; DELETE remove
const FOTO_MAX = 150 * 1024;
// Confere os primeiros bytes do arquivo (assinatura) com o tipo declarado.
function assinaturaConfere(buf, tipo) {
  if (tipo === 'image/jpeg') return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (tipo === 'image/png') return buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (tipo === 'image/webp') return buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
  return false;
}
app.http('alunoFoto', {
  methods: ['GET', 'POST', 'DELETE'], authLevel: 'anonymous', route: 'aluno/foto',
  handler: async (request, context) => {
    try {
      const aluno = await alunoDaSessao(request);
      if (!aluno) return resposta(401, { erro: 'Sessão expirada. Entre novamente.' });
      const pool = await getPool();
      if (request.method === 'GET') {
        const r = await pool.request().input('a', sql.Int, aluno.id).query('SELECT foto, foto_tipo FROM dbo.aluno WHERE id = @a');
        const x = r.recordset[0];
        if (!x || !x.foto) return { status: 404, headers: { 'Cache-Control': 'no-store' } };
        return { status: 200, body: x.foto, headers: { 'Content-Type': x.foto_tipo || 'image/jpeg', 'Cache-Control': 'private, no-store' } };
      }
      if (request.method === 'DELETE') {
        await pool.request().input('a', sql.Int, aluno.id).query('UPDATE dbo.aluno SET foto = NULL, foto_tipo = NULL WHERE id = @a');
        return resposta(200, { ok: true });
      }
      const b = await request.json().catch(() => ({}));
      const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.imagem || ''));
      if (!m) return resposta(400, { erro: 'Envie uma imagem JPEG, PNG ou WebP.' });
      const buf = Buffer.from(m[2], 'base64');
      if (!assinaturaConfere(buf, m[1])) return resposta(400, { erro: 'O arquivo não é uma imagem JPEG, PNG ou WebP válida.' });
      if (buf.length > FOTO_MAX) return resposta(400, { erro: 'Imagem grande demais (máximo de 150 KB depois de reduzida).' });
      await pool.request().input('a', sql.Int, aluno.id).input('f', sql.VarBinary(sql.MAX), buf).input('t', sql.VarChar(20), m[1])
        .query('UPDATE dbo.aluno SET foto = @f, foto_tipo = @t WHERE id = @a');
      return resposta(200, { ok: true });
    } catch (err) { return erroInterno(context, err); }
  },
});
