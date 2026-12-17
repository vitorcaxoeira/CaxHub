-- Mapeamento de campos (Administração > Integração Kyria > Mapeamento) dos recursos /ticket-fields, /tickets/{ticketId}/field-values e
-- /tickets/{ticketId}/history. Levado pra produção por migration porque o deploy não roda seed. Idempotente e não destrutivo: o recurso é
-- chaveado por resource_path e os campos só entram se o recurso ainda não tiver nenhum. ticket_id é o chamado consultado (campo interno).
-- manter = false nos campos que a API manda e o CaxHub não grava.

INSERT INTO "kyria_resource_mappings" ("resource_path", "display_name", "amostra_bruta", "criado_em", "atualizado_em") VALUES
($q$/ticket-fields$q$, $q$List ticket fields$q$, $q${"id":"mh79nfayqmndhevftmgyc1v8d98brmfb","teamId":null,"key":"natureza","name":"Natureza","description":null,"fieldType":"select","appearance":{"iconKey":"seedling","colorKey":"cyan"},"optionsJson":"[{\"value\":\"duvida\",\"label\":\"Dúvida\",\"status\":\"active\"}]","requiredForCreation":true,"requiredForTriageExit":false,"visibleInList":false,"status":"active","sortOrder":4}$q$::jsonb, '2026-12-16T10:00:00.000'::timestamp, '2026-12-16T10:00:00.000'::timestamp),
($q$/tickets/{ticketId}/field-values$q$, $q$List ticket field values$q$, $q${"fieldId":"mh79nfayqmndhevftmgyc1v8d98brmfb","fieldKey":"natureza","fieldType":"select","valueText":"erro","valueNumber":null,"valueBoolean":null,"updatedAt":1797368848824}$q$::jsonb, '2026-12-16T10:00:00.000'::timestamp, '2026-12-16T10:00:00.000'::timestamp),
($q$/tickets/{ticketId}/history$q$, $q$List ticket history$q$, $q${"id":"k17d4qgb2e0wtk873kf1vpnskx8hh24a","eventType":"status_changed","actorName":"Nome","visibility":"public","fieldName":"status","oldValue":"Novo","newValue":"Em atendimento","createdAt":1793704809765}$q$::jsonb, '2026-12-16T10:00:00.000'::timestamp, '2026-12-16T10:00:00.000'::timestamp)
ON CONFLICT ("resource_path") DO NOTHING;

INSERT INTO "kyria_field_mappings" ("resource_id", "nome_origem", "ordem", "manter", "tipo_escolhido", "nome_interno", "nullable", "tamanho", "criado_em", "atualizado_em")
SELECT r."id", v."nome_origem", v."ordem", v."manter", v."tipo"::"KyriaTipoCampo", v."nome_interno", v."nullable", v."tamanho", '2026-12-16T10:00:00.000'::timestamp, '2026-12-16T10:00:00.000'::timestamp
FROM "kyria_resource_mappings" r,
(VALUES
  ('id'::text, 1, true, 'String', 'id', false, 64),
  ('teamId', 2, true, 'String', 'team_id', true, 64),
  ('key', 3, true, 'String', 'key', false, 64),
  ('name', 4, true, 'String', 'name', false, 255),
  ('fieldType', 5, true, 'String', 'field_type', false, 16),
  ('optionsJson', 6, true, 'String', 'options_json', true, NULL::int),
  ('status', 7, true, 'String', 'status', false, 16),
  ('sortOrder', 8, true, 'Int', 'sort_order', true, NULL::int),
  ('description', 9, false, 'String', 'description', true, NULL::int),
  ('requiredForCreation', 10, false, 'Boolean', 'required_for_creation', false, NULL::int)
) AS v("nome_origem", "ordem", "manter", "tipo", "nome_interno", "nullable", "tamanho")
WHERE r."resource_path" = $q$/ticket-fields$q$
  AND NOT EXISTS (SELECT 1 FROM "kyria_field_mappings" f WHERE f."resource_id" = r."id");

INSERT INTO "kyria_field_mappings" ("resource_id", "nome_origem", "ordem", "manter", "tipo_escolhido", "nome_interno", "nullable", "tamanho", "criado_em", "atualizado_em")
SELECT r."id", v."nome_origem", v."ordem", v."manter", v."tipo"::"KyriaTipoCampo", v."nome_interno", v."nullable", v."tamanho", '2026-12-16T10:00:00.000'::timestamp, '2026-12-16T10:00:00.000'::timestamp
FROM "kyria_resource_mappings" r,
(VALUES
  (NULL::text, 0, true, 'String', 'ticket_id', false, 64),
  ('fieldId', 1, true, 'String', 'field_id', false, 64),
  ('fieldKey', 2, true, 'String', 'field_key', false, 64),
  ('fieldType', 3, true, 'String', 'field_type', false, 16),
  ('valueText', 4, true, 'String', 'value_text', true, NULL::int),
  ('valueNumber', 5, true, 'Decimal', 'value_number', true, NULL::int),
  ('valueBoolean', 6, true, 'Boolean', 'value_boolean', true, NULL::int),
  ('updatedAt', 7, true, 'DateTime', 'updated_at', true, NULL::int)
) AS v("nome_origem", "ordem", "manter", "tipo", "nome_interno", "nullable", "tamanho")
WHERE r."resource_path" = $q$/tickets/{ticketId}/field-values$q$
  AND NOT EXISTS (SELECT 1 FROM "kyria_field_mappings" f WHERE f."resource_id" = r."id");

INSERT INTO "kyria_field_mappings" ("resource_id", "nome_origem", "ordem", "manter", "tipo_escolhido", "nome_interno", "nullable", "tamanho", "criado_em", "atualizado_em")
SELECT r."id", v."nome_origem", v."ordem", v."manter", v."tipo"::"KyriaTipoCampo", v."nome_interno", v."nullable", v."tamanho", '2026-12-16T10:00:00.000'::timestamp, '2026-12-16T10:00:00.000'::timestamp
FROM "kyria_resource_mappings" r,
(VALUES
  (NULL::text, 0, true, 'String', 'ticket_id', false, 64),
  ('id', 1, true, 'String', 'id', false, 64),
  ('eventType', 2, true, 'String', 'event_type', false, 48),
  ('fieldName', 3, true, 'String', 'field_name', true, 64),
  ('oldValue', 4, true, 'String', 'old_value', true, NULL::int),
  ('newValue', 5, true, 'String', 'new_value', true, NULL::int),
  ('createdAt', 6, true, 'DateTime', 'created_at', false, NULL::int),
  ('actorName', 7, false, 'String', 'actor_name', true, 255),
  ('visibility', 8, false, 'String', 'visibility', true, 16)
) AS v("nome_origem", "ordem", "manter", "tipo", "nome_interno", "nullable", "tamanho")
WHERE r."resource_path" = $q$/tickets/{ticketId}/history$q$
  AND NOT EXISTS (SELECT 1 FROM "kyria_field_mappings" f WHERE f."resource_id" = r."id");
