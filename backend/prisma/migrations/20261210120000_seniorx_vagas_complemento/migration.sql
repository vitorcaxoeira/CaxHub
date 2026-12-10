-- CreateTable
CREATE TABLE "seniorx_vagas_complemento" (
    "vaga_id" TEXT NOT NULL,
    "propostas_feitas" INTEGER,
    "propostas_aceitas" INTEGER,
    "indicacao_interna" BOOLEAN,
    "preenchida_internamente" BOOLEAN,
    "admitido_numemp" INTEGER,
    "admitido_tipcol" INTEGER,
    "admitido_numcad" INTEGER,
    "observacao" TEXT,
    "atualizado_em" TIMESTAMP(3) NOT NULL,
    "atualizado_por" INTEGER,

    CONSTRAINT "seniorx_vagas_complemento_pkey" PRIMARY KEY ("vaga_id")
);

-- AddForeignKey
ALTER TABLE "seniorx_vagas_complemento" ADD CONSTRAINT "seniorx_vagas_complemento_vaga_id_fkey" FOREIGN KEY ("vaga_id") REFERENCES "seniorx_vagas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seniorx_vagas_complemento" ADD CONSTRAINT "seniorx_vagas_complemento_atualizado_por_fkey" FOREIGN KEY ("atualizado_por") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
