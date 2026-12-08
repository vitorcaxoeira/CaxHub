-- Departamentos-alvo do processo de bonificação (N:N processo x departamento, config nativa).
CREATE TABLE "bonificacao_processo_departamentos" (
    "processo_id" INTEGER NOT NULL,
    "codemp" INTEGER NOT NULL,
    "depexe" INTEGER NOT NULL,

    CONSTRAINT "bonificacao_processo_departamentos_pkey" PRIMARY KEY ("processo_id","codemp","depexe")
);

CREATE INDEX "bonificacao_processo_departamentos_codemp_depexe_idx" ON "bonificacao_processo_departamentos"("codemp", "depexe");

ALTER TABLE "bonificacao_processo_departamentos" ADD CONSTRAINT "bonificacao_processo_departamentos_processo_id_fkey" FOREIGN KEY ("processo_id") REFERENCES "bonificacao_processos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
