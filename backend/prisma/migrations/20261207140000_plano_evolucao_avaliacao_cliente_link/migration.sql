-- Plano de Evolução: Avaliação de Clientes por formulário com link público (regulamento 6.2.1/6.2.2).
-- Só tabela nova. O token do link nunca é gravado: só o sha256 dele. As chaves são RESTRICT (a resposta do cliente é evidência).

CREATE TABLE "plano_avaliacoes_clientes" (
    "id" SERIAL NOT NULL,
    "cicloId" INTEGER NOT NULL,
    "participanteId" INTEGER NOT NULL,
    "codemp" INTEGER NOT NULL,
    "codpro" INTEGER NOT NULL,
    "codcli" INTEGER,
    "clienteNome" VARCHAR(120),
    "descricao" VARCHAR(160),
    "tokenHash" VARCHAR(64) NOT NULL,
    "expiraEm" TIMESTAMPTZ(6) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'gerado',
    "nota1" INTEGER,
    "nota2" INTEGER,
    "nota3" INTEGER,
    "nota4" INTEGER,
    "nota5" INTEGER,
    "comentario" VARCHAR(1000),
    "respondidoEm" TIMESTAMPTZ(6),
    "canceladoEm" TIMESTAMPTZ(6),
    "criadoPor" INTEGER NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plano_avaliacoes_clientes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "plano_avaliacoes_clientes_notas_ck" CHECK (
      ("nota1" IS NULL OR "nota1" BETWEEN 0 AND 10) AND ("nota2" IS NULL OR "nota2" BETWEEN 0 AND 10) AND ("nota3" IS NULL OR "nota3" BETWEEN 0 AND 10)
      AND ("nota4" IS NULL OR "nota4" BETWEEN 0 AND 10) AND ("nota5" IS NULL OR "nota5" BETWEEN 0 AND 10)
    )
);

CREATE UNIQUE INDEX "plano_avaliacoes_clientes_tokenHash_key" ON "plano_avaliacoes_clientes"("tokenHash");
CREATE INDEX "plano_avaliacoes_clientes_cicloId_participanteId_idx" ON "plano_avaliacoes_clientes"("cicloId", "participanteId");
ALTER TABLE "plano_avaliacoes_clientes" ADD CONSTRAINT "plano_avaliacoes_clientes_cicloId_fkey" FOREIGN KEY ("cicloId") REFERENCES "plano_ciclos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plano_avaliacoes_clientes" ADD CONSTRAINT "plano_avaliacoes_clientes_participanteId_fkey" FOREIGN KEY ("participanteId") REFERENCES "plano_participantes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
