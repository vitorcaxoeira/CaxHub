import { prisma } from "../db/prisma";
import { runSqlViaSoap } from "../soap/client";
import { consultaDeAcesso, consultorDesabilitado } from "../domain/acessoConsultor";

// Com o ERP fora do ar, este é o tempo a mais que o login de um consultor espera.
const PRAZO_ERP_NO_LOGIN_MS = 5_000;

type LinhaDoErp = { codemp?: unknown; codusu?: unknown; conhab?: unknown };

const numeroOuNulo = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// Mesmo critério de associação de resolverContextoConsultor (e-mail, sem diferenciar maiúsculas). A conferência exata em memória
// existe porque o "insensitive" vira ILIKE, e aqui um casamento a mais decidiria o acesso de outra pessoa.
const chaveDoEmail = (email: string) => email.trim().toLowerCase();
const CAMPOS = { codemp: true, codusu: true, conhab: true, email: true } as const;

async function consultoresDoEmail(email: string) {
  const alvo = chaveDoEmail(email);
  const linhas = await prisma.consultor.findMany({
    where: { email: { equals: email.trim(), mode: "insensitive" }, removidoEmSenior: null },
    select: CAMPOS,
  });
  return linhas.filter((l) => l.email?.toLowerCase() === alvo);
}

/** A mesma associação para uma lista de usuários (tela de Usuários), com uma consulta só. A chave da resposta é o e-mail recebido. */
export async function consultoresPorEmail(emails: string[]) {
  const linhas = await prisma.consultor.findMany({ where: { email: { not: null }, removidoEmSenior: null }, select: CAMPOS });
  const porChave = new Map<string, typeof linhas>();
  for (const l of linhas) {
    const chave = l.email!.toLowerCase();
    porChave.set(chave, [...(porChave.get(chave) ?? []), l]);
  }
  return new Map(emails.map((e) => [e, porChave.get(chaveDoEmail(e)) ?? []]));
}

/** Decide só pela tabela local (o último conhab conhecido). Usada a cada requisição, via statusUsuario. */
export async function consultorDesabilitadoLocal(email: string): Promise<boolean> {
  return consultorDesabilitado(await consultoresDoEmail(email));
}

/**
 * Decide na entrada (login, convite, app desktop), perguntando ao ERP. Falha de comunicação NUNCA barra por si só: vale o último
 * conhab conhecido, e a sincronização de consultores (a cada 15 min) corrige assim que o ERP voltar. Quem não é consultor nem consulta.
 * `true` = acesso desabilitado.
 */
export async function consultorDesabilitadoNoLogin(email: string): Promise<boolean> {
  const locais = await consultoresDoEmail(email);
  if (locais.length === 0) return false;

  let doErp: LinhaDoErp[];
  try {
    doErp = (await runSqlViaSoap(consultaDeAcesso(email), { timeoutMs: PRAZO_ERP_NO_LOGIN_MS })) as LinhaDoErp[];
  } catch (error) {
    console.warn("[acesso-consultor] ERP indisponível no login, vale o último conhab local:", error instanceof Error ? error.message : error);
    return consultorDesabilitado(locais);
  }
  // Sem linha não é "conhab = 0": fica o que a base local sabe, o mesmo que as requisições seguintes vão usar.
  if (doErp.length === 0) return consultorDesabilitado(locais);

  const linhas = doErp.map((l) => ({ codemp: numeroOuNulo(l.codemp), codusu: numeroOuNulo(l.codusu), conhab: numeroOuNulo(l.conhab) }));
  // Grava o que o ERP respondeu: sem isto, quem foi reabilitado entraria e cairia na primeira requisição, até a próxima sincronização.
  try {
    for (const l of linhas) {
      if (l.codemp == null || l.codusu == null) continue;
      await prisma.consultor.updateMany({ where: { codemp: l.codemp, codusu: l.codusu }, data: { conhab: l.conhab } });
    }
  } catch (error) {
    console.warn("[acesso-consultor] não gravou o conhab recebido do ERP:", error instanceof Error ? error.message : error);
  }
  return consultorDesabilitado(linhas);
}
