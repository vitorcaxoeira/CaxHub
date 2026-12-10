-- PDI da Senior X (espelho só leitura) e sessões de estudo do Start/Stop. Ver schema.prisma e a nota do vault caxhub-modulo-treinamento.
-- CreateTable
CREATE TABLE "seniorx_pdi_objetivos" (
    "id" VARCHAR(64) NOT NULL,
    "employee_id" VARCHAR(64) NOT NULL,
    "numemp" INTEGER,
    "tipcol" INTEGER,
    "numcad" INTEGER,
    "colaborador_nome" VARCHAR(200),
    "descricao" TEXT NOT NULL,
    "criterio_sucesso" TEXT,
    "competencia" VARCHAR(255),
    "prazo" DATE,
    "situacao" VARCHAR(20) NOT NULL,
    "percentual" DECIMAL(5,2),
    "criado_por_nome" VARCHAR(200),
    "atualizado_em_senior" TIMESTAMP(3),
    "visto_em_sync" TIMESTAMP(3) NOT NULL,
    "removido_em_senior" TIMESTAMP(3),

    CONSTRAINT "seniorx_pdi_objetivos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seniorx_pdi_acoes" (
    "id" VARCHAR(64) NOT NULL,
    "objetivo_id" VARCHAR(64) NOT NULL,
    "descricao" TEXT NOT NULL,
    "prazo" DATE,
    "situacao" VARCHAR(20) NOT NULL,
    "percentual" DECIMAL(5,2),
    "criado_por_nome" VARCHAR(200),
    "atualizado_em_senior" TIMESTAMP(3),
    "visto_em_sync" TIMESTAMP(3) NOT NULL,
    "removido_em_senior" TIMESTAMP(3),

    CONSTRAINT "seniorx_pdi_acoes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_pdi_sessoes" (
    "id" SERIAL NOT NULL,
    "usuario_id" INTEGER NOT NULL,
    "codemp" INTEGER,
    "codfor" INTEGER,
    "numemp" INTEGER NOT NULL,
    "tipcol" INTEGER NOT NULL,
    "numcad" INTEGER NOT NULL,
    "acao_id" VARCHAR(64) NOT NULL,
    "inicio" TIMESTAMPTZ(6) NOT NULL,
    "fim" TIMESTAMPTZ(6),
    "motivo_parada" VARCHAR(20),
    "observacao" VARCHAR(1000),
    "fechamento_solicitado_em" TIMESTAMPTZ(6),
    "excluida_em" TIMESTAMPTZ(6),
    "excluida_por" INTEGER,
    "ajustada_por" INTEGER,
    "ajustada_em" TIMESTAMPTZ(6),
    "criado_em" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "treinamento_pdi_sessoes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "seniorx_pdi_objetivos_numemp_tipcol_numcad_idx" ON "seniorx_pdi_objetivos"("numemp", "tipcol", "numcad");

-- CreateIndex
CREATE INDEX "seniorx_pdi_objetivos_employee_id_idx" ON "seniorx_pdi_objetivos"("employee_id");

-- CreateIndex
CREATE INDEX "seniorx_pdi_acoes_objetivo_id_idx" ON "seniorx_pdi_acoes"("objetivo_id");

-- CreateIndex
CREATE INDEX "treinamento_pdi_sessoes_usuario_id_fim_idx" ON "treinamento_pdi_sessoes"("usuario_id", "fim");

-- CreateIndex
CREATE INDEX "treinamento_pdi_sessoes_numemp_tipcol_numcad_inicio_idx" ON "treinamento_pdi_sessoes"("numemp", "tipcol", "numcad", "inicio");

-- CreateIndex
CREATE INDEX "treinamento_pdi_sessoes_codemp_codfor_fim_idx" ON "treinamento_pdi_sessoes"("codemp", "codfor", "fim");

-- CreateIndex
CREATE INDEX "treinamento_pdi_sessoes_acao_id_idx" ON "treinamento_pdi_sessoes"("acao_id");

-- AddForeignKey
ALTER TABLE "seniorx_pdi_acoes" ADD CONSTRAINT "seniorx_pdi_acoes_objetivo_id_fkey" FOREIGN KEY ("objetivo_id") REFERENCES "seniorx_pdi_objetivos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treinamento_pdi_sessoes" ADD CONSTRAINT "treinamento_pdi_sessoes_acao_id_fkey" FOREIGN KEY ("acao_id") REFERENCES "seniorx_pdi_acoes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Uma sessão de PDI aberta por usuário (a exclusão é lógica: sessão excluída não conta).
CREATE UNIQUE INDEX "treinamento_pdi_sessoes_uma_aberta" ON "treinamento_pdi_sessoes" ("usuario_id") WHERE "fim" IS NULL AND "excluida_em" IS NULL;
