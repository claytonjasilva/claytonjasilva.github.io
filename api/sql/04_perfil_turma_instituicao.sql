-- Revisão de 14/12/2026: e-mail opcional, nome social e foto do aluno; dia e turno da turma.
-- Aplicar no Query editor do portal (conta Microsoft do professor), um comando por vez.
ALTER TABLE dbo.aluno ALTER COLUMN email VARCHAR(254) NULL;
ALTER TABLE dbo.aluno ADD nome_social NVARCHAR(150) NULL, foto VARBINARY(MAX) NULL, foto_tipo VARCHAR(20) NULL;
ALTER TABLE dbo.turma ADD horario NVARCHAR(80) NULL;
