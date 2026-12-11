import { prisma } from "../db/prisma";
import {
  executarEmSegundoPlano,
  novaEtapa,
  novoEstado,
  pararAtualizacao,
  rodarEtapas,
  type EstadoAtualizacaoBase,
} from "../sync/atualizacaoEtapas";
import { seniorx } from "./client";
import { jobAtivo } from "./jobAtivo";
import { colaboradoresDoNome, juntarObjetivos, type ChaveHcm, type ColaboradorSenior } from "./pdiMapeamento";
import { gravarObjetivoCompleto, JOB_NAME, marcarAcoesRemovidas, type Db } from "./pdiSync";

// "Atualizar da Senior X" do Meu PDI (11/12/2026): o mesmo espelho do job noturno (pdiSync.ts), só da pessoa logada, com o painel de etapas
// (sync/atualizacaoEtapas.ts + components/ui/ProgressoEtapas). Só leitura na Senior X: busca de colaborador, valids-manager e pending.
// Não marca OBJETIVO como removido (isso pede o filtro da organização inteira, que só o job lê); marca só as ações que sumiram de um
// objetivo que veio completo, como o job.

type Cliente = Pick<typeof seniorx, "buscarColaboradorHcm" | "objetivosPdiDoColaborador" | "objetivosPdiPendentes">;

export interface PessoaPdi {
  chave: ChaveHcm;
  /** nomfun do HCM; sem ele só valem os ids já gravados pelo job noturno. */
  nome: string | null;
}

const mesmaChave = (a: ChaveHcm | null, b: ChaveHcm) => a != null && a.numemp === b.numemp && a.tipcol === b.tipcol && a.numcad === b.numcad;

/**
 * Os cadastros da pessoa na Senior X: a Senior identifica o colaborador pelo id interno, que sai da busca por nome filtrada pela matrícula
 * (homônimo não entra). Quem já veio no job noturno tem o id gravado: entra também, para a busca por nome não ser ponto único de falha.
 */
export async function localizarNaSenior(cliente: Pick<Cliente, "buscarColaboradorHcm">, db: Db, pessoa: PessoaPdi): Promise<{ colaboradores: ColaboradorSenior[]; detalhe: string }> {
  const colaboradores: ColaboradorSenior[] = [];
  const gravados = await db.seniorxPdiObjetivo.findMany({ where: { ...pessoa.chave }, select: { employeeId: true }, distinct: ["employeeId"] });
  let falhaBusca: string | null = null;
  const nome = pessoa.nome?.trim() || null;
  try {
    if (nome) for (const c of colaboradoresDoNome(nome, await cliente.buscarColaboradorHcm(nome))) if (mesmaChave(c.chave, pessoa.chave)) colaboradores.push(c);
  } catch (erro) {
    if (gravados.length === 0) throw erro;
    falhaBusca = erro instanceof Error ? erro.message : String(erro);
  }
  for (const g of gravados)
    if (!colaboradores.some((c) => c.employeeId === g.employeeId)) colaboradores.push({ employeeId: g.employeeId, nome: nome ?? "", chave: pessoa.chave });
  if (colaboradores.length === 0)
    throw new Error(`Não encontramos "${nome ?? "(sem nome no HCM)"}" com a matrícula ${pessoa.chave.numemp}/${pessoa.chave.tipcol}/${pessoa.chave.numcad} na Senior X.`);
  const quem = colaboradores.length === 1 ? "Cadastro encontrado" : `${colaboradores.length} cadastros encontrados`;
  return { colaboradores, detalhe: falhaBusca ? `${quem} pelo PDI já gravado (a busca por nome falhou: ${falhaBusca})` : quem };
}

/** Grava os objetivos lidos (valids-manager + pending) de cada cadastro e marca as ações que sumiram dos objetivos que vieram completos. */
export async function gravarObjetivosLidos(
  db: Db,
  lidos: { colaborador: ColaboradorSenior; validos: any[]; pendentes: any[] }[],
  inicio: Date
): Promise<{ objetivos: number; acoes: number; removidas: number; ids: string[] }> {
  const detalhados: string[] = [];
  let acoes = 0;
  for (const l of lidos)
    for (const o of juntarObjetivos(l.validos, l.pendentes)) {
      const r = await gravarObjetivoCompleto(db, o, l.colaborador, inicio);
      detalhados.push(r.id);
      acoes += r.acoes;
    }
  return { objetivos: detalhados.length, acoes, removidas: await marcarAcoesRemovidas(db, detalhados, inicio), ids: detalhados };
}

/** As etapas da atualização de uma pessoa. Rodam em ordem; falha ou Parar encerra as seguintes. */
export async function executarPdiDoColaborador(
  estado: EstadoAtualizacaoBase,
  pessoa: PessoaPdi,
  cliente: Cliente = seniorx,
  db: Db = prisma,
  agora: () => Date = () => new Date()
): Promise<void> {
  const [localizar, validos, pendentes, gravar] = estado.etapas;
  const inicio = agora();
  let colaboradores: ColaboradorSenior[] = [];
  const porColaborador = new Map<string, { validos: any[]; pendentes: any[] }>();

  await rodarEtapas(estado, [
    {
      etapa: localizar,
      rodar: async () => {
        const r = await localizarNaSenior(cliente, db, pessoa);
        colaboradores = r.colaboradores;
        return { detalhe: r.detalhe, linhas: colaboradores.length };
      },
    },
    {
      etapa: validos,
      rodar: async () => {
        let n = 0;
        for (const c of colaboradores) {
          const lista = await cliente.objetivosPdiDoColaborador(c.employeeId);
          porColaborador.set(c.employeeId, { validos: lista, pendentes: [] });
          n += lista.length;
        }
        return { detalhe: `${n} objetivo(s)`, linhas: n };
      },
    },
    {
      etapa: pendentes,
      rodar: async () => {
        let n = 0;
        for (const c of colaboradores) {
          const lista = await cliente.objetivosPdiPendentes(c.employeeId);
          porColaborador.get(c.employeeId)!.pendentes = lista;
          n += lista.length;
        }
        return { detalhe: `${n} objetivo(s)`, linhas: n };
      },
    },
    {
      etapa: gravar,
      rodar: async () => {
        const r = await gravarObjetivosLidos(db, colaboradores.map((c) => ({ colaborador: c, ...porColaborador.get(c.employeeId)! })), inicio);
        return { detalhe: resumoGravado(r), linhas: r.objetivos + r.acoes };
      },
    },
  ]);
}

export const resumoGravado = (r: { objetivos: number; acoes: number; removidas: number }) =>
  `${r.objetivos} objetivo(s) e ${r.acoes} ação(ões) gravados${r.removidas ? `; ${r.removidas} ação(ões) saíram da Senior X` : ""}`;

// --- estado em memória, por pessoa (processo único, como sync/rdvConsultorSync.ts) ---

export type EstadoPdiPessoal = EstadoAtualizacaoBase;

const estados = new Map<string, EstadoPdiPessoal>();
const chaveTexto = (k: ChaveHcm) => `${k.numemp}:${k.tipcol}:${k.numcad}`;

/** `propria`: o Meu PDI ("Localizar você"); senão o gestor atualizando uma pessoa da equipe. */
export function etapasPdiPessoal(propria = true) {
  return [
    novaEtapa("localizar", propria ? "Localizar você na Senior X" : "Localizar na Senior X", "employee/search-sumary"),
    novaEtapa("validos", "Objetivos e ações", "valids-manager"),
    novaEtapa("pendentes", "Objetivos pendentes", "pending"),
    novaEtapa("gravar", "Gravar no CaxHub", null),
  ];
}

export class AtualizacaoPdiRecusada extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
  }
}

export const DESLIGADO = "A sincronização do PDI com a Senior X está desligada na administração.";

/**
 * Dispara em segundo plano. Recusa se já está rodando para a pessoa (pelo Meu PDI dela ou pelo gestor: a trava é da pessoa) ou se o job do
 * PDI está desligado na administração.
 */
export async function dispararPdiPessoal(pessoa: PessoaPdi, propria = true): Promise<EstadoPdiPessoal> {
  const k = chaveTexto(pessoa.chave);
  const jaRodando = propria ? "A atualização do seu PDI já está em andamento." : "A atualização do PDI desta pessoa já está em andamento.";
  if (estados.get(k)?.rodando) throw new AtualizacaoPdiRecusada(jaRodando, 409);
  if (!(await jobAtivo(JOB_NAME))) throw new AtualizacaoPdiRecusada(DESLIGADO, 409);
  // Checado de novo depois do await: dois cliques ao mesmo tempo não disparam duas leituras.
  if (estados.get(k)?.rodando) throw new AtualizacaoPdiRecusada(jaRodando, 409);
  const estado = novoEstado<EstadoPdiPessoal>(etapasPdiPessoal(propria), {});
  estados.set(k, estado);
  executarEmSegundoPlano(estado, `pdi-pessoal ${k}`, () => executarPdiDoColaborador(estado, pessoa));
  return estado;
}

export function pararPdiPessoal(chave: ChaveHcm): boolean {
  return pararAtualizacao(estados.get(chaveTexto(chave)));
}

/** O que a tela acompanha: o estado da última atualização (ou null) e quando o PDI da pessoa foi confirmado na Senior X pela última vez. */
export async function statusPdiPessoal(chave: ChaveHcm): Promise<{ estado: EstadoPdiPessoal | null; ultimaAtualizacao: string | null }> {
  // visto_em_sync é carimbado em todo upsert, do job noturno ou deste botão.
  const agg = await prisma.seniorxPdiObjetivo.aggregate({ where: { ...chave }, _max: { vistoEmSync: true } });
  return { estado: estados.get(chaveTexto(chave)) ?? null, ultimaAtualizacao: agg._max.vistoEmSync?.toISOString() ?? null };
}
