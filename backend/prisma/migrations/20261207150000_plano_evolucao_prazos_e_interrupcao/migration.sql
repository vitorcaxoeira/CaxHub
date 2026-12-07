-- Plano de Evolução: prazos da contestação (regulamento 11.3) e interrupção formal com datas (3.3).
-- Só colunas novas e anuláveis. `interrupcaoDias` continua existindo: passa a ser DERIVADA de interrupcaoInicio/interrupcaoFim.
ALTER TABLE "plano_apuracoes" ADD COLUMN "interrupcaoInicio" DATE;
ALTER TABLE "plano_apuracoes" ADD COLUMN "interrupcaoFim" DATE;
ALTER TABLE "plano_apuracoes" ADD COLUMN "avisoPrazoEm" TIMESTAMP(3);
ALTER TABLE "plano_apuracoes" ADD COLUMN "avisoVencidoEm" TIMESTAMP(3);
