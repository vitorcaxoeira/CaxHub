-- Plano de Evolução: parâmetros do ciclo alinhados ao regulamento v3.1 (ajustes do gestor, 07/12/2026).
--  1. item 3: não existe ciclo anterior a 01/01/2027. Remove os ciclos "ensaio" já criados (e o que dependia deles, que eram só rascunhos).
--  2. item 6.4: apontamento online é SÓ Start/Stop ao vivo (a definição "B", com lançamento no Senior no mesmo dia, sai).
--  3. item 9: ciclo não apurado sempre zera a sequência (a opção "não quebra" sai).
--  4. item 6.4: a amostra mínima de horas não existe no regulamento: passa a opcional, desligada (0) por padrão.

DELETE FROM "plano_apuracoes" WHERE "cicloId" IN (SELECT "id" FROM "plano_ciclos" WHERE "fim" < DATE '2027-01-01');
DELETE FROM "plano_ciclo_resultado_global" WHERE "cicloId" IN (SELECT "id" FROM "plano_ciclos" WHERE "fim" < DATE '2027-01-01');
DELETE FROM "plano_ciclos" WHERE "fim" < DATE '2027-01-01'; -- os indicadores saem em cascata

ALTER TABLE "plano_ciclos" DROP COLUMN "definicaoOnline";
ALTER TABLE "plano_ciclos" DROP COLUMN "naoApuradoQuebraSequencia";
ALTER TABLE "plano_apuracoes" DROP COLUMN "ensaio";

ALTER TABLE "plano_ciclos" ALTER COLUMN "amostraMinimaHoras" SET DEFAULT 0;
-- Só os rascunhos (ciclo publicado é travado: o regulamento proíbe mudar parâmetro com o ciclo em andamento).
UPDATE "plano_ciclos" SET "amostraMinimaHoras" = 0 WHERE "status" = 'rascunho' AND "amostraMinimaHoras" = 10;
