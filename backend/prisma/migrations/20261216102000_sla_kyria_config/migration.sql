-- Configuração do SLA dos chamados do Kyria (16/12/2026), por vigência. A semente leva o termo de suporte atual (prazos, expediente, naturezas
-- e status que pausam, conforme o levantamento do Suporte ERP) porque o deploy não roda seed; só entra se não houver regra cadastrada.
CREATE TABLE "sla_kyria_regras" (
    "id" SERIAL NOT NULL,
    "vigencia_inicio" DATE NOT NULL,
    "vigencia_fim" DATE,
    "expediente" JSONB NOT NULL,
    "percentual_risco" INTEGER NOT NULL DEFAULT 80,
    "observacao" VARCHAR(500),
    "criado_em" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sla_kyria_regras_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sla_kyria_prazos" (
    "regra_id" INTEGER NOT NULL,
    "prioridade" "KyriaTicketPrioridade" NOT NULL,
    "solucao_horas" DECIMAL(6,2) NOT NULL,
    "inicio_horas" DECIMAL(6,2) NOT NULL,

    CONSTRAINT "sla_kyria_prazos_pkey" PRIMARY KEY ("regra_id","prioridade")
);

CREATE TABLE "sla_kyria_naturezas" (
    "regra_id" INTEGER NOT NULL,
    "natureza" VARCHAR(64) NOT NULL,
    "mede" VARCHAR(8) NOT NULL,

    CONSTRAINT "sla_kyria_naturezas_pkey" PRIMARY KEY ("regra_id","natureza")
);

CREATE TABLE "sla_kyria_status_pausa" (
    "regra_id" INTEGER NOT NULL,
    "status_key" VARCHAR(64) NOT NULL,

    CONSTRAINT "sla_kyria_status_pausa_pkey" PRIMARY KEY ("regra_id","status_key")
);

CREATE TABLE "sla_kyria_feriados" (
    "data" DATE NOT NULL,
    "descricao" VARCHAR(120) NOT NULL,

    CONSTRAINT "sla_kyria_feriados_pkey" PRIMARY KEY ("data")
);

ALTER TABLE "sla_kyria_prazos" ADD CONSTRAINT "sla_kyria_prazos_regra_id_fkey" FOREIGN KEY ("regra_id") REFERENCES "sla_kyria_regras"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sla_kyria_naturezas" ADD CONSTRAINT "sla_kyria_naturezas_regra_id_fkey" FOREIGN KEY ("regra_id") REFERENCES "sla_kyria_regras"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sla_kyria_status_pausa" ADD CONSTRAINT "sla_kyria_status_pausa_regra_id_fkey" FOREIGN KEY ("regra_id") REFERENCES "sla_kyria_regras"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE r_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "sla_kyria_regras") THEN
    INSERT INTO "sla_kyria_regras" ("vigencia_inicio", "expediente", "percentual_risco", "observacao", "atualizado_em")
    VALUES ('2026-07-01', '[{"de":"08:00","ate":"12:00"},{"de":"13:30","ate":"18:00"}]'::jsonb, 80, 'Termo de suporte (carga inicial).', CURRENT_TIMESTAMP)
    RETURNING "id" INTO r_id;

    INSERT INTO "sla_kyria_prazos" ("regra_id", "prioridade", "solucao_horas", "inicio_horas") VALUES
      (r_id, 'urgent', 14, 8), (r_id, 'high', 16, 16), (r_id, 'medium', 24, 24), (r_id, 'low', 32, 32);
    INSERT INTO "sla_kyria_naturezas" ("regra_id", "natureza", "mede") VALUES
      (r_id, 'requisicao', 'inicio'), (r_id, 'erro', 'solucao'), (r_id, 'duvida', 'solucao'), (r_id, 'documentacao', 'solucao');
    INSERT INTO "sla_kyria_status_pausa" ("regra_id", "status_key") VALUES
      (r_id, 'aguardando-validacao'), (r_id, 'aguardando-retorno'), (r_id, 'aprovacao-da-proposta-de-servico');
  END IF;
END $$;
