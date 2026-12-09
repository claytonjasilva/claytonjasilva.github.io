-- Fase F7 — parte 2 de 2: correção do índice de engajamento.
-- Rodar no Query editor, logado como administrador, DEPOIS da parte 1 (num envio separado).

-- 5) Índice de engajamento — correção da cobertura: um capítulo só conta como "estudado" quando
--    acumula ao menos 30% do tempo estimado (9 min num capítulo de 30 min). Antes, abrir bastava.
CREATE OR ALTER VIEW dbo.vw_indice_engajamento AS
WITH base AS (
  SELECT mt.turma_id, mt.aluno_id, t.disciplina_id, t.inicio,
         DATEDIFF(WEEK, t.inicio, CAST(SYSUTCDATETIME() AS DATE)) + 1 AS semanas_decorridas
  FROM dbo.matricula_turma mt
  JOIN dbo.turma t ON t.id = mt.turma_id
  WHERE t.inicio IS NOT NULL
),
liberados AS (
  SELECT b.turma_id, b.aluno_id,
         COUNT(c.id)                    AS unidades_liberadas,
         SUM(c.tempo_estimado_min) * 60 AS segundos_referencia
  FROM base b
  JOIN dbo.conteudo c ON c.disciplina_id = b.disciplina_id
   AND (c.liberado_em IS NULL OR c.liberado_em <= CAST(SYSUTCDATETIME() AS DATE))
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
    SELECT b.turma_id, b.aluno_id, DATEDIFF(WEEK, b.inicio, a.dia) AS semana
    FROM base b
    JOIN dbo.conteudo c ON c.disciplina_id = b.disciplina_id
    JOIN dbo.atividade_diaria a ON a.aluno_id = b.aluno_id AND a.conteudo_id = c.id AND a.dia >= b.inicio
    GROUP BY b.turma_id, b.aluno_id, DATEDIFF(WEEK, b.inicio, a.dia)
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
