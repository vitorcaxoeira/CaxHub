-- Plano de Evolução: Índice de Eficiência Global pela fórmula do regulamento (item 6.5): Σ horas orçadas ÷ Σ horas executadas × 100 das
-- tarefas (itens) ENCERRADAS no ciclo, sem teto de 100%. O resultado guarda o orçado e quantos itens ficaram de fora por não ter hora executada.
-- Os campos "dentro/acima" eram da fórmula antiga e ficam opcionais (histórico).
ALTER TABLE "plano_ciclo_resultado_global" ADD COLUMN "orcadoMin" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "plano_ciclo_resultado_global" ADD COLUMN "itensSemHora" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "plano_ciclo_resultado_global" ALTER COLUMN "dentroMin" DROP NOT NULL;
ALTER TABLE "plano_ciclo_resultado_global" ALTER COLUMN "acimaMin" DROP NOT NULL;

-- Cumprimento de cronogramas passa a ser indicador AUTOMÁTICO (data prevista de fim obrigatória no item + encerramento pelo quadro).
UPDATE "plano_ciclo_indicadores" SET "tipo" = 'automatico' WHERE "chave" = 'cronograma';
