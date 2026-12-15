-- Histórico da proposta (Gestão Propostas › Histórico, 15/12/2026): registros do que foi alinhado com o cliente ou passado ao suporte, com alvos do
-- cronograma e consultores. 100% CaxHub (nada vai à USU_TE777PROOB do Senior). Só aditiva.

-- CreateTable
CREATE TABLE "proposta_historico_tipos" (
    "id" SERIAL NOT NULL,
    "nome" VARCHAR(80) NOT NULL,
    "descricao" VARCHAR(250),
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "criado_por_id" INTEGER,
    "criado_em" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proposta_historico_tipos_pkey" PRIMARY KEY ("id")
);

-- Nome do tipo único sem distinguir maiúsculas (o Prisma não declara índice por expressão: fica só aqui).
CREATE UNIQUE INDEX "proposta_historico_tipos_nome_lower_key" ON "proposta_historico_tipos" (lower("nome"));

-- Tipos iniciais; o admin mantém o cadastro depois.
INSERT INTO "proposta_historico_tipos" ("nome", "descricao", "ordem") VALUES
    ('Alinhamento com o cliente', 'O que foi combinado ou decidido com o cliente', 1),
    ('Passagem para o suporte', 'Informações repassadas ao suporte ao encerrar o projeto', 2);

-- CreateTable
CREATE TABLE "proposta_historicos" (
    "id" SERIAL NOT NULL,
    "codemp" INTEGER NOT NULL,
    "codpro" INTEGER NOT NULL,
    "tipo_id" INTEGER NOT NULL,
    "texto" VARCHAR(4000) NOT NULL,
    "alteracoes" JSONB,
    "criado_por_id" INTEGER,
    "criado_por_nome" VARCHAR(150) NOT NULL,
    "criado_em" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proposta_historicos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proposta_historico_alvos" (
    "id" SERIAL NOT NULL,
    "historico_id" INTEGER NOT NULL,
    "tipo_alvo" VARCHAR(12) NOT NULL,
    "seqite" INTEGER,
    "estrutura_atividade_id" INTEGER,
    "rotulo" VARCHAR(200) NOT NULL,

    CONSTRAINT "proposta_historico_alvos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proposta_historico_consultores" (
    "id" SERIAL NOT NULL,
    "historico_id" INTEGER NOT NULL,
    "codfor" INTEGER NOT NULL,
    "nome" VARCHAR(150) NOT NULL,
    "responsabilidade" VARCHAR(500),

    CONSTRAINT "proposta_historico_consultores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "proposta_historicos_codemp_codpro_criado_em_idx" ON "proposta_historicos"("codemp", "codpro", "criado_em" DESC);

-- CreateIndex
CREATE INDEX "proposta_historico_alvos_historico_id_idx" ON "proposta_historico_alvos"("historico_id");

-- CreateIndex
CREATE UNIQUE INDEX "proposta_historico_consultores_historico_id_codfor_key" ON "proposta_historico_consultores"("historico_id", "codfor");

-- AddForeignKey
ALTER TABLE "proposta_historicos" ADD CONSTRAINT "proposta_historicos_tipo_id_fkey" FOREIGN KEY ("tipo_id") REFERENCES "proposta_historico_tipos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposta_historico_alvos" ADD CONSTRAINT "proposta_historico_alvos_historico_id_fkey" FOREIGN KEY ("historico_id") REFERENCES "proposta_historicos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposta_historico_alvos" ADD CONSTRAINT "proposta_historico_alvos_estrutura_atividade_id_fkey" FOREIGN KEY ("estrutura_atividade_id") REFERENCES "estrutura_atividades"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposta_historico_consultores" ADD CONSTRAINT "proposta_historico_consultores_historico_id_fkey" FOREIGN KEY ("historico_id") REFERENCES "proposta_historicos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
