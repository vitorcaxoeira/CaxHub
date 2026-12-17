-- Quando o histórico do chamado foi lido pela última vez. Chamado migrado do sistema anterior devolve histórico vazio: sem esta marca ele
-- pareceria "ainda não lido" para sempre (e seria relido todo dia). Só o job kyria-ticket-history-sync escreve aqui.
ALTER TABLE "kyria_tickets" ADD COLUMN "historico_lido_em" TIMESTAMPTZ(6);

-- Quem já tem histórico guardado foi lido.
UPDATE "kyria_tickets" t SET "historico_lido_em" = h.lido
  FROM (SELECT ticket_id, max(sincronizado_em) AS lido FROM "kyria_ticket_history" GROUP BY ticket_id) h
 WHERE h.ticket_id = t.id;
