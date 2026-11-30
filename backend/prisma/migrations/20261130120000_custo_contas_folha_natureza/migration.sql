-- Custo-hora do CLT (30/11/2026): cada conta incluida passa a dizer o que entra no custo: debito, credito ou saldo (debito - credito).
-- Aditiva: o padrao 'debito' e a regra que valia ate aqui, entao nenhum custo muda ate alguem trocar a opcao e recalcular.

-- AlterTable
ALTER TABLE "custo_contas_folha" ADD COLUMN "natureza" VARCHAR(10) NOT NULL DEFAULT 'debito';
