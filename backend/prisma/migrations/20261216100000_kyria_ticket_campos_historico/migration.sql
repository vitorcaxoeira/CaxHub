-- Análises Kyria › Indicadores de Chamados (16/12/2026): catálogo dos campos do chamado, valores por chamado e histórico de status.
CREATE TABLE "kyria_ticket_fields" (
    "id" VARCHAR(64) NOT NULL,
    "team_id" VARCHAR(64),
    "key" VARCHAR(64) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "field_type" VARCHAR(16) NOT NULL,
    "options_json" TEXT,
    "status" "KyriaStatus" NOT NULL,
    "sort_order" INTEGER,
    "sincronizado_em" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "kyria_ticket_fields_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "kyria_ticket_field_values" (
    "ticket_id" VARCHAR(64) NOT NULL,
    "field_id" VARCHAR(64) NOT NULL,
    "field_key" VARCHAR(64) NOT NULL,
    "field_type" VARCHAR(16) NOT NULL,
    "value_text" TEXT,
    "value_number" DECIMAL(18,4),
    "value_boolean" BOOLEAN,
    "updated_at" TIMESTAMPTZ(3),
    "sincronizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kyria_ticket_field_values_pkey" PRIMARY KEY ("ticket_id","field_id")
);

CREATE TABLE "kyria_ticket_history" (
    "id" VARCHAR(64) NOT NULL,
    "ticket_id" VARCHAR(64) NOT NULL,
    "event_type" VARCHAR(48) NOT NULL,
    "field_name" VARCHAR(64),
    "old_value" TEXT,
    "new_value" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "sincronizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kyria_ticket_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "kyria_ticket_field_values_field_key_idx" ON "kyria_ticket_field_values"("field_key");
CREATE INDEX "kyria_ticket_history_ticket_id_created_at_idx" ON "kyria_ticket_history"("ticket_id", "created_at");

ALTER TABLE "kyria_ticket_field_values" ADD CONSTRAINT "kyria_ticket_field_values_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "kyria_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "kyria_ticket_history" ADD CONSTRAINT "kyria_ticket_history_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "kyria_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
