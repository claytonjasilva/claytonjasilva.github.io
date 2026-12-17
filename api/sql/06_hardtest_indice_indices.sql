-- Ajustes do hard test de 16/12/2026. Aplicar no Query editor (conta Microsoft do professor),
-- cada bloco num envio separado. Pode ser executado de novo sem efeito colateral.

-- 1) Índice de engajamento: semanas de 7 dias contadas a partir do início da turma (antes: semanas de
--    domingo a sábado) e data de Brasília em todo o cálculo (antes: UTC em parte dele).
CREATE OR ALTER VIEW dbo.vw_indice_engajamento AS
WITH hoje AS (
  SELECT CAST(DATEADD(HOUR, -3, SYSUTCDATETIME()) AS DATE) AS dia
),
base AS (
  SELECT mt.turma_id, mt.aluno_id, t.disciplina_id, t.inicio,
         DATEDIFF(DAY, t.inicio, h.dia) / 7 + 1 AS semanas_decorridas
  FROM dbo.matricula_turma mt
  JOIN dbo.turma t ON t.id = mt.turma_id
  CROSS JOIN hoje h
  WHERE t.inicio IS NOT NULL
),
liberados AS (
  SELECT b.turma_id, b.aluno_id,
         COUNT(c.id)                    AS unidades_liberadas,
         SUM(c.tempo_estimado_min) * 60 AS segundos_referencia
  FROM base b
  CROSS JOIN hoje h
  JOIN dbo.conteudo c ON c.disciplina_id = b.disciplina_id
   AND (c.liberado_em IS NULL OR c.liberado_em <= h.dia)
  GROUP BY b.turma_id, b.aluno_id
),
por_conteudo AS (
  SELECT b.turma_id, b.aluno_id, c.id AS conteudo_id, c.tempo_estimado_min,
         SUM(a.segundos_ativos) AS segundos
  FROM base b
  JOIN dbo.conteudo c ON c.disciplina_id = b.disciplina_id
  JOIN dbo.atividade_diaria a ON a.aluno_id = b.aluno_id AND a.conteudo_id = c.id AND a.dia >= b.inicio
  GROUP BY b.turma_id, b.aluno_id, c.id, c.tempo_estimado_min
),
uso AS (
  SELECT turma_id, aluno_id,
         SUM(IIF(segundos >= tempo_estimado_min * 18, 1, 0)) AS unidades_acessadas,  -- 30% do tempo
         SUM(segundos)                                       AS segundos_ativos
  FROM por_conteudo
  GROUP BY turma_id, aluno_id
),
semanas AS (
  SELECT x.turma_id, x.aluno_id, COUNT(*) AS semanas_com_estudo
  FROM (
    SELECT b.turma_id, b.aluno_id, DATEDIFF(DAY, b.inicio, a.dia) / 7 AS semana
    FROM base b
    JOIN dbo.conteudo c ON c.disciplina_id = b.disciplina_id
    JOIN dbo.atividade_diaria a ON a.aluno_id = b.aluno_id AND a.conteudo_id = c.id AND a.dia >= b.inicio
    GROUP BY b.turma_id, b.aluno_id, DATEDIFF(DAY, b.inicio, a.dia) / 7
    HAVING SUM(a.segundos_ativos) >= 1800
  ) x
  GROUP BY x.turma_id, x.aluno_id
)
SELECT b.turma_id, b.aluno_id,
  CAST(ROUND(
      40.0 * ISNULL(1.0 * u.unidades_acessadas / NULLIF(l.unidades_liberadas, 0), 0)
    + 30.0 * IIF(ISNULL(1.0 * u.segundos_ativos / NULLIF(l.segundos_referencia, 0), 0) > 1, 1,
                 ISNULL(1.0 * u.segundos_ativos / NULLIF(l.segundos_referencia, 0), 0))
    + 30.0 * IIF(ISNULL(1.0 * s.semanas_com_estudo / NULLIF(b.semanas_decorridas, 0), 0) > 1, 1,
                 ISNULL(1.0 * s.semanas_com_estudo / NULLIF(b.semanas_decorridas, 0), 0))
  , 1) AS DECIMAL(5,1)) AS indice
FROM base b
LEFT JOIN liberados l ON l.turma_id = b.turma_id AND l.aluno_id = b.aluno_id
LEFT JOIN uso       u ON u.turma_id = b.turma_id AND u.aluno_id = b.aluno_id
LEFT JOIN semanas   s ON s.turma_id = b.turma_id AND s.aluno_id = b.aluno_id;

-- 2) Índices de apoio (as tabelas só tinham as chaves primárias)
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_mensagem_painel') CREATE INDEX ix_mensagem_painel ON dbo.mensagem (origem, status, criado_em DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_mensagem_aluno') CREATE INDEX ix_mensagem_aluno ON dbo.mensagem (aluno_id, criado_em);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_atividade_aluno_dia') CREATE INDEX ix_atividade_aluno_dia ON dbo.atividade_diaria (aluno_id, dia) INCLUDE (segundos_ativos, ultimo_sinal);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_matricula_turma') CREATE INDEX ix_matricula_turma ON dbo.matricula_turma (turma_id) INCLUDE (aluno_id);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_sessao_expira') CREATE INDEX ix_sessao_expira ON dbo.sessao (expira_em);

-- 3) Limpeza única das sessões vencidas (depois, o próprio login apaga as vencidas há mais de 1 dia)
DELETE FROM dbo.sessao WHERE expira_em < DATEADD(DAY, -1, SYSUTCDATETIME());
