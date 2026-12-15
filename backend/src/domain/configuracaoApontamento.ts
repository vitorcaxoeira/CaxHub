import { prisma } from "../db/prisma";

// Chaves por consultor da Meta diária que liberam o apontamento além do padrão. Ligadas SÓ pelo
// admin (PUT /jornadas/:codemp/:codfor/configuracao-apontamento) e nunca no próprio registro.
// Sem linha na tabela = desligado, então a migration não semeia nada e ninguém muda ao subir.
//
//   permiteEditarProprios      o consultor mantém a própria sessão PENDENTE em Meus Apontamentos
//                              (PATCH /apontamentos/:id/sessao-pendente). Sessão já em RAT segue só do admin.
//   permiteExecucaoSimultanea  mais de uma atividade em execução e mesmo horário em propostas
//                              diferentes (domain/conflitoApontamento.ts e domain/execucaoAtividade.ts).

export interface ChavesApontamento {
  permiteEditarProprios: boolean;
  permiteExecucaoSimultanea: boolean;
}

export async function chavesDoConsultor(codemp: number, codfor: number): Promise<ChavesApontamento> {
  const config = await prisma.configuracaoApontamentoConsultor.findUnique({
    where: { codemp_codfor: { codemp, codfor } },
    select: { permiteEditarProprios: true, permiteExecucaoSimultanea: true },
  });
  return {
    permiteEditarProprios: config?.permiteEditarProprios ?? false,
    permiteExecucaoSimultanea: config?.permiteExecucaoSimultanea ?? false,
  };
}

export async function permiteExecucaoSimultanea(codemp: number, codfor: number): Promise<boolean> {
  return (await chavesDoConsultor(codemp, codfor)).permiteExecucaoSimultanea;
}

export async function permiteEditarProprios(codemp: number, codfor: number): Promise<boolean> {
  return (await chavesDoConsultor(codemp, codfor)).permiteEditarProprios;
}
