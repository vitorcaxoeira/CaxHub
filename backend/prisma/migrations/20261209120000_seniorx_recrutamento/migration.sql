-- CreateTable
CREATE TABLE "seniorx_vagas" (
    "id" TEXT NOT NULL,
    "codigo" INTEGER NOT NULL,
    "titulo" TEXT NOT NULL,
    "local" TEXT,
    "situacao" TEXT NOT NULL,
    "motivo" TEXT,
    "justificativa" TEXT,
    "solicitante" TEXT,
    "solicitante_matricula" INTEGER,
    "recrutador_nome" TEXT,
    "cargo_id" TEXT,
    "cargo" TEXT,
    "grupo_posto_codigo" TEXT,
    "grupo_posto" TEXT,
    "empresa_codigo" INTEGER,
    "empresa" TEXT,
    "filial_codigo" INTEGER,
    "filial" TEXT,
    "departamento_codigo" TEXT,
    "departamento" TEXT,
    "substituido_matricula" INTEGER,
    "substituido_nome" TEXT,
    "requisicao_id" TEXT,
    "vagas" INTEGER NOT NULL DEFAULT 0,
    "preenchidas" INTEGER NOT NULL DEFAULT 0,
    "inscritos" INTEGER NOT NULL DEFAULT 0,
    "triados" INTEGER NOT NULL DEFAULT 0,
    "sla" TEXT,
    "nao_lidas" INTEGER NOT NULL DEFAULT 0,
    "dias_suspensa" INTEGER,
    "pcd" BOOLEAN NOT NULL DEFAULT false,
    "banco_talentos" BOOLEAN NOT NULL DEFAULT false,
    "vinda_do_recrutamento" BOOLEAN NOT NULL DEFAULT false,
    "aberta_em" TIMESTAMPTZ(3),
    "admissao_prevista" TIMESTAMPTZ(3),
    "concluida_em" TIMESTAMPTZ(3),
    "modelo_etapas_id" TEXT,
    "etapas" JSONB,
    "sem_detalhe" BOOLEAN NOT NULL DEFAULT false,
    "visto_em_sync" TIMESTAMPTZ(3),
    "removida_em_senior" TIMESTAMPTZ(3),
    "sincronizado_em" TIMESTAMP(3) NOT NULL,

CONSTRAINT "seniorx_vagas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seniorx_vagas_interrupcoes" (
    "id" TEXT NOT NULL,
    "vaga_id" TEXT NOT NULL,
    "quando" TIMESTAMPTZ(3),
    "suspensa" BOOLEAN NOT NULL DEFAULT false,
    "tipo" TEXT,
    "comentario" TEXT,

CONSTRAINT "seniorx_vagas_interrupcoes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seniorx_requisicoes" (
    "id" TEXT NOT NULL,
    "solicitante" TEXT,
    "cargo_id" TEXT,
    "cargo" TEXT,
    "cargo_codigo" TEXT,
    "motivo" TEXT,
    "status" TEXT,
    "sequencia_vaga" INTEGER,
    "criada_pela_gestao_vagas" BOOLEAN NOT NULL DEFAULT false,
    "criada_em" TIMESTAMPTZ(3),
    "visto_em_sync" TIMESTAMPTZ(3),
    "sincronizado_em" TIMESTAMP(3) NOT NULL,

CONSTRAINT "seniorx_requisicoes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seniorx_indicadores_mes" (
    "ano" INTEGER NOT NULL,
    "mes" INTEGER NOT NULL,
    "abertas" INTEGER NOT NULL DEFAULT 0,
    "fechadas" INTEGER NOT NULL DEFAULT 0,
    "canceladas" INTEGER NOT NULL DEFAULT 0,
    "saldo" INTEGER NOT NULL DEFAULT 0,
    "sincronizado_em" TIMESTAMP(3) NOT NULL,

CONSTRAINT "seniorx_indicadores_mes_pkey" PRIMARY KEY ("ano","mes")
);

-- CreateTable
CREATE TABLE "seniorx_tempo_contratacao" (
    "inicio" DATE NOT NULL,
    "fim" DATE NOT NULL,
    "rotulo" TEXT NOT NULL,
    "dias" DECIMAL(10,2) NOT NULL,
    "sincronizado_em" TIMESTAMP(3) NOT NULL,

CONSTRAINT "seniorx_tempo_contratacao_pkey" PRIMARY KEY ("inicio")
);

-- CreateTable
CREATE TABLE "seniorx_foto_diaria" (
    "data" DATE NOT NULL,
    "vagas_abertas" INTEGER NOT NULL DEFAULT 0,
    "aumento_quadro" INTEGER NOT NULL DEFAULT 0,
    "substituicao" INTEGER NOT NULL DEFAULT 0,
    "curriculos" INTEGER NOT NULL DEFAULT 0,
    "curriculos_incompletos" INTEGER NOT NULL DEFAULT 0,
    "total_vagas" INTEGER NOT NULL DEFAULT 0,
    "em_andamento" INTEGER NOT NULL DEFAULT 0,
    "suspensas" INTEGER NOT NULL DEFAULT 0,
    "canceladas" INTEGER NOT NULL DEFAULT 0,
    "finalizadas" INTEGER NOT NULL DEFAULT 0,
    "sincronizado_em" TIMESTAMP(3) NOT NULL,

CONSTRAINT "seniorx_foto_diaria_pkey" PRIMARY KEY ("data")
);

-- CreateTable
CREATE TABLE "seniorx_sync_config" (
    "job_name" VARCHAR(64) NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "atualizado_em" TIMESTAMP(3) NOT NULL,

CONSTRAINT "seniorx_sync_config_pkey" PRIMARY KEY ("job_name")
);

-- CreateIndex
CREATE INDEX "seniorx_vagas_situacao_idx" ON "seniorx_vagas"("situacao");

-- CreateIndex
CREATE INDEX "seniorx_vagas_empresa_codigo_filial_codigo_idx" ON "seniorx_vagas"("empresa_codigo", "filial_codigo");

-- CreateIndex
CREATE INDEX "seniorx_vagas_interrupcoes_vaga_id_idx" ON "seniorx_vagas_interrupcoes"("vaga_id");

-- CreateIndex
CREATE INDEX "seniorx_requisicoes_status_idx" ON "seniorx_requisicoes"("status");

-- AddForeignKey
ALTER TABLE "seniorx_vagas_interrupcoes" ADD CONSTRAINT "seniorx_vagas_interrupcoes_vaga_id_fkey" FOREIGN KEY ("vaga_id") REFERENCES "seniorx_vagas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
