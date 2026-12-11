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
  const colaboradores: ColaboradorSenior[] = [];
  const porColaborador = new Map<string, { validos: any[]; pendentes: any[] }>();

  await rodarEtapas(estado, [
    {
      etapa: localizar,
      rodar: async () => {
        // A Senior identifica o colaborador pelo id interno; ele sai da busca por nome, filtrada pela matrícula (homônimo não entra).
        // Quem já veio no job noturno tem o id gravado: entra também, para a busca por nome não ser ponto único de falha.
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
        return { detalhe: falhaBusca ? `${quem} pelo PDI já gravado (a busca por nome falhou: ${falhaBusca})` : quem, linhas: colaboradores.length };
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
        const detalhados: string[] = [];
        let acoes = 0;
        for (const c of colaboradores) {
          const l = porColaborador.get(c.employeeId)!;
          for (const o of juntarObjetivos(l.validos, l.pendentes)) {
            const r = await gravarObjetivoCompleto(db, o, c, inicio);
            detalhados.push(r.id);
            acoes += r.acoes;
          }
        }
        const removidas = await marcarAcoesRemovidas(db, detalhados, inicio);
        return {
          detalhe: `${detalhados.length} objetivo(s) e ${acoes} ação(ões) gravados${removidas ? `; ${removidas} ação(ões) saíram da Senior X` : ""}`,
          linhas: detalhados.length + acoes,
        };
      },
    },
  ]);
}

// --- estado em memória, por pessoa (processo único, como sync/rdvConsultorSync.ts) ---

export type EstadoPdiPessoal = EstadoAtualizacaoBase;

const estados = new Map<string, EstadoPdiPessoal>();
const chaveTexto = (k: ChaveHcm) => `${k.numemp}:${k.tipcol}:${k.numcad}`;

export function etapasPdiPessoal() {
  return [
    novaEtapa("localizar", "Localizar você na Senior X", "employee/search-sumary"),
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

/** Dispara em segundo plano. Recusa se já está rodando para a pessoa ou se o job do PDI está desligado na administração. */
export async function dispararPdiPessoal(pessoa: PessoaPdi): Promise<EstadoPdiPessoal> {
  const k = chaveTexto(pessoa.chave);
  if (estados.get(k)?.rodando) throw new AtualizacaoPdiRecusada("A atualização do seu PDI já está em andamento.", 409);
  if (!(await jobAtivo(JOB_NAME))) throw new AtualizacaoPdiRecusada("A sincronização do PDI com a Senior X está desligada na administração.", 409);
  // Checado de novo depois do await: dois cliques ao mesmo tempo não disparam duas leituras.
  if (estados.get(k)?.rodando) throw new AtualizacaoPdiRecusada("A atualização do seu PDI já está em andamento.", 409);
  const estado = novoEstado<EstadoPdiPessoal>(etapasPdiPessoal(), {});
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
