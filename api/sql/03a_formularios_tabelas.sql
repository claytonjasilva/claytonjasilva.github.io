-- Fase F7 — formulários de avaliação continuada.
-- Parte 1 de 2. Rodar uma vez no Query editor do Azure SQL, logado como administrador.
-- Pode ser executado de novo sem efeito colateral (cria só o que falta).

-- 1) Formulários: conteúdo e gabarito ficam no banco; o gabarito nunca vai ao navegador do aluno
--    antes do encerramento.
IF OBJECT_ID('dbo.formulario') IS NULL
CREATE TABLE dbo.formulario (
  id             INT IDENTITY PRIMARY KEY,
  disciplina_id  INT NOT NULL REFERENCES dbo.disciplina(id),
  ordem          SMALLINT NOT NULL,
  titulo         NVARCHAR(200) NOT NULL,
  descricao      NVARCHAR(MAX) NULL,
  itens          NVARCHAR(MAX) NOT NULL,   -- JSON: questões, seções e figuras, na ordem
  gabarito       NVARCHAR(MAX) NOT NULL,   -- JSON: para cada questão objetiva, índices corretos
  origem         VARCHAR(100) NULL,        -- id do Google Forms de onde veio (se houver)
  criado_em      DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  atualizado_em  DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT uq_formulario_ordem UNIQUE (disciplina_id, ordem)
);

-- 2) Liberação por turma: o professor abre e encerra. Abertura e prazo podem ser agendados.
IF OBJECT_ID('dbo.formulario_turma') IS NULL
CREATE TABLE dbo.formulario_turma (
  formulario_id  INT NOT NULL REFERENCES dbo.formulario(id),
  turma_id       INT NOT NULL REFERENCES dbo.turma(id),
  abre_em        DATETIME2 NOT NULL,       -- UTC
  fecha_em       DATETIME2 NULL,           -- prazo opcional (UTC)
  encerrado_em   DATETIME2 NULL,           -- encerramento manual
  PRIMARY KEY (formulario_id, turma_id)
);

-- 3) Respostas: uma linha por aluno e formulário; cada novo envio substitui o anterior.
--    Depois do encerramento não há novos envios, então a nota registrada é a "última no encerramento".
IF OBJECT_ID('dbo.resposta_formulario') IS NULL
CREATE TABLE dbo.resposta_formulario (
  formulario_id  INT NOT NULL REFERENCES dbo.formulario(id),
  turma_id       INT NOT NULL REFERENCES dbo.turma(id),
  aluno_id       INT NOT NULL REFERENCES dbo.aluno(id),
  respostas      NVARCHAR(MAX) NOT NULL,   -- JSON
  pontos         DECIMAL(7,3) NOT NULL,
  questoes       SMALLINT NOT NULL,
  percentual     DECIMAL(5,1) NOT NULL,    -- 0 a 100, só questões objetivas
  envios         INT NOT NULL DEFAULT 1,
  enviado_em     DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY (formulario_id, turma_id, aluno_id)
);

-- 4) Teste em sala (0 a 10), lançado pelo professor; só o próprio aluno vê.
IF OBJECT_ID('dbo.nota_teste') IS NULL
CREATE TABLE dbo.nota_teste (
  turma_id    INT NOT NULL REFERENCES dbo.turma(id),
  aluno_id    INT NOT NULL REFERENCES dbo.aluno(id),
  nota        DECIMAL(4,2) NOT NULL CHECK (nota BETWEEN 0 AND 10),
  lancado_em  DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY (turma_id, aluno_id)
);
-- Conferência
SELECT name FROM sys.tables WHERE name IN ('formulario', 'formulario_turma', 'resposta_formulario', 'nota_teste') ORDER BY name;
