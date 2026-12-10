import cron from "node-cron";
import { prisma } from "../db/prisma";
import { seniorx } from "./client";
import { executarJob } from "./execucao";
import { colaboradoresDoNome, juntarObjetivos, mapearObjetivo, mapearObjetivoDoFiltro, type ColaboradorSenior } from "./pdiMapeamento";

export const JOB_NAME = "seniorx-pdi-sync";
// Depois do de vagas (06:45). O PDI muda pouco ao longo do dia: 1x por dia + o botão "Sincronizar" da tela de administração.
export const CRON_EXPR = "55 6 * * *";

type Cliente = Pick<typeof seniorx, "listarObjetivosPdi" | "buscarColaboradorHcm" | "objetivosPdiDoColaborador" | "objetivosPdiPendentes">;
type Db = Pick<typeof prisma, "seniorxPdiObjetivo" | "seniorxPdiAcao">;

/**
 * Espelho do PDI (só leitura na Senior X; ver client.ts ROTAS_HCM_PERMITIDAS):
 *  1. filtro da manutenção = todos os objetivos da organização, só com o NOME do colaborador;
 *  2. para cada nome, a busca de colaborador do HCM dá o id e a matrícula ("registration"); homônimos entram todos;
 *  3. para cada colaborador, valids-manager + pending = objetivos com as ações.
 * Objetivo que só veio no filtro (cancelado, por exemplo) entra com o que o filtro traz. Se o FILTRO falhar, o job falha e nada é marcado como
 * removido; se só um colaborador falhar, os objetivos dele seguem pelo filtro e as ações gravadas antes ficam como estão. Nunca apaga.
 */
export async function executarPdi(cliente: Cliente = seniorx, db: Db = prisma, agora: () => Date = () => new Date()): Promise<string> {
  const inicio = agora();
  const t0 = Date.now();
  const filtro = (await cliente.listarObjetivosPdi()).filter((f: any) => typeof f?.id === "string" && f.id);

  const nomes = [...new Set(filtro.map((f: any) => String(f.employeeName ?? "").trim()).filter(Boolean))];
  const colaboradorDoObjetivo = new Map<string, ColaboradorSenior>();
  const detalhados = new Set<string>();
  let semCadastro = 0;
  let falhas = 0;
  let acoes = 0;

  for (const nome of nomes) {
    let colaboradores: ColaboradorSenior[];
    try {
      colaboradores = colaboradoresDoNome(nome, await cliente.buscarColaboradorHcm(nome));
    } catch {
      falhas++;
      continue;
    }
    if (colaboradores.length === 0) semCadastro++;
    for (const c of colaboradores) {
      let objetivos: any[];
      try {
        objetivos = juntarObjetivos(await cliente.objetivosPdiDoColaborador(c.employeeId), await cliente.objetivosPdiPendentes(c.employeeId));
      } catch {
        falhas++;
        continue;
      }
      for (const o of objetivos) {
        const { objetivo, acoes: linhas } = mapearObjetivo(o, c, inicio);
        const { id, ...resto } = objetivo;
        await db.seniorxPdiObjetivo.upsert({ where: { id }, create: objetivo, update: { ...resto, removidoEmSenior: null } });
        for (const a of linhas) {
          const { id: idAcao, ...restoAcao } = a;
          await db.seniorxPdiAcao.upsert({ where: { id: idAcao }, create: a, update: { ...restoAcao, removidoEmSenior: null } });
        }
        acoes += linhas.length;
        detalhados.add(id);
        colaboradorDoObjetivo.set(id, c);
      }
    }
  }

  // O que só o filtro trouxe: atualiza situação/descrição sem mexer no detalhe (prazo, %, ações) gravado antes.
  let soDoFiltro = 0;
  for (const f of filtro) {
    if (detalhados.has(f.id)) continue;
    const linha = mapearObjetivoDoFiltro(f, colaboradorDoObjetivo.get(f.id) ?? null, inicio);
    const { id, employeeId, numemp, tipcol, numcad, ...resto } = linha;
    await db.seniorxPdiObjetivo.upsert({ where: { id }, create: linha, update: { ...resto, removidoEmSenior: null } });
    soDoFiltro++;
  }

  // Filtro vazio é suspeito (sessão sem permissão): não marca nada.
  let removidos = 0;
  if (filtro.length > 0) {
    removidos = (await db.seniorxPdiObjetivo.updateMany({ where: { vistoEmSync: { lt: inicio }, removidoEmSenior: null }, data: { removidoEmSenior: inicio } })).count;
    // Ação some quando o objetivo dela veio completo nesta rodada e ela não estava lá.
    removidos += (
      await db.seniorxPdiAcao.updateMany({
        where: { objetivoId: { in: [...detalhados] }, vistoEmSync: { lt: inicio }, removidoEmSenior: null },
        data: { removidoEmSenior: inicio },
      })
    ).count;
  }

  const avisos = [semCadastro ? `${semCadastro} nome(s) sem cadastro idêntico no HCM` : "", falhas ? `${falhas} falha(s) de leitura` : ""].filter(Boolean).join(", ");
  return `${filtro.length} objetivos (${detalhados.size} com ações, ${soDoFiltro} só do filtro), ${acoes} ações, ${nomes.length} colaboradores, ${removidos} removidos${
    avisos ? `; ${avisos}` : ""
  } em ${((Date.now() - t0) / 1000).toFixed(1)}s`;
}

export async function runSeniorxPdiSync(): Promise<void> {
  await executarJob(JOB_NAME, "maintenance-of-pdi-filter + search-sumary + valids-manager/pending", () => executarPdi());
}

export function scheduleSeniorxPdiSync(): void {
  cron.schedule(CRON_EXPR, runSeniorxPdiSync, { timezone: "America/Sao_Paulo" });
}
