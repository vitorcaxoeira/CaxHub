import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { categoriaNaoIgnoradaSql } from "../hcmCategoriasIgnoradas";
import { normalizarNome } from "../vinculoConsultor";
import {
  assinaturaDaTrilha,
  emissaoPeloNome,
  porEquivalencia,
  RelatorioSenior,
  TrilhaDoAluno,
  ultimaTentativa,
  validadeDaTrilha,
} from "./relatorioSenior";
import { chaveColaborador, ColaboradorCandidato, lerChaveColaborador, sugerirColaboradorDoAluno } from "./vinculo";

// Importação do relatório da Universidade Corporativa (Treinamento › Importar). Dois passos com a MESMA função:
//  - simular: devolve o plano (novas/alteradas/inalteradas/marcadas como removidas, vínculo de cada aluno com o HCM) sem gravar;
//  - gravar: aplica numa transação. Reimportar o mesmo arquivo = zero alterações (assinatura por trilha do aluno).
// Nunca apaga: trilha de um aluno do relatório que não veio mais fica `removidaNoRelatorio`. Aluno que não veio no relatório NÃO é mexido
// (o DHO pode exportar só uma parte): só vira aviso.
// Vínculo com o HCM: o já gravado vale; aluno sem vínculo recebe a sugestão (vinculo.ts); o DHO pode escolher/trocar na prévia
// (`vinculos`: nome normalizado → "numemp:tipcol:numcad" ou "" para deixar sem vínculo).

export type SituacaoVinculo = "vinculado" | "sugerido" | "escolhido" | "sem_vinculo";

export interface AlunoDoPlano {
  nome: string;
  chave: string; // nome normalizado
  trilhas: number;
  certificadas: number;
  vinculo: SituacaoVinculo;
  colaborador: { chave: string; nome: string | null; demitido: boolean } | null;
  confianca: "alta" | "media" | null;
  motivo: string | null;
  novas: number;
  alteradas: number;
  removidas: number;
}

export interface PlanoDeImportacao {
  arquivo: string;
  unidade: string | null;
  emitidoEm: string | null;
  alunos: AlunoDoPlano[];
  contagens: { alunos: number; certificacoes: number; novas: number; alteradas: number; inalteradas: number; removidas: number; semVinculo: number };
  avisos: string[];
  /** Colaboradores do HCM para o seletor de vínculo da prévia (`ignorado`: categoria eSocial ignorada; aparece marcado, não escondido). */
  colaboradores: { chave: string; nome: string; demitido: boolean; ignorado: boolean }[];
}

export class ImportacaoInvalida extends Error {}

interface CertificacaoGravada {
  id: number;
  trilha: string; // nome normalizado
  assinatura: string;
  removidaNoRelatorio: boolean;
}

type Candidato = ColaboradorCandidato & { ignorado: boolean };

// Categoria eSocial ignorada (Pessoas › Configurações): como no Vínculo de Consultores, a pessoa aparece marcada no seletor, mas nunca é
// sugerida sozinha.
async function carregarColaboradores(): Promise<Candidato[]> {
  return prisma.$queryRaw<Candidato[]>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun, c.sitafa, NOT ${categoriaNaoIgnoradaSql("c")} AS ignorado
    FROM hcm_colaboradores c WHERE c.removido_em_senior IS NULL ORDER BY c.nomfun`);
}

function decidirVinculo(
  nome: string,
  gravado: { numemp: number | null; tipcol: number | null; numcad: number | null } | undefined,
  escolhido: string | undefined,
  colaboradores: Candidato[],
  porChave: Map<string, Candidato>
): Pick<AlunoDoPlano, "vinculo" | "colaborador" | "confianca" | "motivo"> {
  const dto = (c: ColaboradorCandidato) => ({ chave: chaveColaborador(c), nome: c.nomfun, demitido: c.sitafa === 7 });
  if (escolhido !== undefined) {
    if (escolhido === "") return { vinculo: "sem_vinculo", colaborador: null, confianca: null, motivo: "deixado sem vínculo na prévia" };
    const k = lerChaveColaborador(escolhido);
    const c = k ? porChave.get(chaveColaborador(k)) : undefined;
    if (!c) throw new ImportacaoInvalida(`Colaborador escolhido para "${nome}" não existe no HCM.`);
    return { vinculo: "escolhido", colaborador: dto(c), confianca: null, motivo: "escolhido na prévia" };
  }
  if (gravado?.numemp != null && gravado.tipcol != null && gravado.numcad != null) {
    const c = porChave.get(chaveColaborador({ numemp: gravado.numemp, tipcol: gravado.tipcol, numcad: gravado.numcad }));
    return {
      vinculo: "vinculado",
      colaborador: c ? dto(c) : { chave: `${gravado.numemp}:${gravado.tipcol}:${gravado.numcad}`, nome: null, demitido: false },
      confianca: null,
      motivo: "vínculo já gravado",
    };
  }
  const s = sugerirColaboradorDoAluno(nome, colaboradores.filter((c) => !c.ignorado));
  if (!s) return { vinculo: "sem_vinculo", colaborador: null, confianca: null, motivo: "nenhum colaborador do HCM com nome parecido (ou mais de um)" };
  return { vinculo: "sugerido", colaborador: dto(s.item), confianca: s.confianca, motivo: s.motivo };
}

/** Monta o plano e, com `gravar`, aplica. `vinculos`: escolhas da prévia (chave do aluno → colaborador ou ""). */
export async function importarRelatorio(
  rel: RelatorioSenior,
  opcoes: { arquivo: string; gravar: boolean; vinculos?: Record<string, string>; usuarioId: number }
): Promise<PlanoDeImportacao & { importacaoId?: number }> {
  const colaboradores = await carregarColaboradores();
  const porChave = new Map(colaboradores.map((c) => [chaveColaborador(c), c]));
  const alunosGravados = await prisma.treinamentoAluno.findMany({ select: { id: true, nomeNormalizado: true, numemp: true, tipcol: true, numcad: true } });
  const alunoPorChave = new Map(alunosGravados.map((a) => [a.nomeNormalizado, a]));
  const certs = await prisma.$queryRaw<(CertificacaoGravada & { alunoId: number })[]>(Prisma.sql`
    SELECT c.id, c.aluno_id AS "alunoId", t.nome_normalizado AS trilha, c.assinatura, c.removida_no_relatorio AS "removidaNoRelatorio"
    FROM treinamento_certificacoes c JOIN treinamento_trilhas t ON t.id = c.trilha_id`);
  const certsPorAluno = new Map<number, CertificacaoGravada[]>();
  for (const c of certs) certsPorAluno.set(c.alunoId, [...(certsPorAluno.get(c.alunoId) ?? []), c]);

  const avisos = [...rel.avisos];
  const alunosPlano: AlunoDoPlano[] = [];
  const contagens = { alunos: rel.alunos.length, certificacoes: 0, novas: 0, alteradas: 0, inalteradas: 0, removidas: 0, semVinculo: 0 };

  for (const a of rel.alunos) {
    const chave = normalizarNome(a.nome);
    const gravado = alunoPorChave.get(chave);
    const v = decidirVinculo(a.nome, gravado, opcoes.vinculos?.[chave], colaboradores, porChave);
    const existentes = new Map((gravado ? certsPorAluno.get(gravado.id) ?? [] : []).map((c) => [c.trilha, c]));
    const vistas = new Set<string>();
    let novas = 0;
    let alteradas = 0;
    for (const t of a.trilhas) {
      const k = normalizarNome(t.trilha);
      if (vistas.has(k)) {
        avisos.push(`"${a.nome}" tem a trilha "${t.trilha}" duas vezes no relatório: vale a última.`);
      }
      vistas.add(k);
      const e = existentes.get(k);
      if (!e) novas++;
      else if (e.assinatura !== assinaturaDaTrilha(t) || e.removidaNoRelatorio) alteradas++;
    }
    const removidas = [...existentes.values()].filter((c) => !c.removidaNoRelatorio && !vistas.has(c.trilha)).length;
    contagens.certificacoes += vistas.size;
    contagens.novas += novas;
    contagens.alteradas += alteradas;
    contagens.inalteradas += vistas.size - novas - alteradas;
    contagens.removidas += removidas;
    if (v.vinculo === "sem_vinculo") contagens.semVinculo++;
    alunosPlano.push({ nome: a.nome, chave, trilhas: a.trilhas.length, certificadas: a.trilhas.filter((t) => t.certificado).length, ...v, novas, alteradas, removidas });
  }

  const noRelatorio = new Set(alunosPlano.map((a) => a.chave));
  const ausentes = alunosGravados.filter((a) => !noRelatorio.has(a.nomeNormalizado));
  if (ausentes.length) avisos.push(`${ausentes.length} aluno(s) de importações anteriores não vieram neste relatório e ficam como estavam.`);

  const emitido = emissaoPeloNome(opcoes.arquivo);
  const plano: PlanoDeImportacao = {
    arquivo: opcoes.arquivo,
    unidade: rel.unidade,
    emitidoEm: emitido?.toISOString() ?? null,
    alunos: alunosPlano,
    contagens,
    avisos,
    colaboradores: colaboradores.map((c) => ({ chave: chaveColaborador(c), nome: c.nomfun ?? `#${c.numcad}`, demitido: c.sitafa === 7, ignorado: c.ignorado })),
  };
  if (!opcoes.gravar) return plano;

  const importacaoId = await prisma.$transaction(
    async (tx) => {
      const imp = await tx.treinamentoImportacao.create({
        data: {
          arquivo: opcoes.arquivo.slice(0, 255),
          unidade: rel.unidade?.slice(0, 500) ?? null,
          emitidoEm: emitido,
          importadoPor: opcoes.usuarioId,
          alunos: contagens.alunos,
          certificacoes: contagens.certificacoes,
          novas: contagens.novas,
          alteradas: contagens.alteradas,
          inalteradas: contagens.inalteradas,
          removidas: contagens.removidas,
          avisos: avisos.length ? avisos : Prisma.JsonNull,
        },
      });

      const trilhaIds = new Map<string, number>();
      for (const nome of new Set(rel.alunos.flatMap((a) => a.trilhas.map((t) => t.trilha)))) {
        const k = normalizarNome(nome);
        if (trilhaIds.has(k)) continue;
        const t = await tx.treinamentoTrilha.upsert({ where: { nomeNormalizado: k }, update: {}, create: { nome, nomeNormalizado: k } });
        trilhaIds.set(k, t.id);
      }

      for (const [i, a] of rel.alunos.entries()) {
        const p = alunosPlano[i];
        const k = p.colaborador ? lerChaveColaborador(p.colaborador.chave) : null;
        // Grava o vínculo quando é novo (sugerido/escolhido) ou foi tirado na prévia; o já gravado não muda.
        const mudaVinculo = p.vinculo === "sugerido" || p.vinculo === "escolhido" || (p.vinculo === "sem_vinculo" && opcoes.vinculos?.[p.chave] === "");
        const dadosVinculo = mudaVinculo
          ? {
              numemp: k?.numemp ?? null,
              tipcol: k?.tipcol ?? null,
              numcad: k?.numcad ?? null,
              vinculoOrigem: k ? (p.vinculo === "escolhido" ? "manual" : "automatico") : null,
              vinculadoEm: k ? new Date() : null,
              vinculadoPor: k ? opcoes.usuarioId : null,
            }
          : {};
        const aluno = await tx.treinamentoAluno.upsert({
          where: { nomeNormalizado: p.chave },
          update: dadosVinculo,
          create: { nome: a.nome, nomeNormalizado: p.chave, ...dadosVinculo },
        });

        const existentes = new Map((certsPorAluno.get(aluno.id) ?? []).map((c) => [c.trilha, c]));
        const ultimaPorTrilha = new Map<string, TrilhaDoAluno>();
        for (const t of a.trilhas) ultimaPorTrilha.set(normalizarNome(t.trilha), t);
        for (const [kt, t] of ultimaPorTrilha) {
          const assinatura = assinaturaDaTrilha(t);
          const e = existentes.get(kt);
          if (e && e.assinatura === assinatura && !e.removidaNoRelatorio) continue;
          const campos = {
            certificado: t.certificado,
            aproveitamento: t.aproveitamento,
            forma: t.forma,
            validadeTrilha: dia(t.validadeTrilha),
            validade: dia(validadeDaTrilha(t)),
            equivalencia: porEquivalencia(t),
            ultimaTentativaEm: dia(ultimaTentativa(t)),
            assinatura,
            removidaNoRelatorio: false,
            importacaoId: imp.id,
          };
          const recursos = {
            create: t.recursos.map((r, ordem) => ({
              ordem,
              nome: r.nome.slice(0, 255),
              tipo: r.tipo,
              nota: r.nota,
              situacao: r.situacao,
              validade: dia(r.validade),
              tentativas: {
                create: r.tentativas.map((x, o) => ({ ordem: o, numero: x.numero, nota: x.nota, situacao: x.situacao, realizadaEm: dia(x.realizadaEm), validade: dia(x.validade) })),
              },
            })),
          };
          if (e) {
            await tx.treinamentoRecurso.deleteMany({ where: { certificacaoId: e.id } });
            await tx.treinamentoCertificacao.update({ where: { id: e.id }, data: { ...campos, recursos } });
          } else {
            await tx.treinamentoCertificacao.create({ data: { alunoId: aluno.id, trilhaId: trilhaIds.get(kt)!, ...campos, recursos } });
          }
        }
        const sumiram = [...existentes.values()].filter((c) => !c.removidaNoRelatorio && !ultimaPorTrilha.has(c.trilha)).map((c) => c.id);
        if (sumiram.length) await tx.treinamentoCertificacao.updateMany({ where: { id: { in: sumiram } }, data: { removidaNoRelatorio: true, importacaoId: imp.id } });
      }
      return imp.id;
    },
    { timeout: 120_000, maxWait: 10_000 }
  );
  return { ...plano, importacaoId };
}

const dia = (s: string | null) => (s ? new Date(`${s}T00:00:00.000Z`) : null);
