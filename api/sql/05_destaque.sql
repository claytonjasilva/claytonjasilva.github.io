-- Coluna "Assuntos de interesse" da página principal (links curados pelo professor).
-- Itens não são excluídos: o professor oculta (visivel = 0).
IF OBJECT_ID('dbo.destaque') IS NULL
CREATE TABLE dbo.destaque (
  id INT IDENTITY(1,1) CONSTRAINT pk_destaque PRIMARY KEY,
  area VARCHAR(30) NOT NULL,
  titulo NVARCHAR(200) NOT NULL,
  resumo NVARCHAR(400) NULL,
  url VARCHAR(500) NOT NULL,
  fonte NVARCHAR(120) NULL,
  publicado_em DATE NULL,
  visivel BIT NOT NULL CONSTRAINT df_destaque_visivel DEFAULT 1,
  criado_em DATETIME2 NOT NULL CONSTRAINT df_destaque_criado DEFAULT SYSUTCDATETIME()
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_destaque_lista')
  CREATE INDEX ix_destaque_lista ON dbo.destaque (visivel, publicado_em DESC);
