import { prisma } from "../db/prisma";
import { chaveColaborador } from "../domain/treinamento/vinculo";
import {
  executarEmSegundoPlano,
  falharEtapa,
  novaEtapa,
  novoEstado,
  pararAtualizacao,
  registrarFimDoLote,
  rodarEtapa,
  type EstadoAtualizacaoBase,
} from "../sync/atualizacaoEtapas";
import { seniorx } from "./client";
import { jobAtivo } from "./jobAtivo";
import { colaboradoresDoNome, normalizarNomePdi, type ColaboradorSenior } from "./pdiMapeamento";
import { gravarObjetivoDoFiltro, JOB_NAME, type Db } from "./pdiSync";
import { AtualizacaoPdiRecusada, DESLIGADO, gravarObjetivosLidos, localizarNaSenior, resumoGravado, type PessoaPdi } from "./pdiSyncColaborador";

// "Atualizar da Senior X" de PDIs da equipe (11/12/2026): o lote do cabeçalho, com o painel de etapas e o "Atualizar automaticamente".
// Só leitura na Senior X, as mesmas rotas do job noturno (pdiSync.ts):
//  1. o filtro da manutenção diz quem tem PDI na organização (só o nome);
//  2. uma etapa por pessoa: localizar + valids-manager + pending + gravar. Gestor: as pessoas do time que têm PDI (nome no filtro ou PDI já
//     gravado), localizadas pela matrícula. DHO/admin (todos): cada nome do filtro, com os homônimos de nome idêntico, como o job;
//  3. a situação dos objetivos que só o filtro traz (cancelados, por exemplo).
// Falha de uma pessoa não para as outras (a etapa fica com erro e o lote termina "com falha"). O Parar vale entre pessoas. Não marca objetivo
// como removido: isso fica com o job noturno.

type Cliente = Pick<typeof seniorx, "listarObjetivosPdi" | "buscarColaboradorHcm" | "objetivosPdiDoColaborador" | "objetivosPdiPendentes">;

export interface EscopoLote {
  todos: boolean;
  /** As pessoas do time (vazio quando `todos`). */
  pessoas: PessoaPdi[];
}

/** Quem entra no lote, depois de ler o filtro. Pura, para teste. */
export function unidadesDoLote(escopo: EscopoLote, filtro: any[], comPdiGravado: Set<string>): { nome: string; chave: PessoaPdi["chave"] | null }[] {
  if (escopo.todos) {
    const vistos = new Set<string>();
    const nomes: string[] = [];
    for (const f of filtro) {
      const nome = String(f?.employeeName ?? "").trim();
      const n = normalizarNomePdi(nome);
      if (n && !vistos.has(n)) {
        vistos.add(n);
        nomes.push(nome);
      }
    }
    return nomes.sort((a, b) => a.localeCompare(b, "pt-BR")).map((nome) => ({ nome, chave: null }));
  }
  const nomesNoFiltro = new Set(filtro.map((f) => normalizarNomePdi(f?.employeeName)).filter(Boolean));
  return escopo.pessoas
    .filter((p) => (p.nome && nomesNoFiltro.has(normalizarNomePdi(p.nome))) || comPdiGravado.has(chaveColaborador(p.chave)))
    .map((p) => ({ nome: p.nome?.trim() || chaveColaborador(p.chave), chave: p.chave }))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

export function etapasIniciaisDoLote() {
  return [novaEtapa("filtro", "Quem tem PDI na Senior X", "maintenance-of-pdi-filter"), novaEtapa("demais", "Situação dos demais objetivos", "maintenance-of-pdi-filter")];
}

export async function executarPdiDaEquipe(
  estado: EstadoAtualizacaoBase,
  escopo: EscopoLote,
  cliente: Cliente = seniorx,
  db: Db = prisma,
  agora: () => Date = () => new Date()
): Promise<void> {
  const [etFiltro, etDemais] = estado.etapas;
  const inicio = agora();
  let filtro: any[] = [];
  let unidades: ReturnType<typeof unidadesDoLote> = [];

  const leuFiltro = await rodarEtapa(estado, etFiltro, async () => {
    filtro = (await cliente.listarObjetivosPdi()).filter((f: any) => typeof f?.id === "string" && f.id);
    let comPdiGravado = new Set<string>();
    if (!escopo.todos && escopo.pessoas.length > 0) {
      const gravados = await db.seniorxPdiObjetivo.findMany({
        where: { OR: escopo.pessoas.map((p) => ({ ...p.chave })) },
        select: { numemp: true, tipcol: true, numcad: true },
        distinct: ["numemp", "tipcol", "numcad"],
      });
      comPdiGravado = new Set(gravados.filter((g) => g.numcad != null).map((g) => chaveColaborador({ numemp: g.numemp!, tipcol: g.tipcol!, numcad: g.numcad! })));
    }
    unidades = unidadesDoLote(escopo, filtro, comPdiGravado);
    const fora = escopo.todos ? 0 : escopo.pessoas.length - unidades.length;
    return {
      detalhe: `${filtro.length} objetivo(s) na organização; ${unidades.length} pessoa(s) ${escopo.todos ? "" : "do time "}com PDI${fora ? `, ${fora} sem PDI (ficam de fora)` : ""}`,
      linhas: unidades.length,
    };
  });
  if (!leuFiltro) {
    falharEtapa(estado, etFiltro);
    return;
  }

  const etapasPessoas = unidades.map((u, i) => novaEtapa(`pessoa-${i}`, u.nome, null));
  estado.etapas.splice(1, 0, ...etapasPessoas);

  const detalhados = new Set<string>();
  let falhas = 0;
  for (let i = 0; i < unidades.length; i++) {
    const u = unidades[i];
    const e = etapasPessoas[i];
    const ok = await rodarEtapa(estado, e, async () => {
      const colaboradores: ColaboradorSenior[] = u.chave
        ? (await localizarNaSenior(cliente, db, { chave: u.chave, nome: u.nome })).colaboradores
        : colaboradoresDoNome(u.nome, await cliente.buscarColaboradorHcm(u.nome));
      if (colaboradores.length === 0) throw new Error("Sem cadastro com o nome idêntico no HCM da Senior X.");
      const lidos = [];
      for (const c of colaboradores)
        lidos.push({ colaborador: c, validos: await cliente.objetivosPdiDoColaborador(c.employeeId), pendentes: await cliente.objetivosPdiPendentes(c.employeeId) });
      const r = await gravarObjetivosLidos(db, lidos, inicio);
      for (const id of r.ids) detalhados.add(id);
      return { detalhe: resumoGravado(r), linhas: r.objetivos + r.acoes };
    });
    if (!ok) {
      if (estado.parando) {
        falharEtapa(estado, e); // pulada a pedido: o resto fica "Interrompida a pedido", sem erro
        return;
      }
      falhas++;
    }
  }

  const nomesDoLote = new Set(unidades.map((u) => normalizarNomePdi(u.nome)));
  const leuDemais = await rodarEtapa(estado, etDemais, async () => {
    let n = 0;
    for (const f of filtro) {
      if (detalhados.has(f.id)) continue;
      if (!escopo.todos && !nomesDoLote.has(normalizarNomePdi(f.employeeName))) continue;
      await gravarObjetivoDoFiltro(db, f, null, inicio);
      n++;
    }
    return { detalhe: n ? `${n} objetivo(s) só com a situação do filtro (cancelados, por exemplo)` : "Nenhum", linhas: n };
  });
  if (!leuDemais && !estado.parando) falharEtapa(estado, etDemais);
  if (falhas && !estado.erro) estado.erro = `${falhas} de ${unidades.length} pessoa(s) com falha`;
}

// --- estado em memória, por escopo (processo único): "todos" (DHO/admin) ou o time de um gestor ---

const estados = new Map<string, EstadoAtualizacaoBase>();
/** Fim de cada lote concluído sem falha (o "atualizado às" do cabeçalho), por chave. Some num reinício: aí vale o job noturno. */
const concluidoEm = new Map<string, string>();

export const chaveDoLote = (todos: boolean, usuarioId: number) => (todos ? "pdi-equipe:todos" : `pdi-equipe:${usuarioId}`);

export async function dispararPdiDaEquipe(chave: string, escopo: EscopoLote): Promise<EstadoAtualizacaoBase> {
  const jaRodando = "A atualização dos PDIs da equipe já está em andamento.";
  if (estados.get(chave)?.rodando) throw new AtualizacaoPdiRecusada(jaRodando, 409);
  if (!(await jobAtivo(JOB_NAME))) throw new AtualizacaoPdiRecusada(DESLIGADO, 409);
  if (estados.get(chave)?.rodando) throw new AtualizacaoPdiRecusada(jaRodando, 409);
  const estado = novoEstado<EstadoAtualizacaoBase>(etapasIniciaisDoLote(), {});
  estados.set(chave, estado);
  executarEmSegundoPlano(
    estado,
    chave,
    () => executarPdiDaEquipe(estado, escopo),
    () => {
      registrarFimDoLote(chave, estado);
      if (!estado.erro && !estado.parando && estado.terminouEm) concluidoEm.set(chave, estado.terminouEm);
    }
  );
  return estado;
}

export function pararPdiDaEquipe(chave: string): boolean {
  return pararAtualizacao(estados.get(chave));
}

/** O mais recente entre o último lote concluído desta chave e o último job noturno com sucesso. */
export async function ultimaAtualizacaoDoLote(chave: string): Promise<string | null> {
  const log = await prisma.syncLog.findFirst({ where: { jobName: JOB_NAME, status: "success" }, orderBy: { runAt: "desc" }, select: { runAt: true } });
  const datas = [concluidoEm.get(chave), log?.runAt.toISOString()].filter((d): d is string => !!d);
  return datas.length ? datas.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
}

export async function statusPdiDaEquipe(chave: string) {
  return { estado: estados.get(chave) ?? null, ultimaAtualizacao: await ultimaAtualizacaoDoLote(chave) };
}
