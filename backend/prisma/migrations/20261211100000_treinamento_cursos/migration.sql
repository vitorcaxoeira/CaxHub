-- CreateTable
CREATE TABLE "treinamento_cursos" (
    "id" SERIAL NOT NULL,
    "nome" VARCHAR(255) NOT NULL,
    "modalidade" VARCHAR(12) NOT NULL,
    "ano" INTEGER NOT NULL,
    "inicio" DATE,
    "fim" DATE,
    "carga_horaria" DECIMAL(7,2),
    "valor_inscricao" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "valor_viagem" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "nota_fiscal" VARCHAR(60),
    "observacao" VARCHAR(1000),
    "origem" VARCHAR(20) NOT NULL DEFAULT 'manual',
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "criado_por" INTEGER,
    "atualizado_em" TIMESTAMP(3) NOT NULL,
    "atualizado_por" INTEGER,

    CONSTRAINT "treinamento_cursos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treinamento_participantes" (
    "id" SERIAL NOT NULL,
    "curso_id" INTEGER NOT NULL,
    "numemp" INTEGER NOT NULL,
    "tipcol" INTEGER NOT NULL,
    "numcad" INTEGER NOT NULL,
    "horas" DECIMAL(7,2),
    "valor_hora_sugerido" DECIMAL(12,4),
    "valor_hora_origem" VARCHAR(200),
    "valor_hora_ajustado" DECIMAL(12,4),
    "concluido" BOOLEAN NOT NULL DEFAULT true,
    "observacao" VARCHAR(500),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "treinamento_participantes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "treinamento_cursos_ano_idx" ON "treinamento_cursos"("ano");

-- CreateIndex
CREATE INDEX "treinamento_cursos_inicio_idx" ON "treinamento_cursos"("inicio");

-- CreateIndex
CREATE INDEX "treinamento_participantes_numemp_tipcol_numcad_idx" ON "treinamento_participantes"("numemp", "tipcol", "numcad");

-- CreateIndex
CREATE UNIQUE INDEX "treinamento_participantes_curso_id_numemp_tipcol_numcad_key" ON "treinamento_participantes"("curso_id", "numemp", "tipcol", "numcad");

-- AddForeignKey
ALTER TABLE "treinamento_participantes" ADD CONSTRAINT "treinamento_participantes_curso_id_fkey" FOREIGN KEY ("curso_id") REFERENCES "treinamento_cursos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

