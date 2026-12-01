// Refaz os fechamentos de descontos dos consultores de contrato de VALOR FIXO que congelaram a nota errada (horas × valor-hora no lugar do fixo; o job de
// 01/12/2026 fechou 11/2026 assim). Para cada um: desfaz o que AQUELE fechamento fez nas parcelas (lido da auditoria), apaga o registro e fecha de novo.
//
// Uso (na pasta backend):
//   npx ts-node --transpile-only scripts/reprocessar-fechamentos-contrato-fixo.ts 2026-11             -> só simula, não grava nada
//   npx ts-node --transpile-only scripts/reprocessar-fechamentos-contrato-fixo.ts 2026-11 --aplicar   -> grava
//
// Rodar de novo não repete nada (fechamento com a base certa é pulado). O consultor é PULADO, com o motivo, quando desfazer não é seguro: há fechamento de
// competência posterior, uma parcela mudou depois do fechamento, ou a auditoria não fecha com o total previsto.

import "dotenv/config";
import { randomUUID } from "crypto";
import type { DescontoFechamento, DescontoParcela, DescontoProcesso } from "@prisma/client";
import { prisma } from "../src/db/prisma";
import { ENTIDADES_AUDITORIA, EVENTOS_AUDITORIA } from "../src/audit/taxonomia";
import { alocarNaCompetencia, somarMeses, somarReais, vencimentoDa } from "../src/domain/descontos";
import { auditarDesconto, dec, isoCompetencia, recalcularStatusDoProcesso, rotuloDoProcesso } from "../src/domain/descontosDados";
import { produtividadeDoMes } from "../src/domain/relatorioProdutividade";
import { valorHoraVigente } from "../src/domain/resumoConsultor";
import { fecharConsultor } from "../src/sync/fechamentoDescontos";

type Parcela = DescontoParcela & { processo: DescontoProcesso };

interface Afetada {
  parcela: Parcela;
  evento: string;
  /** Valor da parcela quando o fechamento a leu. */
  valorParcela: number;
  /** Saldo criado por um desconto parcial (removido na reabertura). */
  filha: DescontoParcela | null;
}

const EVENTOS_DO_FECHAMENTO: string[] = [EVENTOS_AUDITORIA.DESCONTO_PARCELA_DESCONTADA, EVENTOS_AUDITORIA.DESCONTO_PARCELA_PARCIAL, EVENTOS_AUDITORIA.DESCONTO_PARCELA_TRANSPORTADA];
const reais = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const mesAno = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;

/** As parcelas que este fechamento mexeu, conferidas uma a uma contra o estado atual. Devolve o motivo quando não dá para desfazer com segurança. */
async function parcelasDoFechamento(f: DescontoFechamento): Promise<{ afetadas: Afetada[] } | { motivo: string }> {
  const posterior = await prisma.descontoFechamento.findFirst({ where: { codemp: f.codemp, codfor: f.codfor, competencia: { gt: f.competencia } } });
  if (posterior) return { motivo: `a competência ${mesAno(posterior.competencia)} já foi fechada depois desta` };

  const parcelas: Parcela[] = await prisma.descontoParcela.findMany({ where: { processo: { codemp: f.codemp, codfor: f.codfor } }, include: { processo: true } });
  const porId = new Map(parcelas.map((p) => [String(p.id), p]));
  const eventos = await prisma.auditEvento.findMany({
    where: {
      entidadeTipo: ENTIDADES_AUDITORIA.DESCONTO_PARCELA,
      entidadeId: { in: [...porId.keys()] },
      eventoTipo: { in: EVENTOS_DO_FECHAMENTO },
      metadata: { path: ["competencia"], equals: isoCompetencia(f.competencia) },
    },
    orderBy: { id: "desc" },
  });
  // O mais recente de cada parcela é o do fechamento que está valendo.
  const ultimos = new Map<string, (typeof eventos)[number]>();
  for (const e of eventos) if (!ultimos.has(e.entidadeId)) ultimos.set(e.entidadeId, e);

  const proxima = somarMeses(f.competencia, 1).getTime();
  const afetadas: Afetada[] = [];
  for (const [id, e] of ultimos) {
    const parcela = porId.get(id)!;
    const meta = (e.metadata ?? {}) as { valorParcela?: number; saldoTransportadoParaParcela?: number };
    const nome = `parcela ${parcela.id} (${rotuloDoProcesso(parcela.processo)} nº ${parcela.numero})`;
    const naCompetencia = parcela.competencia.getTime() === f.competencia.getTime();
    let filha: DescontoParcela | null = null;
    if (e.eventoTipo === EVENTOS_AUDITORIA.DESCONTO_PARCELA_DESCONTADA) {
      if (!naCompetencia || parcela.situacao !== "descontada") return { motivo: `${nome} mudou depois do fechamento` };
    } else if (e.eventoTipo === EVENTOS_AUDITORIA.DESCONTO_PARCELA_PARCIAL) {
      if (!naCompetencia || parcela.situacao !== "parcial") return { motivo: `${nome} mudou depois do fechamento` };
      filha = parcelas.find((p) => p.id === meta.saldoTransportadoParaParcela) ?? null;
      if (!filha || filha.situacao !== "pendente" || filha.competencia.getTime() !== proxima) return { motivo: `o saldo transportado da ${nome} não está mais pendente no mês seguinte` };
    } else if (parcela.competencia.getTime() !== proxima || parcela.situacao !== "pendente") {
      return { motivo: `${nome} mudou depois de transportada` };
    }
    if (typeof meta.valorParcela !== "number" || meta.valorParcela !== dec(parcela.valor)) return { motivo: `o valor da ${nome} não confere com a auditoria` };
    afetadas.push({ parcela, evento: e.eventoTipo, valorParcela: meta.valorParcela, filha });
  }

  const soma = somarReais(afetadas.map((a) => a.valorParcela));
  if (soma !== dec(f.totalPrevisto)) return { motivo: `a auditoria soma ${reais(soma)} e o fechamento previa ${reais(dec(f.totalPrevisto))}` };
  return { afetadas };
}

/** A observação que a parcela transportada tinha antes: a de saldo (filha de um parcial) ou a de um transporte anterior. */
async function observacaoAnterior(p: Parcela, competencia: Date): Promise<string | null> {
  const anterior = somarMeses(competencia, -1);
  const jaVinhaTransportada = await prisma.auditEvento.findFirst({
    where: {
      entidadeTipo: ENTIDADES_AUDITORIA.DESCONTO_PARCELA,
      entidadeId: String(p.id),
      eventoTipo: EVENTOS_AUDITORIA.DESCONTO_PARCELA_TRANSPORTADA,
      metadata: { path: ["competencia"], equals: isoCompetencia(anterior) },
    },
  });
  if (jaVinhaTransportada) return `Transportada de ${mesAno(anterior)}: a nota do mês não deixou saldo para este desconto`;
  if (p.origemParcelaId == null) return null;
  const mae = await prisma.descontoParcela.findUnique({ where: { id: p.origemParcelaId } });
  return mae ? `Saldo da parcela ${mae.numero} (${mesAno(mae.competencia)}): a nota do mês não cobriu o desconto inteiro` : null;
}

async function reabrir(f: DescontoFechamento, afetadas: Afetada[], novaBase: number) {
  const observacoes = new Map<number, string | null>();
  for (const a of afetadas)
    if (a.evento === EVENTOS_AUDITORIA.DESCONTO_PARCELA_TRANSPORTADA) observacoes.set(a.parcela.id, await observacaoAnterior(a.parcela, f.competencia));
  const correlationId = randomUUID();

  await prisma.$transaction(async (tx) => {
    for (const a of afetadas) {
      const p = a.parcela;
      if (a.filha) await tx.descontoParcela.delete({ where: { id: a.filha.id } });
      const transportada = a.evento === EVENTOS_AUDITORIA.DESCONTO_PARCELA_TRANSPORTADA;
      await tx.descontoParcela.update({
        where: { id: p.id },
        data: {
          situacao: "pendente",
          valorDescontado: 0,
          ...(transportada ? { competencia: f.competencia, vencimento: vencimentoDa(f.competencia, p.processo.diaVencimento), observacao: observacoes.get(p.id) ?? null } : {}),
        },
      });
      await auditarDesconto(tx, {
        usuarioId: null,
        origem: "job",
        correlationId,
        entidadeTipo: ENTIDADES_AUDITORIA.DESCONTO_PARCELA,
        entidadeId: String(p.id),
        rotulo: `${rotuloDoProcesso(p.processo)} · parcela ${p.numero}`,
        evento: "DESCONTO_PARCELA_REABERTA",
        alteracoes: transportada
          ? { competencia: { de: isoCompetencia(p.competencia), para: isoCompetencia(f.competencia), rotulo: "Competência" } }
          : { situacao: { de: p.situacao, para: "pendente", rotulo: "Situação" }, valorDescontado: { de: dec(p.valorDescontado), para: 0, rotulo: "Valor descontado" } },
        metadata: {
          processoId: p.processoId,
          competencia: isoCompetencia(f.competencia),
          motivo: `Fechamento de ${mesAno(f.competencia)} refeito: contrato de valor fixo (nota gravada R$ ${reais(dec(f.valorNota))}, correta R$ ${reais(novaBase)})`,
          valorNotaAnterior: dec(f.valorNota),
          saldoRemovidoParcela: a.filha?.id ?? null,
        },
      });
    }
    for (const processoId of new Set(afetadas.map((a) => a.parcela.processoId))) await recalcularStatusDoProcesso(tx, processoId);
    await tx.descontoFechamento.delete({ where: { competencia_codemp_codfor: { competencia: f.competencia, codemp: f.codemp, codfor: f.codfor } } });
  });
}

async function main() {
  const [alvo, ...resto] = process.argv.slice(2);
  const m = /^([0-9]{4})-(0[1-9]|1[0-2])$/.exec(alvo ?? "");
  if (!m || resto.some((r) => r !== "--aplicar")) throw new Error("Uso: reprocessar-fechamentos-contrato-fixo.ts AAAA-MM [--aplicar]");
  const aplicar = resto.includes("--aplicar");
  const competencia = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));

  console.log(`Fechamentos de ${mesAno(competencia)} · ${aplicar ? "APLICANDO" : "SIMULAÇÃO (nada é gravado)"}`);
  const fechamentos = await prisma.descontoFechamento.findMany({ where: { competencia }, orderBy: [{ codemp: "asc" }, { codfor: "asc" }] });
  const total = { corrigir: 0, corretos: 0, pulados: 0 };

  for (const f of fechamentos) {
    const contrato = await valorHoraVigente(f.codemp, f.codfor);
    if (!contrato?.fixo) continue;
    const mes = await produtividadeDoMes(f.codemp, f.codfor, competencia.getUTCFullYear(), competencia.getUTCMonth() + 1, contrato);
    const novaBase = mes.totais.valorNota!;
    if (novaBase === dec(f.valorNota)) {
      total.corretos += 1;
      continue;
    }
    const consultor = await prisma.consultor.findFirst({ where: { codfor: f.codfor }, select: { nomcom: true, nomfor: true } });
    const t = mes.totais;
    console.log(`\n${consultor?.nomcom ?? consultor?.nomfor ?? "Fornecedor"} (codfor ${f.codfor})`);
    console.log(`  base: ${reais(dec(f.valorNota))} -> ${reais(novaBase)}  [fixo ${reais(contrato.fixo.valorMensal)} + deslocamento ${reais(t.valorDeslocamento ?? 0)} + férias ${reais(t.valorFerias)} + bonificação ${reais(t.valorBonificacao)}]`);

    const lidas = await parcelasDoFechamento(f);
    if ("motivo" in lidas) {
      total.pulados += 1;
      console.log(`  PULADO: ${lidas.motivo}`);
      continue;
    }
    const previstas = alocarNaCompetencia(
      novaBase,
      lidas.afetadas.map((a) => ({ id: a.parcela.id, processoId: a.parcela.processoId, numero: a.parcela.numero, vencimento: vencimentoDa(competencia, a.parcela.processo.diaVencimento), valor: a.valorParcela }))
    );
    for (const r of previstas) {
      const a = lidas.afetadas.find((x) => x.parcela.id === r.id)!;
      console.log(`  parcela ${r.id} (${rotuloDoProcesso(a.parcela.processo)} nº ${a.parcela.numero}, ${reais(a.valorParcela)}): ${a.evento.replace("DESCONTO_PARCELA_", "").toLowerCase()} -> ${r.acao}`);
    }
    total.corrigir += 1;
    if (!aplicar) continue;

    await reabrir(f, lidas.afetadas, novaBase);
    const desfecho = await fecharConsultor(competencia, f.codemp, f.codfor, f.origem as "job" | "manual", f.fechadoPorId);
    if (desfecho !== "fechado") throw new Error(`codfor ${f.codfor}: reaberto, mas o novo fechamento devolveu "${desfecho}" (as parcelas ficaram pendentes na competência)`);
    console.log("  refeito");
  }

  console.log(`\n${total.corrigir} ${aplicar ? "refeito(s)" : "a refazer"} · ${total.corretos} já correto(s) · ${total.pulados} pulado(s)`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
