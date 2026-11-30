import { prisma } from "../db/prisma";
import { consultorDesabilitadoLocal } from "./acessoConsultor";

// Status do usuário consultado a cada requisição autenticada (requireAuth) pra que inativar
// derrube a sessão NA HORA — o JWT sozinho não sabe: vale por até 8h e ainda se renova sozinho
// enquanto a pessoa usa o app (talvezRenovar). Cache curto pra não virar uma consulta ao banco
// por requisição; inativar/reativar limpa a entrada na hora (processo único do backend), então
// o TTL só importa se um dia houver mais de um processo.
//
// O mesmo vale para o consultor desabilitado no ERP (conhab = 0): aqui se lê só a tabela local, que a
// sincronização de consultores atualiza a cada 15 min, então funciona mesmo com o ERP fora do ar.
export type MotivoBloqueio = "inativo" | "consultor_desabilitado";

const TTL_MS = 30_000;
const cache = new Map<number, { motivo: MotivoBloqueio | null; expiraEm: number }>();

export async function motivoDoBloqueio(userId: number): Promise<MotivoBloqueio | null> {
  const agora = Date.now();
  const emCache = cache.get(userId);
  if (emCache && emCache.expiraEm > agora) return emCache.motivo;

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { status: true, email: true } });
  // Usuário inexistente (ex.: excluído) segue o comportamento de sempre.
  const motivo: MotivoBloqueio | null =
    user?.status === "inativo"
      ? "inativo"
      : user && (await consultorDesabilitadoLocal(user.email))
        ? "consultor_desabilitado"
        : null;
  cache.set(userId, { motivo, expiraEm: agora + TTL_MS });
  return motivo;
}

export function invalidarStatusUsuario(userId: number): void {
  cache.delete(userId);
}
