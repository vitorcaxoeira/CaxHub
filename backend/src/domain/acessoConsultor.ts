// Quem perde o acesso ao CaxHub pelo ERP: o usuário associado a um consultor (mesmo e-mail na view USU_VBI00Cons) com a conta
// desabilitada (conhab = 0). Regras puras, testáveis sem Prisma nem rede; quem consulta é auth/acessoConsultor.ts.

export const MENSAGEM_ACESSO_DESABILITADO = "Seu acesso ao CaxHub foi desabilitado no ERP. Procure um administrador.";

// `linhas` = os cadastros de consultor daquele e-mail. Sem nenhum, a pessoa não é consultor e a regra não se aplica. Com mais de um
// (a mesma pessoa com 2 codusu), basta um habilitado. conhab nulo conta como não habilitado, como no filtro `conhab: 1` do resto do sistema.
export function consultorDesabilitado(linhas: { conhab: number | null }[]): boolean {
  return linhas.length > 0 && !linhas.some((l) => l.conhab === 1);
}

// Sem ORDER BY de propósito: o WAF da frente do Senior pode recusar WHERE junto com ORDER BY.
export function consultaDeAcesso(email: string): string {
  const literal = email.trim().toLowerCase().replace(/'/g, "''");
  return `SELECT codemp AS codemp, codusu AS codusu, conhab AS conhab FROM USU_VBI00Cons WHERE LOWER(email) = '${literal}'`;
}
