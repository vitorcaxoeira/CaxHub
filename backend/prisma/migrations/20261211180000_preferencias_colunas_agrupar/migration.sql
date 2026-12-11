-- Agrupamento da lista por usuário (11/12/2026): colunas dos níveis, na ordem; vazio = sem agrupar.
ALTER TABLE "preferencias_colunas" ADD COLUMN "agrupar" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
