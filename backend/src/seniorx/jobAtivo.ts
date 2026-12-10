import { prisma } from "../db/prisma";

// Sem linha em seniorx_sync_config = ativo. Chamado no início de cada run*Sync, então vale tanto pro cron quanto pro disparo manual
// e pro "Sincronizar Todas" (mesmo papel de kyria/jobAtivo.ts).
export async function jobAtivo(jobName: string): Promise<boolean> {
  const config = await prisma.seniorxSyncConfig.findUnique({ where: { jobName } });
  return config?.ativo ?? true;
}
