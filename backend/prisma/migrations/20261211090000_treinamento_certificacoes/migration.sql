-- CreateTable
CREATE TABLE "treinamento_importacoes" (
    "id" SERIAL NOT NULL,
    "arquivo" VARCHAR(255) NOT NULL,
    "unidade" VARCHAR(500),
    "emitido_em" TIMESTAMP(3),
    "importado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importado_por" INTEGER,
    "alunos" INTEGER NOT NULL DEFAULT 0,
    "certificacoes" INTEGER NOT NULL DEFAULT 0,
    "novas" INTEGER NOT NULL DEFAULT 0,
    "alteradas" INTEGER NOT NULL DEFAULT 0,
    "inalteradas" INTEGER NOT NULL DEFAULT 0,
    "removidas" INTEGER NOT NULL DEFAULT 0,
    "avisos" JSONB,

    CONSTRAINT "treinamento_importacoes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_trilhas" (
    "id" SERIAL NOT NULL,
    "nome" VARCHAR(255) NOT NULL,
    "nome_normalizado" VARCHAR(255) NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "treinamento_trilhas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_alunos" (
    "id" SERIAL NOT NULL,
    "nome" VARCHAR(255) NOT NULL,
    "nome_normalizado" VARCHAR(255) NOT NULL,
    "numemp" INTEGER,
    "tipcol" INTEGER,
    "numcad" INTEGER,
    "vinculo_origem" VARCHAR(20),
    "vinculado_em" TIMESTAMP(3),
    "vinculado_por" INTEGER,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "treinamento_alunos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_certificacoes" (
    "id" SERIAL NOT NULL,
    "aluno_id" INTEGER NOT NULL,
    "trilha_id" INTEGER NOT NULL,
    "certificado" BOOLEAN NOT NULL DEFAULT false,
    "aproveitamento" DECIMAL(7,2),
    "forma" VARCHAR(100),
    "validade_trilha" DATE,
    "validade" DATE,
    "equivalencia" BOOLEAN NOT NULL DEFAULT false,
    "ultima_tentativa_em" DATE,
    "assinatura" VARCHAR(64) NOT NULL,
    "removida_no_relatorio" BOOLEAN NOT NULL DEFAULT false,
    "importacao_id" INTEGER,
    "alerta_dias" INTEGER,
    "alerta_validade" DATE,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "treinamento_certificacoes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_recursos" (
    "id" SERIAL NOT NULL,
    "certificacao_id" INTEGER NOT NULL,
    "ordem" INTEGER NOT NULL,
    "nome" VARCHAR(255) NOT NULL,
    "tipo" VARCHAR(50),
    "nota" DECIMAL(7,2),
    "situacao" VARCHAR(60),
    "validade" DATE,

    CONSTRAINT "treinamento_recursos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_tentativas" (
    "id" SERIAL NOT NULL,
    "recurso_id" INTEGER NOT NULL,
    "ordem" INTEGER NOT NULL,
    "numero" INTEGER,
    "nota" DECIMAL(7,2),
    "situacao" VARCHAR(60),
    "realizada_em" DATE,
    "validade" DATE,

    CONSTRAINT "treinamento_tentativas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_badges" (
    "id" SERIAL NOT NULL,
    "bloco" VARCHAR(120) NOT NULL,
    "nome" VARCHAR(200) NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "treinamento_badges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_badge_provas" (
    "id" SERIAL NOT NULL,
    "badge_id" INTEGER NOT NULL,
    "modulo" VARCHAR(200) NOT NULL,
    "prova" VARCHAR(255) NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "sem_liberacao" BOOLEAN NOT NULL DEFAULT false,
    "trilha_id" INTEGER,

    CONSTRAINT "treinamento_badge_provas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_trilhas_nome_normalizado_key" ON "treinamento_trilhas"("nome_normalizado");

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_alunos_nome_normalizado_key" ON "treinamento_alunos"("nome_normalizado");

-- CreateIndex
CREATE INDEX "treinamento_alunos_numemp_tipcol_numcad_idx" ON "treinamento_alunos"("numemp", "tipcol", "numcad");

-- CreateIndex
CREATE INDEX "treinamento_certificacoes_validade_idx" ON "treinamento_certificacoes"("validade");

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_certificacoes_aluno_id_trilha_id_key" ON "treinamento_certificacoes"("aluno_id", "trilha_id");

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_recursos_certificacao_id_ordem_key" ON "treinamento_recursos"("certificacao_id", "ordem");

-- CreateIndex
CREATE INDEX "treinamento_tentativas_realizada_em_idx" ON "treinamento_tentativas"("realizada_em");

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_tentativas_recurso_id_ordem_key" ON "treinamento_tentativas"("recurso_id", "ordem");

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_badges_bloco_nome_key" ON "treinamento_badges"("bloco", "nome");

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_badge_provas_badge_id_modulo_prova_key" ON "treinamento_badge_provas"("badge_id", "modulo", "prova");

-- AddForeignKey
ALTER TABLE "treinamento_importacoes" ADD CONSTRAINT "treinamento_importacoes_importado_por_fkey" FOREIGN KEY ("importado_por") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_alunos" ADD CONSTRAINT "treinamento_alunos_vinculado_por_fkey" FOREIGN KEY ("vinculado_por") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_certificacoes" ADD CONSTRAINT "treinamento_certificacoes_aluno_id_fkey" FOREIGN KEY ("aluno_id") REFERENCES "treinamento_alunos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_certificacoes" ADD CONSTRAINT "treinamento_certificacoes_trilha_id_fkey" FOREIGN KEY ("trilha_id") REFERENCES "treinamento_trilhas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_recursos" ADD CONSTRAINT "treinamento_recursos_certificacao_id_fkey" FOREIGN KEY ("certificacao_id") REFERENCES "treinamento_certificacoes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_tentativas" ADD CONSTRAINT "treinamento_tentativas_recurso_id_fkey" FOREIGN KEY ("recurso_id") REFERENCES "treinamento_recursos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_badge_provas" ADD CONSTRAINT "treinamento_badge_provas_badge_id_fkey" FOREIGN KEY ("badge_id") REFERENCES "treinamento_badges"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_badge_provas" ADD CONSTRAINT "treinamento_badge_provas_trilha_id_fkey" FOREIGN KEY ("trilha_id") REFERENCES "treinamento_trilhas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

