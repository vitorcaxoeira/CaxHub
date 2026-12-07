-- Plano de Evolução: anexos de evidência da apuração (regulamento 11.2). Só tabela nova; chaves RESTRICT (evidência é histórico).
CREATE TABLE "plano_apuracao_anexos" (
    "id" SERIAL NOT NULL,
    "cicloId" INTEGER NOT NULL,
    "participanteId" INTEGER NOT NULL,
    "categoria" VARCHAR(16) NOT NULL,
    "nomeArquivo" VARCHAR(255) NOT NULL,
    "caminhoArquivo" VARCHAR(500) NOT NULL,
    "tamanhoBytes" INTEGER NOT NULL,
    "mimeType" VARCHAR(100) NOT NULL,
    "enviadoPor" INTEGER NOT NULL,
    "enviadoPeloConsultor" BOOLEAN NOT NULL DEFAULT false,
    "enviadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plano_apuracao_anexos_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "plano_apuracao_anexos_cicloId_participanteId_categoria_idx" ON "plano_apuracao_anexos"("cicloId", "participanteId", "categoria");
ALTER TABLE "plano_apuracao_anexos" ADD CONSTRAINT "plano_apuracao_anexos_cicloId_fkey" FOREIGN KEY ("cicloId") REFERENCES "plano_ciclos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plano_apuracao_anexos" ADD CONSTRAINT "plano_apuracao_anexos_participanteId_fkey" FOREIGN KEY ("participanteId") REFERENCES "plano_participantes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
