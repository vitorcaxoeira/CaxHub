-- Treinamento (fase 4, decisão do Vitor em 11/12/2026): o PDI da Bonificação passa a vir das horas de estudo do Start/Stop do Meu PDI
-- a partir de 01/2027, em um indicador NOVO; o indicador manual atual ("pdi") vale até 12/2026 e fica como histórico.
-- Para cada processo com o indicador "pdi": encerra as regras abertas dele em 31/12/2026 e cria "pdi_horas_estudo" (fonte
-- treinamento_pdi_horas) na mesma posição, com regra a partir de 01/01/2027 copiando o valor base e as faixas da última regra (>= 8 h = 1).
-- Idempotente: processo que já tem "pdi_horas_estudo" fica como está. Só dados (sem mudança de estrutura).
DO $pdi$
DECLARE
  ind RECORD;
  ult RECORD;
  iid INTEGER;
  rid INTEGER;
BEGIN
  FOR ind IN
    SELECT i.* FROM bonificacao_indicadores i
    WHERE i.chave = 'pdi'
      AND NOT EXISTS (SELECT 1 FROM bonificacao_indicadores n WHERE n.processo_id = i.processo_id AND n.chave = 'pdi_horas_estudo')
  LOOP
    SELECT r.* INTO ult FROM bonificacao_regras r WHERE r.indicador_id = ind.id ORDER BY r.vigencia_inicio DESC, r.id DESC LIMIT 1;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    UPDATE bonificacao_regras SET vigencia_fim = DATE '2026-12-31'
    WHERE indicador_id = ind.id AND vigencia_inicio <= DATE '2026-12-01' AND (vigencia_fim IS NULL OR vigencia_fim > DATE '2026-12-31');

    INSERT INTO bonificacao_indicadores (processo_id, chave, nome, descricao, fonte, unidade, sentido, ordem, ativo)
    VALUES (ind.processo_id, 'pdi_horas_estudo', left(ind.nome || ' (Meu PDI)', 120),
            'Horas de estudo do PDI no mês, registradas no Start/Stop de Treinamento › Meu PDI (sessões encerradas; dia de Brasília do início).',
            'treinamento_pdi_horas', 'horas', ind.sentido, ind.ordem, ind.ativo)
    RETURNING id INTO iid;

    INSERT INTO bonificacao_regras (indicador_id, vigencia_inicio, valor_base, observacao)
    VALUES (iid, DATE '2027-01-01', ult.valor_base, 'Mesmas faixas do PDI manual, agora com as horas do Meu PDI.')
    RETURNING id INTO rid;

    INSERT INTO bonificacao_faixas (regra_id, ordem, limite, pontos)
    SELECT rid, f.ordem, f.limite, f.pontos FROM bonificacao_faixas f WHERE f.regra_id = ult.id;
  END LOOP;
END
$pdi$;
