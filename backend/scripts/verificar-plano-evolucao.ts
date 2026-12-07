// Verificação do motor do Plano de Evolução Profissional e Eficiência (domain/planoEvolucao/*), sem banco.
// Rodar: node_modules/.bin/ts-node --transpile-only scripts/verificar-plano-evolucao.ts   (nunca npx — trava no Windows)
// Os casos vêm do regulamento v3.1: matriz do item 7.3 e cenários A, B, C e D do item 8, todos com Valor Hora Base de R$ 100,00.
import {
  calendarioDoCiclo,
  dataIsoValida,
  diasEntre,
  fimProrrogado,
  inicioDoPrimeiroCiclo,
  periodoDoSemestre,
  semestreDaData,
  sequenciaDeSemestres,
  somarDias,
} from "../src/domain/planoEvolucao/calendario";
import {
  EntradaApuracao,
  EstadoParticipante,
  aplicarPercentual,
  apurarCiclo,
  apurarSequencia,
  avaliacaoClientesCumprida,
  centavos,
  projetarCiclo,
} from "../src/domain/planoEvolucao/regras";
import { ItemNoCiclo, avaliarMeta, indiceDe, indicesDoCiclo } from "../src/domain/planoEvolucao/eficienciaItens";
import { apontamentoOnline, avaliarOnline, cumpreEficienciaIndividual, ehOnline } from "../src/domain/planoEvolucao/eficienciaIndividual";
import { PERGUNTAS_AVALIACAO, calcularMediaClientes, estadoDoLink, expiraEmDe, gerarToken, hashDoToken, tokenComFormatoValido, validarResposta } from "../src/domain/planoEvolucao/avaliacaoCliente";
import { validarLancamentos } from "../src/domain/planoEvolucao/validacao";
import { PRAZO_CONTESTAR_DIAS, PRAZO_RESPONDER_DIAS, calendarioDoParticipante, diasDeInterrupcao, prazoParaContestar, prazoParaResponder, prorrogacaoDias, situacaoDoPrazo } from "../src/domain/planoEvolucao/calendario";
import { MAX_ANEXOS_POR_CATEGORIA, contagemVazia, contarPorCategoria, evidenciasFaltantes, recusaDeAnexo } from "../src/domain/planoEvolucao/evidencias";
import { ItemEncerrado, avaliarCronograma, avaliarGlobal, calcularIndiceGlobal, cronogramaDoConsultor } from "../src/domain/planoEvolucao/eficienciaGlobal";
import { INDICADORES_PADRAO, ParametrosDaPrevia, montarPrevia } from "../src/domain/planoEvolucao/previa";
import {
  CicloAnterior,
  Lancamentos,
  SnapshotApuracao,
  consecutivosAntesDoCiclo,
  eficienciaIndividualDaApuracao,
  lacunasAnteriores,
  lancamentosVazios,
  montarEntrada,
  montarMemoriaDeCalculo,
  pendenciasDeLancamento,
  resultadosDosIndicadores,
  rotuloPendencia,
} from "../src/domain/planoEvolucao/apuracao";
import {
  pendenciasDePublicacao,
  validarCalendario,
  validarEdicaoCiclo,
  validarEncerramento,
  validarNovoCiclo,
  validarNovoParticipante,
  validarValorBase,
} from "../src/domain/planoEvolucao/validacao";

let falhas = 0;
let total = 0;
function confere(nome: string, obtido: unknown, esperado: unknown) {
  total++;
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.error(`FALHOU: ${nome}\n   obtido:   ${JSON.stringify(obtido)}\n   esperado: ${JSON.stringify(esperado)}`);
  }
}
const h = (n: number) => n * 60;

const tudo = (global: boolean): EntradaApuracao => ({
  contratoAtivoNoCiclo: true,
  cicloCompleto: true,
  competenciasPct: 90,
  certificacoes: true,
  avaliacaoClientes: true,
  caseTecnico: true,
  eficienciaIndividual: true,
  global,
});
const inicial = (base = 100): EstadoParticipante => ({ baseCentavos: centavos(base), consecutivos: 0 });
const valores = (r: { valorHoraCentavos: number }[]) => r.map((x) => x.valorHoraCentavos / 100);

// 1. Matriz completa do item 7.3 (base R$ 100,00): com e sem o requisito global, nos 10 ciclos.
{
  const comGlobal = apurarSequencia(inicial(), Array.from({ length: 10 }, () => tudo(true)));
  confere("matriz 7.3 com global (1º ao 10º)", valores(comGlobal.resultados), [105, 105.5, 106, 106.5, 107, 107.5, 108, 108.5, 109, 109.5]);
  confere("matriz 7.3 percentuais com global", comGlobal.resultados.map((r) => r.percentualBp / 100), [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5]);
  const semGlobal = apurarSequencia(inicial(), Array.from({ length: 10 }, () => tudo(false)));
  confere("matriz 7.3 sem global (1º ao 10º)", valores(semGlobal.resultados), [104, 104.5, 105, 105.5, 106, 106.5, 107, 107.5, 108, 108.5]);
  confere("reforçador cresce 0,5 p.p. por ciclo", comGlobal.resultados.map((r) => r.reforcadorBp / 100), [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5]);
  confere("só o 10º efetiva", comGlobal.resultados.map((r) => r.efetivou), [false, false, false, false, false, false, false, false, false, true]);
  confere("efetivação: nova base = valor do 10º ciclo e sequência recomeça", comGlobal.estadoFinal, { baseCentavos: 10950, consecutivos: 0 });
  confere("efetivação sem global: 8,5%", semGlobal.estadoFinal, { baseCentavos: 10850, consecutivos: 0 });
}

// 2. Cenário A — tudo em todos os ciclos.
{
  const r = apurarSequencia(inicial(), Array.from({ length: 5 }, () => tudo(true)));
  confere("cenário A", valores(r.resultados), [105, 105.5, 106, 106.5, 107]);
  confere("cenário A: pontuação é sempre 5%", r.resultados.map((x) => x.pontuacaoBp / 100), [5, 5, 5, 5, 5]);
}

// 3. Cenário B — a área oscila na meta global (atinge nos ciclos 1, 3 e 4; não atinge nos 2 e 5).
{
  const r = apurarSequencia(inicial(), [tudo(true), tudo(false), tudo(true), tudo(true), tudo(false)]);
  confere("cenário B", valores(r.resultados), [105, 104.5, 106, 106.5, 106]);
  confere("cenário B: o valor hora CAI no 2º ciclo (105,00 → 104,50) e isso é o funcionamento normal", valores(r.resultados)[1] < valores(r.resultados)[0], true);
  confere("cenário B: o global não atingido NÃO quebra a sequência", r.estadoFinal.consecutivos, 5);
  confere("cenário B: o 5º ciclo já supera o 1º mesmo sem o global", valores(r.resultados)[4] > valores(r.resultados)[0], true);
}

// 4. Cenário C — falha o Case Técnico no 6º ciclo: volta à base e o plano recomeça.
{
  const falhou: EntradaApuracao = { ...tudo(true), caseTecnico: false };
  const r = apurarSequencia(inicial(), [...Array.from({ length: 5 }, () => tudo(true)), falhou, tudo(true), tudo(true)]);
  confere("cenário C", valores(r.resultados), [105, 105.5, 106, 106.5, 107, 100, 105, 105.5]);
  confere("cenário C: descumprido zera pontuação e reforçador", [r.resultados[5].status, r.resultados[5].pontuacaoBp, r.resultados[5].reforcadorBp], ["descumprido", 0, 0]);
  confere("cenário C: motivo do descumprimento", r.resultados[5].motivos, ["caseTecnico"]);
  confere("cenário C: o ciclo seguinte é um novo 1º ciclo (reforçador 0)", r.resultados[6].reforcadorBp, 0);
}

// 5. Cenário D — 10 ciclos: efetivação e recomeço sobre a nova base.
{
  const r = apurarSequencia(inicial(), Array.from({ length: 20 }, () => tudo(true)));
  confere("cenário D: 10º ciclo efetiva R$ 109,50", valores(r.resultados)[9], 109.5);
  confere("cenário D: 11º ciclo (novo 1º) fatura R$ 114,98 sobre a base de R$ 109,50", valores(r.resultados)[10], 114.98);
  confere("cenário D: 12º ciclo (novo 2º) fatura R$ 115,52", valores(r.resultados)[11], 115.52);
  confere("cenário D: 20º ciclo (novo 10º) efetiva R$ 119,90", valores(r.resultados)[19], 119.9);
  confere("cenário D: nova efetivação sobre R$ 109,50", r.estadoFinal, { baseCentavos: 11990, consecutivos: 0 });
  // Efetivado é irreversível: perder um ciclo depois volta para a base EFETIVADA, não para a original.
  const depois = apurarSequencia(inicial(), [...Array.from({ length: 10 }, () => tudo(true)), { ...tudo(true), eficienciaIndividual: false }]);
  confere("descumprir depois de efetivar volta à base efetivada (R$ 109,50), nunca a R$ 100,00", valores(depois.resultados)[10], 109.5);
}

// 6. Aritmética de dinheiro em centavos exatos (sem ponto flutuante).
{
  confere("114,975 arredonda para 114,98", aplicarPercentual(10950, 500), 11498);
  confere("115,5225 arredonda para 115,52", aplicarPercentual(10950, 550), 11552);
  confere("119,9025 arredonda para 119,90", aplicarPercentual(10950, 950), 11990);
  confere("percentual zero devolve a base", aplicarPercentual(12345, 0), 12345);
}

// 7. Portões e requisitos (itens 4 e 5).
{
  confere("competências 79% descumpre", apurarCiclo(inicial(), { ...tudo(true), competenciasPct: 79 }).resultado.motivos, ["competencias"]);
  confere("competências 80% passa", apurarCiclo(inicial(), { ...tudo(true), competenciasPct: 80 }).resultado.status, "cumprido");
  const tres: EntradaApuracao = { ...tudo(true), avaliacaoClientes: false };
  const r3 = apurarCiclo({ baseCentavos: 10000, consecutivos: 4 }, tres);
  confere("cumprir 3 dos 4 individuais dá 0%, não 3%", [r3.resultado.status, r3.resultado.percentualBp, r3.resultado.valorHoraCentavos], ["descumprido", 0, 10000]);
  confere("descumprir zera a sequência", r3.proximo, { baseCentavos: 10000, consecutivos: 0 });
  confere("vários motivos de uma vez", apurarCiclo(inicial(), { ...tudo(true), certificacoes: false, caseTecnico: false }).resultado.motivos, ["certificacoes", "caseTecnico"]);
  const semGlobal = apurarCiclo({ baseCentavos: 10000, consecutivos: 3 }, tudo(false));
  confere("sem o global: 4% + reforçador, e a sequência segue", [semGlobal.resultado.percentualBp, semGlobal.proximo.consecutivos], [550, 4]);
  // Não apurado
  const inativo = apurarCiclo({ baseCentavos: 10000, consecutivos: 3 }, { ...tudo(true), contratoAtivoNoCiclo: false });
  confere("contrato inativo: não apurado, sem percentual", [inativo.resultado.status, inativo.resultado.percentualBp, inativo.resultado.motivos], ["nao_apurado", 0, ["contrato"]]);
  confere("não apurado ZERA a sequência (item 9, regra fixa)", inativo.proximo.consecutivos, 0);
  confere("ciclo incompleto também zera a sequência", apurarCiclo({ baseCentavos: 10000, consecutivos: 3 }, { ...tudo(true), cicloCompleto: false }).proximo.consecutivos, 0);
  // Projeção com requisitos em aberto
  const parcial: EntradaApuracao = { ...tudo(true), certificacoes: null, competenciasPct: null, global: null };
  const proj = apurarCiclo({ baseCentavos: 10000, consecutivos: 2 }, parcial).resultado;
  confere("com pendentes é projeção (assume cumprido) e lista o que falta", [proj.projetado, proj.pendentes], [true, ["competencias", "certificacoes", "global"]]);
  confere("falha conhecida descumpre mesmo com outros pendentes", apurarCiclo(inicial(), { ...parcial, caseTecnico: false }).resultado.status, "descumprido");
  confere("tudo definido não é projeção", apurarCiclo(inicial(), tudo(true)).resultado.projetado, false);
  const dois = projetarCiclo({ baseCentavos: 10000, consecutivos: 4 }, parcial);
  confere("projeção dos dois desfechos do global (reforçador 2,0)", [dois.comGlobal.valorHoraCentavos, dois.semGlobal.valorHoraCentavos], [10700, 10600]);
}

// 8. Avaliação de Clientes (item 6.2.2).
{
  confere("menos de 3 respostas = cumprido", [avaliacaoClientesCumprida(null, 0), avaliacaoClientesCumprida(5, 2)], [true, true]);
  confere("3 respostas com média 7,9 = não cumprido", avaliacaoClientesCumprida(7.9, 3), false);
  confere("3 respostas com média 8,0 = cumprido", avaliacaoClientesCumprida(8, 3), true);
}

// 9. Calendário (item 3).
{
  confere("semestres", [periodoDoSemestre(2027, 1), periodoDoSemestre(2027, 2)], [
    { inicio: "2027-01-01", fim: "2027-06-30" },
    { inicio: "2027-07-01", fim: "2027-12-31" },
  ]);
  confere("1º ciclo: datas do regulamento (corte 31/05, apuração e devolutiva 20/06, contestação 25/06)", calendarioDoCiclo("2027-01-01", "2027-06-30"), {
    abertura: "2027-01-01",
    corteEvidencias: "2027-05-31",
    apuracaoAte: "2027-06-20",
    devolutivaEm: "2027-06-20",
    contestacaoAte: "2027-06-25",
    encerramento: "2027-06-30",
  });
  const seq = sequenciaDeSemestres(2027, 1, 10);
  confere("o 10º ciclo termina em 31/12/2031", [seq[9].ciclo, seq[9].fim, seq[4].inicio], [10, "2031-12-31", "2029-01-01"]);
  confere("adesão antes da vigência começa em 01/01/2027", inicioDoPrimeiroCiclo("2026-12-15"), "2027-01-01");
  confere("adesão em 01/01/2027 começa nesse dia", inicioDoPrimeiroCiclo("2027-01-01"), "2027-01-01");
  confere("adesão em 10/03/2027 começa em 01/07/2027", inicioDoPrimeiroCiclo("2027-03-10"), "2027-07-01");
  confere("adesão em 01/07/2027 começa nesse dia", inicioDoPrimeiroCiclo("2027-07-01"), "2027-07-01");
  confere("adesão em 31/12/2027 começa em 01/01/2028", inicioDoPrimeiroCiclo("2027-12-31"), "2028-01-01");
  confere("prorrogação: até 30 dias não muda; 45 dias prorroga 45", [fimProrrogado("2027-06-30", 30), fimProrrogado("2027-06-30", 45)], ["2027-06-30", "2027-08-14"]);
  confere("datas ISO", [dataIsoValida("2027-02-29"), dataIsoValida("2028-02-29"), dataIsoValida("27-01-01")], [false, true, false]);
  confere("aritmética de dias", [somarDias("2027-01-01", 180), diasEntre("2027-01-01", "2027-06-30"), semestreDaData("2027-07-01")], ["2027-06-30", 180, { ano: 2027, semestre: 2 }]);
}

// 10. Eficiência pelo ITEM da proposta: cada hora do ciclo é "dentro" ou "acima" do orçado, em ordem, contando o que o item já tinha executado antes.
{
  const item: ItemNoCiclo = {
    codemp: 1, codpro: 100, seqite: 1, vendido: h(100), executadoAntes: h(80),
    horas: [
      { id: 1, codfor: 7, minutos: h(30) }, // 80 → 110: 20 h dentro, 10 h acima
      { id: 2, codfor: 8, minutos: h(30) }, // 110 → 140: tudo acima
    ],
  };
  const r = indicesDoCiclo([item]);
  confere("global do item: 20 h dentro e 40 h acima", [r.global.executado, r.global.dentro, r.global.acima, r.global.itens], [h(60), h(20), h(40), 1]);
  confere("consultor 7 (apontou antes do estouro)", r.porConsultor.get(7), { executado: h(30), dentro: h(20), acima: h(10), itens: 1 });
  confere("consultor 8 (apontou depois de estourar) leva o estouro todo", r.porConsultor.get(8), { executado: h(30), dentro: 0, acima: h(30), itens: 1 });
  confere("índice global 33,3% e individuais", [Math.round(indiceDe(r.global)! * 10) / 10, Math.round(indiceDe(r.porConsultor.get(7)!)! * 10) / 10, indiceDe(r.porConsultor.get(8)!)], [33.3, 66.7, 0]);

  // Dois itens: o saldo de um NÃO compensa o estouro do outro (cada item tem o seu orçado).
  const itemFolgado: ItemNoCiclo = { codemp: 1, codpro: 100, seqite: 2, vendido: h(500), executadoAntes: 0, horas: [{ id: 3, codfor: 7, minutos: h(50) }] };
  const dois = indicesDoCiclo([item, itemFolgado]);
  confere("itens independentes: o folgado entra 100% dentro, o estourado segue estourado", [dois.global.dentro, dois.global.acima, dois.global.itens], [h(70), h(40), 2]);
  confere("consultor 7 nos dois itens soma os dois", dois.porConsultor.get(7), { executado: h(80), dentro: h(70), acima: h(10), itens: 2 });

  // Bordas
  const semVendido: ItemNoCiclo = { codemp: 1, codpro: 1, seqite: 1, vendido: 0, executadoAntes: 0, horas: [{ id: 1, codfor: 9, minutos: h(5) }] };
  confere("item sem vendido: tudo é acima", indicesDoCiclo([semVendido]).global, { executado: h(5), dentro: 0, acima: h(5), itens: 1 });
  const jaEstourado: ItemNoCiclo = { codemp: 1, codpro: 1, seqite: 1, vendido: h(10), executadoAntes: h(50), horas: [{ id: 1, codfor: 9, minutos: h(5) }] };
  confere("item que já tinha estourado antes do ciclo: a hora do ciclo é toda acima", indicesDoCiclo([jaEstourado]).global.dentro, 0);
  const semConsultor: ItemNoCiclo = { codemp: 1, codpro: 1, seqite: 1, vendido: h(10), executadoAntes: 0, horas: [{ id: 1, codfor: null, minutos: h(5) }] };
  const sc = indicesDoCiclo([semConsultor]);
  confere("hora sem consultor conta no global e em nenhum individual", [sc.global.executado, sc.porConsultor.size], [h(5), 0]);
  confere("item sem hora no ciclo não conta", indicesDoCiclo([{ ...item, horas: [] }]).global.itens, 0);
  confere("minutos zero ou negativos são ignorados", indicesDoCiclo([{ ...item, horas: [{ id: 1, codfor: 7, minutos: 0 }, { id: 2, codfor: 7, minutos: -5 }] }]).global.executado, 0);
}

// 11. Meta e amostra mínima ("sem base", nunca um 0% falso).
{
  const a = { executado: h(100), dentro: h(92), acima: h(8), itens: 4 };
  confere("atinge meta de 90%", avaliarMeta(a, 90, h(10)), { indice: 92, atingiu: true, semBase: false });
  confere("não atinge meta de 95%", avaliarMeta(a, 95, h(10)).atingiu, false);
  confere("exatamente na meta atinge", avaliarMeta({ executado: h(100), dentro: h(90), acima: h(10), itens: 1 }, 90, h(10)).atingiu, true);
  confere("amostra abaixo do mínimo = sem base, não reprova", avaliarMeta({ executado: h(5), dentro: 0, acima: h(5), itens: 1 }, 90, h(10)), { indice: 0, atingiu: null, semBase: true });
  confere("sem horas = sem base", avaliarMeta({ executado: 0, dentro: 0, acima: 0, itens: 0 }, 90, 0).semBase, true);
  confere("sem meta publicada = não conclui", avaliarMeta(a, null, h(10)).atingiu, null);
}

// 12. Requisito 6.4 (eficiência individual): pesos dos indicadores, nota mínima e indicador sem base.
{
  const ind = (chave: string, peso: number, atingiu: boolean | null) => ({ chave, peso, atingiu });
  confere("todos atingidos cumpre", cumpreEficienciaIndividual([ind("a", 60, true), ind("b", 40, true)]).cumpriu, true);
  confere("um falho com nota mínima 100 não cumpre (nota 60)", cumpreEficienciaIndividual([ind("a", 60, true), ind("b", 40, false)]), { cumpriu: false, pontos: 60, base: 100, nota: 60, semBase: [] });
  confere("nota mínima 60 aceita o mesmo caso", cumpreEficienciaIndividual([ind("a", 60, true), ind("b", 40, false)], 60).cumpriu, true);
  const sem = cumpreEficienciaIndividual([ind("a", 50, true), ind("b", 50, null)]);
  confere("indicador sem base não reprova nem entra na conta", [sem.cumpriu, sem.base, sem.semBase], [true, 50, ["b"]]);
  confere("nenhum indicador com base = não conclui", cumpreEficienciaIndividual([ind("a", 50, null)]).cumpriu, null);
  confere("indicador de peso zero é ignorado", cumpreEficienciaIndividual([ind("a", 100, true), ind("z", 0, false)]).cumpriu, true);
}

// 13. Apontamento online: só o Start/Stop ao vivo conta (item 6.4; a definição B foi removida).
{
  const horas = [
    { minutos: h(40), origem: "ao_vivo" as const },
    { minutos: h(10), origem: "solicitacao" as const },
    { minutos: h(10), origem: "sessao_tardia" as const },
    { minutos: h(20), origem: "senior" as const },
    { minutos: h(20), origem: "senior" as const },
  ];
  confere("só o ao vivo é online (40 de 100 h)", apontamentoOnline(horas), { totalMin: h(100), onlineMin: h(40), pct: 40 });
  confere("lançamento direto no Senior nunca é online, nem no mesmo dia", ehOnline({ minutos: 60, origem: "senior" }), false);
  confere("solicitação aprovada é retroativo explícito, nunca online", ehOnline(horas[1]), false);
  confere("sem horas = sem percentual", apontamentoOnline([]).pct, null);
  confere("amostra mínima e meta", [avaliarOnline(apontamentoOnline(horas), 50, h(10)).atingiu, avaliarOnline(apontamentoOnline(horas.slice(0, 1)), 50, h(100)).semBase, avaliarOnline(apontamentoOnline(horas.slice(0, 1)), 50, 0).semBase], [false, true, false]);
}

// 14. Validação das entradas (ciclo, participante, valor base).
{
  const erroDe = (v: { ok: boolean; erro?: string }) => (v.ok ? null : v.erro);
  confere("novo ciclo válido", validarNovoCiclo({ ano: 2027, semestre: 2 }), { ok: true, dados: { ano: 2027, semestre: 2 } });
  confere("novo ciclo: ano e semestre inválidos", [erroDe(validarNovoCiclo({ ano: 2020, semestre: 1 })) != null, erroDe(validarNovoCiclo({ ano: 2027, semestre: 3 })) != null], [true, true]);
  confere("novo ciclo: nada antes da vigência (01/01/2027), nem como simulação", [erroDe(validarNovoCiclo({ ano: 2026, semestre: 2 })) != null, erroDe(validarNovoCiclo({ ano: 2026, semestre: 1 })) != null, validarNovoCiclo({ ano: 2027, semestre: 1 }).ok], [true, true, true]);
  const ed = validarEdicaoCiclo({ metaEficienciaGlobal: "85,5", departamentosArea: [9, 8, 9], amostraMinimaHoras: 12, indicadores: [{ chave: "produtividade", peso: 50, meta: "90", ativo: true }, { chave: "retrabalho", peso: 10, meta: 77 }] });
  confere("edição aceita vírgula decimal, ordena e deduplica a área", ed.ok && [ed.dados.metaEficienciaGlobal, ed.dados.departamentosArea, ed.dados.amostraMinimaHoras], [85.5, [8, 9], 12]);
  confere("meta de indicador MANUAL é descartada (só automático tem meta)", ed.ok && ed.dados.indicadores?.find((i) => i.chave === "retrabalho")?.meta, null);
  confere("indicador sem 'ativo' fica ativo por padrão", ed.ok && ed.dados.indicadores?.find((i) => i.chave === "retrabalho")?.ativo, true);
  confere("só o que veio no corpo entra na edição", validarEdicaoCiclo({ amostraMinimaHoras: 3 }), { ok: true, dados: { amostraMinimaHoras: 3 } });
  confere("meta nula limpa a meta global", validarEdicaoCiclo({ metaEficienciaGlobal: null }), { ok: true, dados: { metaEficienciaGlobal: null } });
  const ruins: [string, unknown][] = [
    ["meta acima de 500", { metaEficienciaGlobal: 501 }],
    ["meta 0", { metaEficienciaGlobal: 0 }],
    ["meta texto", { metaEficienciaGlobal: "abc" }],
    ["departamento inexistente", { departamentosArea: [99] }],
    ["área vazia", { departamentosArea: [] }],
    ["nota 0", { notaMinimaEficienciaIndividual: 0 }],
    ["amostra negativa", { amostraMinimaHoras: -1 }],
    ["data impossível", { corteEvidencias: "2027-02-30" }],
    ["indicador desconhecido", { indicadores: [{ chave: "x", peso: 1 }] }],
    ["indicador repetido", { indicadores: [{ chave: "produtividade", peso: 1 }, { chave: "produtividade", peso: 2 }] }],
    ["peso 101", { indicadores: [{ chave: "produtividade", peso: 101 }] }],
    ["texto longo", { certificacoesExigidas: "x".repeat(1001) }],
  ];
  for (const [nome, corpo] of ruins) confere(`edição inválida: ${nome}`, validarEdicaoCiclo(corpo).ok, false);

  const cal = { inicio: "2027-01-01", fim: "2027-06-30", corteEvidencias: "2027-05-31", apuracaoAte: "2027-06-20", devolutivaEm: "2027-06-20", contestacaoAte: "2027-06-25" };
  confere("calendário em ordem", validarCalendario(cal), null);
  confere("calendário fora de ordem", validarCalendario({ ...cal, contestacaoAte: "2027-06-10" }) != null, true);
  confere("calendário com corte antes do início", validarCalendario({ ...cal, corteEvidencias: "2026-12-31" }) != null, true);

  const base = { metaEficienciaGlobal: 80, departamentosArea: [8, 9], indicadores: INDICADORES_PADRAO.map((i) => ({ ...i, meta: i.tipo === "automatico" ? 70 : null })) };
  confere("pode publicar com meta, pesos somando 100 e metas dos automáticos", pendenciasDePublicacao(base), []);
  confere("sem meta global: pendência", pendenciasDePublicacao({ ...base, metaEficienciaGlobal: null }).length, 1);
  confere("pesos que não somam 100", pendenciasDePublicacao({ ...base, indicadores: base.indicadores.map((i) => (i.chave === "produtividade" ? { ...i, peso: 60 } : i)) })[0].includes("somam 110"), true);
  confere("automático ativo sem meta", pendenciasDePublicacao({ ...base, indicadores: base.indicadores.map((i) => (i.chave === "apontamento_online" ? { ...i, meta: null } : i)) })[0].includes("Apontamento online"), true);
  confere("indicador desativado não conta no peso nem exige meta", pendenciasDePublicacao({ ...base, indicadores: base.indicadores.map((i) => (i.chave === "retrabalho" ? { ...i, ativo: false } : i.chave === "produtividade" ? { ...i, peso: 60 } : i)) }), []);
  confere("nenhum indicador ativo", pendenciasDePublicacao({ ...base, indicadores: base.indicadores.map((i) => ({ ...i, ativo: false })) }).length, 1);

  confere("participante válido (vírgula decimal e arredondamento)", validarNovoParticipante({ codfor: "280", dataAdesao: "2026-12-15", valorHoraBase: "150,505", ciclosConsecutivosAntes: "3" }), { ok: true, dados: { codfor: 280, dataAdesao: "2026-12-15", valorHoraBase: 150.51, ciclosConsecutivosAntes: 3 } });
  confere("consecutivos padrão é 0", (validarNovoParticipante({ codfor: 1, dataAdesao: "2027-01-01", valorHoraBase: 100 }) as { dados: { ciclosConsecutivosAntes: number } }).dados.ciclosConsecutivosAntes, 0);
  for (const [nome, corpo] of [
    ["sem consultor", { dataAdesao: "2027-01-01", valorHoraBase: 100 }],
    ["data inválida", { codfor: 1, dataAdesao: "2027-02-30", valorHoraBase: 100 }],
    ["valor zero", { codfor: 1, dataAdesao: "2027-01-01", valorHoraBase: 0 }],
    ["valor absurdo", { codfor: 1, dataAdesao: "2027-01-01", valorHoraBase: 100000 }],
    ["consecutivos 10", { codfor: 1, dataAdesao: "2027-01-01", valorHoraBase: 100, ciclosConsecutivosAntes: 10 }],
  ] as [string, unknown][]) confere(`participante inválido: ${nome}`, validarNovoParticipante(corpo).ok, false);

  confere("valor base válido", validarValorBase({ valorHoraBase: 120, desde: "2027-07-01", motivo: "efetivacao", observacao: " ok " }), { ok: true, dados: { valorHoraBase: 120, desde: "2027-07-01", motivo: "efetivacao", observacao: "ok" } });
  confere("valor base: motivo 'adesao' não é lançável por aqui", validarValorBase({ valorHoraBase: 120, desde: "2027-07-01", motivo: "adesao" }).ok, false);
  confere("encerramento exige motivo", [validarEncerramento({}).ok, validarEncerramento({ motivo: "  " }).ok, validarEncerramento({ motivo: "saiu" }).ok], [false, false, true]);
}

// 15. Montagem da prévia (junta eficiência por item, online, requisitos pendentes e projeção do valor hora).
{
  const params: ParametrosDaPrevia = {
    metaEficienciaGlobal: 60,
    amostraMinimaHoras: 10,
    notaMinimaEficienciaIndividual: 100,
    indicadores: [
      { chave: "produtividade", tipo: "automatico", peso: 60, meta: 80, ativo: true },
      { chave: "apontamento_online", tipo: "automatico", peso: 40, meta: 50, ativo: true },
      { chave: "retrabalho", tipo: "manual", peso: 0, meta: null, ativo: true },
    ],
  };
  // Item de 100 h que já tinha 80 h; consultor 1 aponta 30 h (20 dentro, 10 acima), consultor 2 aponta 30 h (todas acima); consultor 3 só 5 h num item folgado.
  const itens: ItemNoCiclo[] = [
    { codemp: 1, codpro: 1, seqite: 1, vendido: h(100), executadoAntes: h(80), horas: [{ id: 1, codfor: 1, minutos: h(30) }, { id: 2, codfor: 2, minutos: h(30) }] },
    { codemp: 1, codpro: 2, seqite: 1, vendido: h(500), executadoAntes: 0, horas: [{ id: 3, codfor: 1, minutos: h(30) }, { id: 4, codfor: 3, minutos: h(5) }] },
  ];
  const online = new Map([
    [1, [{ minutos: h(60), origem: "ao_vivo" as const }]],
    [2, [{ minutos: h(30), origem: "senior" as const }]],
    [3, [{ minutos: h(5), origem: "ao_vivo" as const }]],
  ]);
  const part = (id: number, base: number | null, consecutivos = 0) => ({ id, codfor: id, nome: `Consultor ${id}`, baseCentavos: base, consecutivosAntes: consecutivos });
  // Itens ENCERRADOS no ciclo (item 6.5): 100 h orçadas / 95 h executadas (índice 105,3%, sem teto) + um 3º sem hora que fica fora.
  const enc = (n: number, orcadoH: number, execH: number, fim: string | null, encerradoEm: string, codfors: number[]): ItemEncerrado => ({ codemp: 1, codpro: 100 + n, seqite: 1, orcadoMin: h(orcadoH), executadoMin: h(execH), encerradoEm, dataPrevistaFim: fim, codfors });
  const encerrados = [enc(1, 60, 55, "2027-03-31", "2027-03-30", [1]), enc(2, 40, 40, "2027-03-31", "2027-04-05", [1, 2]), enc(3, 10, 0, null, "2027-05-02", [3])];
  const r = montarPrevia(params, [part(1, 10000), part(2, 10000, 4), part(3, null)], itens, online, encerrados);

  confere("global da área = Σ orçado ÷ Σ executado dos itens encerrados (100 h ÷ 95 h = 105,3%, SEM teto) e atinge a meta de 60%", [r.global.orcadoMin, r.global.executadoMin, r.global.itens, r.global.itensSemHora, Math.round(r.global.indice! * 10) / 10, r.global.atingiu], [h(100), h(95), 2, 1, 105.3, true]);
  const c1 = r.consultores[0], c2 = r.consultores[1], c3 = r.consultores[2];
  confere("consultor 1: 60 h, 50 h dentro (83,3%), meta 80% atingida", [c1.produtividade.horasMin, c1.produtividade.dentroMin, c1.produtividade.atingiu], [h(60), h(50), true]);
  confere("consultor 1: online 100% (60 de 60 h), meta 50% atingida", [c1.online.indice, c1.online.atingiu], [100, true]);
  confere("consultor 1: eficiência individual cumprida (todos os automáticos com base atingidos)", c1.eficienciaIndividual.cumpriu, true);
  confere("consultor 1 projeta 5% com global e 4% sem (base R$ 100,00, sem histórico)", [c1.projecao!.comGlobal.valorHoraCentavos, c1.projecao!.semGlobal.valorHoraCentavos], [10500, 10400]);
  confere("consultor 2 (todas as horas acima do orçado): produtividade 0%, meta não atingida, online 0%", [c2.produtividade.indice, c2.produtividade.atingiu, c2.online.indice], [0, false, 0]);
  confere("consultor 2 descumpre: o ciclo projeta zero e volta à base", [c2.projecao!.comGlobal.status, c2.projecao!.comGlobal.percentualBp, c2.projecao!.comGlobal.valorHoraCentavos], ["descumprido", 0, 10000]);
  confere("consultor 2 descumpriu: motivo é a eficiência individual", c2.projecao!.comGlobal.motivos, ["eficienciaIndividual"]);
  confere("consultor 3: amostra pequena (5 h) = sem base, não reprova", [c3.produtividade.semBase, c3.produtividade.atingiu, c3.online.semBase, c3.eficienciaIndividual.cumpriu], [true, null, true, null]);
  confere("consultor 3 sem Valor Hora Base: sem projeção em R$", c3.projecao, null);
  confere("requisitos do gestor ficam pendentes", c1.pendentes.slice(0, 4), ["competencias", "certificacoes", "avaliacaoClientes", "caseTecnico"]);

  // Meta global atingida muda só o 5º ponto, nunca derruba o ciclo.
  const ating = montarPrevia({ ...params, metaEficienciaGlobal: 50 }, [part(1, 10000, 2)], itens, online, encerrados);
  const naoAting = montarPrevia({ ...params, metaEficienciaGlobal: 110 }, [part(1, 10000, 2)], itens, online, encerrados);
  confere("meta acima do índice (110 > 105,3): global não atingido, o ciclo vira 5% (4% + reforçador 1,0), sem derrubar", [naoAting.global.atingiu, naoAting.consultores[0].projecao!.semGlobal.percentualBp], [false, 500]);
  confere("global atingido: o resultado 'com global' é o mesmo cenário pontuado", [ating.global.atingiu, ating.consultores[0].projecao!.comGlobal.percentualBp, ating.consultores[0].projecao!.semGlobal.percentualBp], [true, 600, 500]);
  confere("meta global ausente: não conclui, e o ciclo segue projetável", [montarPrevia({ ...params, metaEficienciaGlobal: null }, [part(1, 10000)], itens, online, encerrados).global.atingiu], [null]);
  // Sem nenhum participante o global da ÁREA continua calculado.
  confere("sem participantes o global da área existe", montarPrevia(params, [], itens, online, encerrados).global.executadoMin, h(95));
  confere("sem itens encerrados no ciclo o global fica sem base (nunca 0% falso)", [montarPrevia(params, [], itens, online, []).global.semBase, montarPrevia(params, [], itens, online, []).global.indice], [true, null]);

  // Cumprimento de cronogramas por consultor: consultor 1 tem 2 itens com data (1 no prazo, 1 atrasado); consultor 3 só tem item sem data.
  confere("cronograma do consultor 1: 1 de 2 no prazo = 50%", [c1.cronograma.itens, c1.cronograma.comData, c1.cronograma.noPrazo, c1.cronograma.indice], [2, 2, 1, 50]);
  confere("cronograma do consultor 3: item sem data prevista = sem base (não reprova)", [c3.cronograma.itens, c3.cronograma.comData, c3.cronograma.semBase, c3.cronograma.atingiu], [1, 0, true, null]);
  const comCronograma = montarPrevia({ ...params, indicadores: [...params.indicadores, { chave: "cronograma", tipo: "automatico", peso: 0, meta: 80, ativo: true }] }, [part(1, 10000)], itens, online, encerrados);
  confere("cronograma ativo com meta 80%: 50% não atinge", comCronograma.consultores[0].cronograma.atingiu, false);
}

// 16. Apuração (Fase 2): pendências de lançamento, indicadores do ciclo, sequência derivada e memória de cálculo.
{
  const config = INDICADORES_PADRAO.map((i) => ({ chave: i.chave, tipo: i.tipo, peso: i.peso, ativo: i.ativo, meta: i.tipo === "automatico" ? 80 : null }));
  const lanc = (extra: Partial<Lancamentos> = {}): Lancamentos => ({ ...lancamentosVazios(), ...extra });
  const completo = (extra: Partial<Lancamentos> = {}): Lancamentos =>
    lanc({
      competenciasPct: 90,
      certificacoesCumpriu: true,
      clientesMedia: 8.4,
      clientesRespostas: 6,
      caseCumpriu: true,
      manuais: [{ chave: "retrabalho", atingiu: true }, { chave: "qualidade_tecnica", atingiu: true }, { chave: "aderencia_processos", atingiu: true }],
      ...extra,
    });
  const auto = [
    { chave: "produtividade" as const, valor: 90, horasMin: h(100), atingiu: true, semBase: false },
    { chave: "apontamento_online" as const, valor: 85, horasMin: h(100), atingiu: true, semBase: false },
  ];

  // Pendências
  const inds0 = resultadosDosIndicadores(config, auto, []);
  const ei0 = eficienciaIndividualDaApuracao(inds0, 100, null);
  confere("ciclo sem lançamento: faltam portão e requisitos e os indicadores manuais", pendenciasDeLancamento(config, lanc(), ei0), ["competencias", "certificacoes", "avaliacaoClientes", "caseTecnico", "indicador:retrabalho", "indicador:qualidade_tecnica", "indicador:aderencia_processos"]);
  confere("contrato inativo: 'não apurado', nada mais é exigido", pendenciasDeLancamento(config, lanc({ contratoAtivoNoCiclo: false }), ei0), []);
  confere("ciclo incompleto: nada mais é exigido", pendenciasDeLancamento(config, lanc({ cicloCompleto: false }), ei0), []);
  confere("tudo lançado: sem pendência", pendenciasDeLancamento(config, completo(), eficienciaIndividualDaApuracao(resultadosDosIndicadores(config, auto, completo().manuais), 100, null)), []);
  confere("3+ respostas de cliente exigem a média; menos de 3 não", [pendenciasDeLancamento(config, completo({ clientesRespostas: 5, clientesMedia: null }), { cumpriu: true }), pendenciasDeLancamento(config, completo({ clientesRespostas: 2, clientesMedia: null }), { cumpriu: true })], [["avaliacaoClientes"], []]);
  confere("clientes: zero respostas lançado (0) NÃO é pendência", pendenciasDeLancamento(config, completo({ clientesRespostas: 0, clientesMedia: null }), { cumpriu: true }), []);
  confere("indicador manual desativado ou sem peso não é pendência", pendenciasDeLancamento(config.map((i) => (i.chave === "retrabalho" ? { ...i, peso: 0 } : i.chave === "qualidade_tecnica" ? { ...i, ativo: false } : i)), completo({ manuais: [{ chave: "aderencia_processos", atingiu: false }] }), { cumpriu: true }), []);
  confere("rótulos das pendências", [rotuloPendencia("competencias"), rotuloPendencia("indicador:retrabalho")], ["Avaliação de Competências", "Indicador Retrabalho"]);

  // Eficiência individual com indicadores do gestor
  const todos = resultadosDosIndicadores(config, auto, completo().manuais);
  confere("só indicadores ativos entram, na ordem do ciclo", todos.map((i) => i.chave), ["produtividade", "apontamento_online", "retrabalho", "qualidade_tecnica", "aderencia_processos"]);
  confere("todos atingidos: eficiência individual cumprida", eficienciaIndividualDaApuracao(todos, 100, null).cumpriu, true);
  const umFalho = resultadosDosIndicadores(config, auto, [{ chave: "retrabalho", atingiu: false }, { chave: "qualidade_tecnica", atingiu: true }, { chave: "aderencia_processos", atingiu: true }]);
  const ei1 = eficienciaIndividualDaApuracao(umFalho, 100, null);
  confere("um indicador de peso 10 falho: nota 90% e não cumpre com mínimo 100", [ei1.cumpriu, ei1.veredito.nota], [false, 90]);
  confere("com nota mínima 90 o mesmo caso cumpre", eficienciaIndividualDaApuracao(umFalho, 90, null).cumpriu, true);
  const semBase = resultadosDosIndicadores(config.filter((i) => i.tipo === "automatico"), [{ ...auto[0], atingiu: null, semBase: true }, { ...auto[1], atingiu: null, semBase: true }], []);
  confere("nenhum indicador com base: não conclui, e vira pendência de decisão", [eficienciaIndividualDaApuracao(semBase, 100, null).cumpriu, pendenciasDeLancamento(config.filter((i) => i.tipo === "automatico"), completo(), eficienciaIndividualDaApuracao(semBase, 100, null))], [null, ["eficienciaIndividual"]]);
  const dec = eficienciaIndividualDaApuracao(semBase, 100, true);
  confere("decisão do gestor vale quando nada tem base, e fica marcada", [dec.cumpriu, dec.decisaoManual], [true, true]);
  confere("decisão do gestor NÃO sobrepõe indicadores que concluem", [eficienciaIndividualDaApuracao(umFalho, 100, true).cumpriu, eficienciaIndividualDaApuracao(umFalho, 100, true).decisaoManual], [false, false]);

  // Entrada para o motor de regras
  const ent = montarEntrada(completo(), true, true);
  confere("entrada: clientes cumprido pela regra (média 8,4 em 6)", [ent.avaliacaoClientes, ent.global, ent.eficienciaIndividual], [true, true, true]);
  confere("entrada: média 7,9 em 3 respostas reprova; 1 resposta aprova", [montarEntrada(completo({ clientesMedia: 7.9, clientesRespostas: 3 }), true, true).avaliacaoClientes, montarEntrada(completo({ clientesMedia: 3, clientesRespostas: 1 }), true, true).avaliacaoClientes], [false, true]);
  confere("o resultado do ciclo sai do mesmo motor da Fase 1 (5% + reforçador de 1,5 p.p. = 6,5% de R$ 100)", apurarCiclo({ baseCentavos: 10000, consecutivos: 3 }, ent).resultado.valorHoraCentavos, 10650);

  // Sequência derivada das apurações anteriores
  const ciclo = (id: number, inicio: string, fim: string, apuracao: CicloAnterior["apuracao"]): CicloAnterior => ({ id, rotulo: `ciclo ${id}`, inicio, fim, apuracao });
  const c1 = ciclo(1, "2027-01-01", "2027-06-30", { status: "encerrado", consecutivosDepois: 1 });
  const c2 = ciclo(2, "2027-07-01", "2027-12-31", { status: "encerrado", consecutivosDepois: 2 });
  confere("consecutivos antes do 3º ciclo = os do 2º encerrado", consecutivosAntesDoCiclo(0, [c1, c2], "2028-01-01"), 2);
  confere("sem histórico vale o informado na adesão", consecutivosAntesDoCiclo(4, [], "2027-01-01"), 4);
  confere("ciclo apurado mas NÃO encerrado ainda não alimenta a sequência", consecutivosAntesDoCiclo(0, [c1, ciclo(2, "2027-07-01", "2027-12-31", { status: "devolutiva", consecutivosDepois: 2 })], "2028-01-01"), 1);
  confere("descumprimento zera: o último encerrado tinha 0 depois", consecutivosAntesDoCiclo(5, [c1, ciclo(2, "2027-07-01", "2027-12-31", { status: "encerrado", consecutivosDepois: 0 })], "2028-01-01"), 0);
  confere("lacuna: ciclo 1 sem apuração bloqueia o 2º", lacunasAnteriores([ciclo(1, "2027-01-01", "2027-06-30", null)], "2027-07-01", "2027-01-01").map((c) => c.id), [1]);
  confere("lacuna: ciclo apurado mas não encerrado também bloqueia", lacunasAnteriores([ciclo(1, "2027-01-01", "2027-06-30", { status: "apurado", consecutivosDepois: 1 })], "2027-07-01", "2027-01-01").map((c) => c.id), [1]);
  confere("sem lacuna quando todos os anteriores estão encerrados", lacunasAnteriores([c1, c2], "2028-01-01", "2027-01-01"), []);
  confere("ciclo anterior à adesão do participante não é lacuna (entrou depois)", lacunasAnteriores([ciclo(1, "2027-01-01", "2027-06-30", null)], "2027-07-01", "2027-07-01"), []);

  // Memória de cálculo
  const estadoAntes = { baseCentavos: 10950, consecutivos: 0 };
  const resultado = apurarCiclo(estadoAntes, ent);
  const snap: SnapshotApuracao = {
    versao: 1,
    geradoEm: "2027-06-18T15:00:00.000Z",
    ciclo: { id: 1, rotulo: "1º semestre de 2027", inicio: "2027-01-01", fim: "2027-06-30", amostraMinimaHoras: 10, notaMinimaEficienciaIndividual: 100, departamentosAreaRotulos: ["Consultoria ERP", "Consultoria HCM"], indicadores: config },
    participante: { id: 1, codfor: 280, nome: "Fulano de Tal" },
    estadoAntes,
    lancamentos: completo(),
    indicadores: todos,
    eficienciaIndividual: { cumpriu: true, nota: 100, pontos: 100, base: 100, semBase: [], decisaoManual: false },
    global: { indice: 105.3, meta: 100, atingiu: true, semBase: false, orcadoMin: h(5265), executadoMin: h(5000), itens: 300, itensSemHora: 4, calculadoEm: "2027-06-17T12:00:00.000Z" },
    entrada: ent,
    resultado: resultado.resultado,
    estadoDepois: resultado.proximo,
  };
  const comValores = montarMemoriaDeCalculo(snap, true);
  const semValores = montarMemoriaDeCalculo(snap, false);
  confere("memória: 5 seções (portão, requisitos, indicadores, global, resultado)", comValores.secoes.map((x) => x.titulo.split(" ")[0]), ["Portão", "Requisitos", "Eficiência", "Requisito", "Resultado"]);
  confere("memória: 4 requisitos individuais cumpridos e o global atingido", [comValores.secoes[1].linhas.every((l) => l.tom === "ok"), comValores.secoes[3].linhas[1].valor], [true, "atingida (+1 ponto)"]);
  const res = comValores.secoes[4].linhas;
  confere("memória: 5,0% + 0,0% = 5,0% sobre R$ 109,50 = R$ 114,98", [res.find((l) => l.rotulo === "Percentual do ciclo")?.valor, res.find((l) => l.rotulo === "Valor Hora do Ciclo")?.valor?.replace(/\s/g, " ")], ["5,0%", "R$ 114,98"]);
  confere("memória com valores traz a fórmula em R$", comValores.formula.includes("R$") && comValores.formula.includes("114,98"), true);
  confere("memória do GESTOR não tem nenhum R$ (valor hora é dado sensível)", JSON.stringify(semValores).includes("R$"), false);
  confere("memória: resumo e cabeçalho", [comValores.resumo, comValores.consultor, comValores.periodo], ["Cumprido · 5,0% sobre a base", "Fulano de Tal", "01/01/2027 a 30/06/2027"]);
  const descumpriu = apurarCiclo({ baseCentavos: 10000, consecutivos: 3 }, montarEntrada(completo({ caseCumpriu: false }), true, true));
  const memD = montarMemoriaDeCalculo({ ...snap, lancamentos: completo({ caseCumpriu: false }), estadoAntes: { baseCentavos: 10000, consecutivos: 3 }, entrada: montarEntrada(completo({ caseCumpriu: false }), true, true), resultado: descumpriu.resultado, estadoDepois: descumpriu.proximo }, true);
  confere("memória do descumprimento: aponta o case, zera a sequência e a fórmula não aplica percentual", [memD.secoes[1].linhas[2].tom, memD.secoes[4].linhas[0].detalhe, memD.formula.startsWith("Sem pontuação")], ["bad", "motivo: Case Técnico", true]);
  const efet = apurarCiclo({ baseCentavos: 10000, consecutivos: 9 }, ent);
  const memE = montarMemoriaDeCalculo({ ...snap, estadoAntes: { baseCentavos: 10000, consecutivos: 9 }, resultado: efet.resultado, estadoDepois: efet.proximo }, true);
  confere("memória da efetivação (10º ciclo): destaca e mostra o novo valor base", memE.secoes[4].linhas.some((l) => l.valor.includes("EFETIVAÇÃO") && (l.detalhe ?? "").replace(/ /g, " ").includes("R$ 109,50")), true);
}

// 18. Avaliação de Clientes por formulário (6.2.1/6.2.2): 5 perguntas, média de TODAS as notas, link com token.
{
  confere("são 5 perguntas fixas, numeradas de 1 a 5", PERGUNTAS_AVALIACAO.map((q) => q.numero), [1, 2, 3, 4, 5]);
  const f = (...n: number[]) => ({ nota1: n[0], nota2: n[1], nota3: n[2], nota4: n[3], nota5: n[4] });
  const m = calcularMediaClientes([f(10, 10, 10, 10, 10), f(6, 6, 6, 6, 6), f(8, 8, 8, 8, 8)]);
  confere("média = soma de todas as notas ÷ (5 × formulários): 120 ÷ 15 = 8,00", [m.respostas, m.somaNotas, m.qtdNotas, m.media], [3, 120, 15, 8]);
  confere("sem formulário respondido não há média", calcularMediaClientes([]), { respostas: 0, somaNotas: 0, qtdNotas: 0, media: null });
  confere("7,996 não arredonda para 8,00 (a meta é igual ou superior a 8,0): trunca em 7,99", calcularMediaClientes([...Array.from({ length: 49 }, () => f(8, 8, 8, 8, 8)), f(8, 8, 8, 8, 7)]).media, 7.99);
  confere("formulário sem as 5 notas não conta como resposta", calcularMediaClientes([f(9, 9, 9, 9, 9), { nota1: 5, nota2: null, nota3: null, nota4: null, nota5: null }]).respostas, 1);
  confere("a média alimenta a regra do 6.2.2 (menos de 3 = cumprido; 3 ou mais = média >= 8,0)", [avaliacaoClientesCumprida(null, 0), avaliacaoClientesCumprida(5, 2), avaliacaoClientesCumprida(7.99, 3), avaliacaoClientesCumprida(8, 3)], [true, true, false, true]);

  const ok = validarResposta({ nota1: 0, nota2: 10, nota3: 7, nota4: 8, nota5: 9, comentario: "  Mais agilidade nas respostas  " });
  confere("resposta válida: notas e comentário aparado", ok.ok && [ok.notas, ok.comentario], [[0, 10, 7, 8, 9], "Mais agilidade nas respostas"]);
  confere("comentário vazio vira nulo (campo opcional)", validarResposta({ nota1: 1, nota2: 1, nota3: 1, nota4: 1, nota5: 1, comentario: "   " }).ok && (validarResposta({ nota1: 1, nota2: 1, nota3: 1, nota4: 1, nota5: 1, comentario: "   " }) as { comentario: string | null }).comentario, null);
  for (const [nome, corpo] of [
    ["nota 11", { nota1: 11, nota2: 1, nota3: 1, nota4: 1, nota5: 1 }],
    ["nota negativa", { nota1: -1, nota2: 1, nota3: 1, nota4: 1, nota5: 1 }],
    ["nota decimal", { nota1: 7.5, nota2: 1, nota3: 1, nota4: 1, nota5: 1 }],
    ["nota em texto", { nota1: "9", nota2: 1, nota3: 1, nota4: 1, nota5: 1 }],
    ["falta a 5ª nota", { nota1: 1, nota2: 1, nota3: 1, nota4: 1 }],
    ["corpo vazio", null],
    ["comentário de 1001 caracteres", { nota1: 1, nota2: 1, nota3: 1, nota4: 1, nota5: 1, comentario: "x".repeat(1001) }],
  ] as [string, unknown][]) confere(`resposta inválida recusada: ${nome}`, validarResposta(corpo).ok, false);

  const t1 = gerarToken();
  const t2 = gerarToken();
  confere("token: 43 caracteres base64url, único a cada chamada, formato válido", [t1.length, t1 !== t2, tokenComFormatoValido(t1)], [43, true, true]);
  confere("token fora do formato é barrado antes do banco", [tokenComFormatoValido("abc"), tokenComFormatoValido(`${t1}x`), tokenComFormatoValido(`${"a".repeat(42)}!`), tokenComFormatoValido(undefined), tokenComFormatoValido({})], [false, false, false, false, false]);
  confere("o hash do token é sha256 em hexa (64 caracteres), estável e diferente do token", [hashDoToken(t1).length, hashDoToken(t1) === hashDoToken(t1), hashDoToken(t1) !== t1, hashDoToken(t1) !== hashDoToken(t2)], [64, true, true, true]);

  const agora = new Date("2027-05-10T12:00:00Z");
  const exp = expiraEmDe(agora);
  confere("o link vale 30 dias", (exp.getTime() - agora.getTime()) / 86400000, 30);
  confere("estado do link: gerado dentro do prazo, expirado depois, respondido e cancelado são definitivos", [
    estadoDoLink({ status: "gerado", expiraEm: exp }, agora),
    estadoDoLink({ status: "gerado", expiraEm: exp }, new Date(exp.getTime() + 1)),
    estadoDoLink({ status: "respondido", expiraEm: exp }, new Date(exp.getTime() + 1e9)),
    estadoDoLink({ status: "cancelado", expiraEm: exp }, agora),
  ], ["gerado", "expirado", "respondido", "cancelado"]);
}

// 19. Prazos da contestação (11.3) e interrupção formal (3.3).
{
  confere("prazos: 5 dias para contestar e 10 para responder, corridos", [PRAZO_CONTESTAR_DIAS, PRAZO_RESPONDER_DIAS], [5, 10]);
  confere("contestar até a devolutiva + 5 dias (virando o mês)", [prazoParaContestar("2027-06-20"), prazoParaContestar("2027-06-28")], ["2027-06-25", "2027-07-03"]);
  confere("responder até o recebimento + 10 dias (virando o mês)", [prazoParaResponder("2027-06-26"), prazoParaResponder("2027-12-25")], ["2027-07-06", "2028-01-04"]);
  confere("prazo: faltam dias, vence hoje (ainda no prazo) e vencida só no dia seguinte", [situacaoDoPrazo("2027-07-06", "2027-07-04"), situacaoDoPrazo("2027-07-06", "2027-07-06"), situacaoDoPrazo("2027-07-06", "2027-07-07")], [
    { prazo: "2027-07-06", diasRestantes: 2, vencido: false },
    { prazo: "2027-07-06", diasRestantes: 0, vencido: false },
    { prazo: "2027-07-06", diasRestantes: -1, vencido: true },
  ]);
  confere("dias da interrupção contam início e fim (01/02 a 03/03/2027 = 31 dias)", [diasDeInterrupcao("2027-02-01", "2027-02-01"), diasDeInterrupcao("2027-02-01", "2027-03-02"), diasDeInterrupcao("2027-02-01", "2027-03-03")], [1, 30, 31]);
  confere("só acima de 30 dias prorroga, pelo mesmo número de dias", [prorrogacaoDias(0), prorrogacaoDias(30), prorrogacaoDias(31), prorrogacaoDias(100)], [0, 0, 31, 100]);
  const cal = { abertura: "2027-01-01", corteEvidencias: "2027-05-31", apuracaoAte: "2027-06-20", devolutivaEm: "2027-06-20", contestacaoAte: "2027-06-25", encerramento: "2027-06-30" };
  confere("até 30 dias: o calendário do consultor é o do ciclo", calendarioDoParticipante(cal, 30), cal);
  confere("40 dias: corte, apuração, devolutiva, contestação e fim andam 40 dias; a abertura não", calendarioDoParticipante(cal, 40), {
    abertura: "2027-01-01",
    corteEvidencias: "2027-07-10",
    apuracaoAte: "2027-07-30",
    devolutivaEm: "2027-07-30",
    contestacaoAte: "2027-08-04",
    encerramento: "2027-08-09",
  });
  const ok = (corpo: unknown) => validarLancamentos(corpo);
  confere("interrupção por datas é aceita e limpa com as duas nulas", [ok({ interrupcaoInicio: "2027-02-01", interrupcaoFim: "2027-03-15" }).ok, ok({ interrupcaoInicio: null, interrupcaoFim: null }).ok], [true, true]);
  confere("interrupção inválida: só uma data, invertida, mais de 366 dias ou dias digitados", [ok({ interrupcaoInicio: "2027-02-01" }).ok, ok({ interrupcaoInicio: "2027-03-01", interrupcaoFim: "2027-02-01" }).ok, ok({ interrupcaoInicio: "2025-01-01", interrupcaoFim: "2027-01-01" }).ok, ok({ interrupcaoDias: 40 }).ok], [false, false, false, false]);
}

// 20. Evidências (11.2): "Cumprido" só com anexo e o bloqueio no corte de evidências (D+150).
{
  const c0 = contagemVazia();
  const com = (o: Partial<typeof c0>) => ({ ...c0, ...o });
  confere("contar anexos por categoria ignora categoria desconhecida", contarPorCategoria([{ categoria: "certificado" }, { categoria: "certificado" }, { categoria: "case" }, { categoria: "x" }]), { ...c0, certificado: 2, case: 1 });
  confere("sem lançar nada, nada é exigido", evidenciasFaltantes({ certificacoesCumpriu: null, caseCumpriu: null, competenciasPct: null }, c0), []);
  confere("certificações 'não cumprido' não exige anexo", evidenciasFaltantes({ certificacoesCumpriu: false, caseCumpriu: false, competenciasPct: null }, c0), []);
  confere("certificações cumpridas sem certificado = falta 1", evidenciasFaltantes({ certificacoesCumpriu: true, caseCumpriu: null, competenciasPct: null }, c0).length, 1);
  confere("certificações cumpridas com certificado = ok", evidenciasFaltantes({ certificacoesCumpriu: true, caseCumpriu: null, competenciasPct: null }, com({ certificado: 1 })), []);
  confere("case cumprido exige o documento E a aprovação do gestor", [
    evidenciasFaltantes({ certificacoesCumpriu: null, caseCumpriu: true, competenciasPct: null }, c0).length,
    evidenciasFaltantes({ certificacoesCumpriu: null, caseCumpriu: true, competenciasPct: null }, com({ case: 1 })).length,
    evidenciasFaltantes({ certificacoesCumpriu: null, caseCumpriu: true, competenciasPct: null }, com({ aprovacao_case: 1 })).length,
    evidenciasFaltantes({ certificacoesCumpriu: null, caseCumpriu: true, competenciasPct: null }, com({ case: 1, aprovacao_case: 1 })).length,
  ], [1, 1, 1, 0]);
  confere("a nota de competências (mesmo 0) exige o documento da avaliação", [
    evidenciasFaltantes({ certificacoesCumpriu: null, caseCumpriu: null, competenciasPct: 0 }, c0).length,
    evidenciasFaltantes({ certificacoesCumpriu: null, caseCumpriu: null, competenciasPct: 85 }, com({ competencias: 1 })).length,
  ], [1, 0]);

  const base = { quem: "consultor" as const, statusCiclo: "publicado", statusApuracao: null, hoje: "2027-05-31", corteEfetivo: "2027-05-31" };
  confere("no último dia (D+150) o consultor ainda envia certificado e case", [recusaDeAnexo({ ...base, categoria: "certificado" }), recusaDeAnexo({ ...base, categoria: "case" })], [null, null]);
  confere("depois do corte, nem envia nem exclui certificado e case (mesma regra)", [recusaDeAnexo({ ...base, categoria: "certificado", hoje: "2027-06-01" })?.includes("D+150"), recusaDeAnexo({ ...base, categoria: "case", hoje: "2027-06-01", quem: "gestor" })?.includes("31/05/2027")], [true, true]);
  confere("o gestor ainda anexa a aprovação do case e as competências depois do corte, na janela de apuração", [recusaDeAnexo({ ...base, quem: "gestor", categoria: "aprovacao_case", hoje: "2027-06-10" }), recusaDeAnexo({ ...base, quem: "gestor", categoria: "competencias", hoje: "2027-06-10" })], [null, null]);
  confere("o consultor não anexa a aprovação do case nem as competências (seriam dele mesmo)", [!!recusaDeAnexo({ ...base, categoria: "aprovacao_case" }), !!recusaDeAnexo({ ...base, categoria: "competencias" })], [true, true]);
  confere("com a apuração fechada nada se anexa nem se exclui; ciclo em rascunho também não", [!!recusaDeAnexo({ ...base, quem: "gestor", categoria: "competencias", statusApuracao: "apurado" }), !!recusaDeAnexo({ ...base, quem: "gestor", categoria: "competencias", statusCiclo: "rascunho" })], [true, true]);
  confere("o corte prorrogado por interrupção vale: 10/07 ainda aceita quando o corte efetivo é 10/07", recusaDeAnexo({ ...base, categoria: "certificado", hoje: "2027-07-10", corteEfetivo: "2027-07-10" }), null);
  confere("limite de anexos por categoria", MAX_ANEXOS_POR_CATEGORIA, 10);
}

console.log(`${total - falhas}/${total} asserções ok`);
if (falhas > 0) process.exit(1);
