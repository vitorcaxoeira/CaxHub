-- Duas chaves por consultor, ligadas só pelo admin na Meta diária (/eficiencia/meta-diaria).
--
--   permiteEditarProprios      o consultor mantém a própria sessão PENDENTE em Meus Apontamentos
--                              (data, horário, descrição, dividir na meia-noite).
--   permiteExecucaoSimultanea  mais de uma atividade em execução ao mesmo tempo e apontamento no
--                              mesmo horário em propostas diferentes.
--
-- DEFAULT false: quem não tem linha na tabela também recebe false (domain/configuracaoApontamento.ts),
-- então a migration não semeia nada e nenhum consultor muda de comportamento ao subir.
ALTER TABLE "configuracao_apontamento_consultor"
    ADD COLUMN "permiteEditarProprios" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "permiteExecucaoSimultanea" BOOLEAN NOT NULL DEFAULT false;
