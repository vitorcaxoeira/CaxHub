// Quem perde o acesso ao CaxHub pelo ERP: o usuário associado a um consultor (mesmo e-mail na view USU_VBI00Cons) com a conta
// desabilitada (conhab = 0). Regras puras, testáveis sem Prisma nem rede; quem consulta é auth/acessoConsultor.ts.

export const MENSAGEM_ACESSO_DESABILITADO = "Seu acesso ao CaxHub foi desabilitado no ERP. Procure um administrador.";

// `linhas` = os cadastros de consultor daquele e-mail. Sem nenhum, a pessoa não é consultor e a regra não se aplica. Com mais de um
// (a mesma pessoa com 2 codusu), basta um habilitado. conhab nulo conta como não habilitado, como no filtro `conhab: 1` do resto do sistema.
export function consultorDesabilitado(linhas: { conhab: number | null }[]): boolean {
  return linhas.length > 0 && !linhas.some((l) => l.conhab === 1);
}

export interface ResumoDoConsultor {
  /** codusu do cadastro que decide o acesso: o habilitado; sem nenhum, o de menor código. */
  codusu: number;
  /** A decisão do login, e não o campo cru de um cadastro: 1 = acesso liberado, 0 = desabilitado. */
  conhab: 0 | 1;
  /** Todos os codusu do e-mail (a mesma pessoa pode ter mais de um). */
  codusus: number[];
}

// O que a tela de Usuários mostra sobre o consultor associado. `null` = o usuário não é consultor.
export function resumoDoConsultor(linhas: { codusu: number; conhab: number | null }[]): ResumoDoConsultor | null {
  if (linhas.length === 0) return null;
  const ordenadas = [...linhas].sort((a, b) => a.codusu - b.codusu);
  return {
    codusu: (ordenadas.find((l) => l.conhab === 1) ?? ordenadas[0]).codusu,
    conhab: consultorDesabilitado(ordenadas) ? 0 : 1,
    codusus: ordenadas.map((l) => l.codusu),
  };
}

// Sem ORDER BY de propósito: o WAF da frente do Senior pode recusar WHERE junto com ORDER BY.
export function consultaDeAcesso(email: string): string {
  const literal = email.trim().toLowerCase().replace(/'/g, "''");
  return `SELECT codemp AS codemp, codusu AS codusu, conhab AS conhab FROM USU_VBI00Cons WHERE LOWER(email) = '${literal}'`;
}
