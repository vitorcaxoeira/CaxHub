// Domínio "USU_SitPro" do Senior (situação da proposta).
export const SITPRO_LABELS: Record<number, string> = {
  1: "Abertura",
  2: "Comercial",
  3: "Enviada p/ Cliente",
  4: "Aprovada",
  5: "Rejeitada",
  6: "Cancelada",
  7: "Em Execução",
  8: "Executada",
  // 9 era "Levantamento Interno" no CaxHub; o Vitor confirmou em 16/11/2026 que é DECLINADA (ação Declinar da Gestão Propostas). Nenhuma proposta tinha 9 no espelho.
  9: "Declinada",
};
export const SITPRO_ORDER = [1, 2, 3, 4, 7, 9, 8, 5, 6];

// "Pipeline em aberto" = ainda não decidida (nem aprovada, nem perdida) e ainda não virou projeto. Declinada (9) é decisão tomada: fora do pipeline (16/11/2026).
export const SITPRO_ABERTA = [1, 2, 3];

// Conjuntos de negócio dos indicadores comerciais novos — "em decisão" aqui EXCLUI
// os mesmos 1, 2, 3 (antes de 16/11/2026 a SITPRO_ABERTA também levava o 9, que deixou de ser "Levantamento Interno").
export const SITPRO_EM_DECISAO = [1, 2, 3];
// Ganhas = mesmo conjunto já usado pelo KPI de conversão existente. sitpro=4 (Aprovada)
// sozinho é um estado transitório (a proposta sai dele assim que a execução começa),
// então contar só ele subestima a conversão em ordens de grandeza (testado com dado
// real: 60 vs 3.299 propostas) — sempre usar os 3 juntos.
export const SITPRO_GANHAS = [4, 7, 8];

// Situações de proposta cuja atividade aparece em Gestão de Projetos. Recorte de negócio
// definido pelo usuário, NÃO derivado dos conjuntos acima — vale pra todas as visões
// (quadro, lista, calendário, timeline) e também pros KPIs e indicadores, que saem da
// mesma base; um KPI contando atividade que o quadro não mostra estaria errado.
//
// 4=Aprovada e 7=Em Execução: a proposta já foi ganha e o trabalho ainda está de pé.
// 8=Executada fica de fora de propósito — projeto encerrado sai do quadro.
export const SITPRO_ATIVIDADES_VISIVEIS = [4, 7];
export const SITPRO_PERDIDAS = [5, 6, 9];
export const SITPRO_DECIDIDAS = [4, 5, 6, 7, 8, 9];

// Só propostas Aprovada ou Em Execução podem ter horas alocadas pra consultores —
// usado pela área de Alocação (backend/src/routes/alocacao.ts).
export const SITPRO_ALOCAVEL = [4, 7];

// Tela Gestão Propostas (09/11/2026): "Finalizar" leva a proposta para Executada (8) e só parte de Em Execução (7); "Em Execução" volta de
// Executada (8) para 7. O domínio USU_SitPro não tem "Finalizada": o estado terminal é 8 = Executada. As 59 propostas Aprovadas (4) não podem
// ser finalizadas por esta tela (decisão do Vitor): para finalizar uma, ela precisa antes estar Em Execução.
export const SITPRO_APROVADA = 4;
export const SITPRO_REJEITADA = 5;
export const SITPRO_CANCELADA = 6;
export const SITPRO_DECLINADA = 9;
export const SITPRO_EM_EXECUCAO = 7;
export const SITPRO_EXECUTADA = 8;
export const SITPRO_FINALIZAVEL = [SITPRO_EM_EXECUCAO];
// Gestão Propostas (16/11/2026): de Aprovada (4) a pessoa pode Rejeitar (5), Cancelar (6), Declinar (9) ou iniciar a execução (7); o Em Execução também continua
// valendo de Executada (8). Todas pedem o MOTIVO, enviado ao Senior em obsSit (VarChar(200), o tamanho de propostas.obssit).
export const SITPRO_ORIGEM_DECISAO = [SITPRO_APROVADA];
export const SITPRO_ORIGEM_EM_EXECUCAO = [SITPRO_APROVADA, SITPRO_EXECUTADA];
export const OBSSIT_MAX = 200;

/** O motivo do corpo do pedido: aparado; obrigatório nas ações que o pedem (até OBSSIT_MAX caracteres) e ignorado nas que não o levam (Finalizar). */
export function lerMotivo(valor: unknown, obrigatorio: boolean): { ok: true; motivo: string | null } | { ok: false; erro: string } {
  const texto = typeof valor === "string" ? valor.trim() : "";
  if (!obrigatorio) return { ok: true, motivo: null };
  if (!texto) return { ok: false, erro: "Informe o motivo da mudança de situação." };
  if (texto.length > OBSSIT_MAX) return { ok: false, erro: `O motivo pode ter até ${OBSSIT_MAX} caracteres (tem ${texto.length}).` };
  return { ok: true, motivo: texto };
}

// Domínio "USU_TipVen" do Senior (tipo de venda de serviços).
export const TIPVEN_LABELS: Record<number, string> = {
  1: "Venda Serviços Cliente Novo",
  2: "Venda Consultiva Serviços Base",
  3: "Venda Serviços Reativa Base Clientes",
  4: "Outros Tipos de Propostas",
};

// Domínio "USU_ModPro" do Senior (modalidade da proposta).
export const MODPRO_LABELS: Record<number, string> = {
  0: "Serviço",
  1: "Levantamento",
  2: "DRM",
};

export const MODPRO_ORDER = [0, 1, 2];

export function modproLabel(modpro: number | null): string {
  if (modpro === null) return "—";
  return MODPRO_LABELS[modpro] ?? `Modalidade ${modpro}`;
}

// Sem semântica de "bom/ruim" aqui (modalidade não é um estado que evolui, é só uma
// categoria) — tons escolhidos só pra distinguir visualmente as 3 opções no badge,
// mesmo espírito de priproTone (frontend/src/components/ui/badges.ts).
export function modproTone(modpro: number | null): "success" | "warning" | "destructive" | "neutral" {
  if (modpro === 1) return "warning"; // Levantamento
  if (modpro === 2) return "success"; // DRM
  return "neutral"; // Serviço (0) e valores desconhecidos
}

// Domínio "USU_TipProd" do Senior (produto/linha da proposta).
export const SISPRO_LABELS: Record<number, string> = {
  1: "Gestão Empresarial (ERP)",
  2: "Gestão de Pessoas (HCM)",
  3: "Gestão de Acesso e Segurança",
  4: "Implantação",
  5: "SoelX",
  9: "Outros",
};
export const SISPRO_ORDER = [1, 2, 3, 4, 5, 9];

// Domínio "USU_ClaPro" do Senior (classificação de porte do projeto).
export const CLAPRO_LABELS: Record<number, string> = {
  1: "Grandes (>300h)",
  2: "Médios (100–299h)",
  3: "Pequenos (25–99h)",
  4: "Rápidos (até 24h)",
};
export const CLAPRO_ORDER = [1, 2, 3, 4];

// Domínio "USU_PriPro" do Senior (prioridade da proposta/projeto).
export const PRIPRO_LABELS: Record<number, string> = {
  1: "Alta",
  2: "Média",
  3: "Baixa",
};
export function priproLabel(pripro: number | null): string {
  if (pripro === null) return "—";
  return PRIPRO_LABELS[pripro] ?? `Prioridade ${pripro}`;
}

// Domínio "USU_StaPro" do Senior (status do projeto/proposta). Desde 15/12/2026 o campo é do CaxHub (ver CAMPOS_DO_CAXHUB em sync/propostaSync.ts).
export const STAPRO_LABELS: Record<number, string> = {
  1: "Novo",
  2: "Agendado",
  3: "Iniciada",
  4: "Em Homologação",
  5: "Parado",
  6: "Comercial",
};
export function staproLabel(stapro: number | null): string {
  if (stapro === null) return "—";
  return STAPRO_LABELS[stapro] ?? `Status ${stapro}`;
}

// Domínio "USU_LDepExe" do Senior (departamento executor) — presente tanto em
// Proposta quanto em PropostaItem (mesmo domínio, granularidades diferentes).
export const DEPEXE_LABELS: Record<number, string> = {
  0: "Diretoria",
  1: "Administrativo",
  2: "Comercial",
  3: "Suporte ERP",
  4: "Suporte HCM",
  5: "Suporte TI ERP",
  6: "Suporte TI HCM",
  8: "Consultoria ERP",
  9: "Consultoria HCM",
  10: "Desenvolvimento",
  11: "DHO",
  12: "Documentação",
  13: "Processo Interno",
};

export function depexeLabel(depexe: number | null): string {
  if (depexe === null) return "—";
  return DEPEXE_LABELS[depexe] ?? `Depto. ${depexe}`;
}

// Os dois departamentos com alçada pra aprovar configuração de proposta — ver
// podeAprovarConfiguracaoProposta em domain/contextoProjeto.ts. "Diretoria" e "Gestor
// Comercial" não são papéis (Role) no CaxHub: são gestores destes departamentos
// (DepartamentoGestor), o mesmo mecanismo de Líder Técnico.
export const DEPEXE_DIRETORIA = 0;
export const DEPEXE_COMERCIAL = 2;

// Departamentos cujos gestores, além do admin, gerem o Plano de Evolução PJ (Gestão de Eficiência › Plano de Evolução PJ): Consultoria
// ERP e Consultoria HCM (pedido do Vitor, 20/10/2026). Em sincronia com DEPEXES_PLANO_EVOLUCAO do frontend (auth/acessoPlanoEvolucao.ts).
export const DEPEXES_PLANO_EVOLUCAO: readonly number[] = [8, 9];

// Cliente (`clientes.codcli`) que representa a própria empresa: proposta com este cliente é
// interna (trabalho da casa, não de cliente externo). Não existe flag no Senior pra isso —
// decisão do Vitor (05/10/2026): interna = cliente da própria empresa. Medido no banco: codcli 1
// é "SOELTECH DESENVOLVIMENTO". Usado pelo Painel de Eficiência (domain/eficienciaDados.ts).
export const CODCLI_EMPRESA_PROPRIA = 1;

// Domínio "USU_TRatForFat" do Senior (forma de faturamento).
export const FORFAT_LABELS: Record<number, string> = {
  0: "Mediante RAT",
  1: "Finalização",
  2: "Antecipado",
  3: "Sem Faturamento",
  4: "Misto (Parte Antecipada e com RAT)",
  5: "Faturamento Via Contrato",
  6: "Antecipado Saldo Finalização",
};

export function forfatLabel(forfat: number | null): string {
  if (forfat === null) return "—";
  return FORFAT_LABELS[forfat] ?? `Forma ${forfat}`;
}

export function sitproLabel(sitpro: number | null): string {
  if (sitpro === null) return "Sem situação";
  return SITPRO_LABELS[sitpro] ?? `Situação ${sitpro}`;
}

export function sitproTone(sitpro: number | null): "success" | "warning" | "destructive" | "neutral" {
  if (sitpro === 7) return "success";
  if (sitpro === 4 || sitpro === 8) return "success";
  if (sitpro === 5 || sitpro === 6 || sitpro === 9) return "destructive";
  if (sitpro === 1 || sitpro === 2 || sitpro === 3) return "warning";
  return "neutral";
}

export function sisproLabel(sispro: number | null): string {
  if (sispro === null) return "—";
  return SISPRO_LABELS[sispro] ?? `Sistema ${sispro}`;
}

export function claproLabel(clapro: number | null): string {
  if (clapro === null) return "—";
  return CLAPRO_LABELS[clapro] ?? `Classificação ${clapro}`;
}

export function tipvenLabel(tipven: number | null): string {
  if (tipven === null) return "—";
  return TIPVEN_LABELS[tipven] ?? `Tipo ${tipven}`;
}

// Domínio "USU_LTipPrj" do Senior (tipo do projeto/proposta).
export const TIPPRJ_LABELS: Record<number, string> = {
  1: "Serviço",
  2: "Comercial",
  3: "Administrativo",
  4: "Levantamento",
};
export function tipprjLabel(tipprj: number | null): string {
  if (tipprj === null) return "—";
  return TIPPRJ_LABELS[tipprj] ?? `Tipo ${tipprj}`;
}

// Domínio "USU_LFrmPrj" do Senior (forma do projeto: fechado ou aberto).
export const FRMPRJ_LABELS: Record<number, string> = {
  1: "Fechado",
  2: "Aberto",
};
export function frmprjLabel(frmprj: number | null): string {
  if (frmprj === null) return "—";
  return FRMPRJ_LABELS[frmprj] ?? `Forma ${frmprj}`;
}

// Domínio "USU_SitMot" do Senior (motivo/situação de consumo de horas da proposta).
export const SITMOT_LABELS: Record<number, string> = {
  1: "Atividades dentro do previsto",
  2: "Atividades estouradas",
  3: "Horas consumidas sem saldo",
  4: "Proposta ADM e Comercial",
  5: "Proposta de levantamento comercial",
  6: "Proposta estourada — projeto aberto",
};
export function sitmotLabel(sitmot: number | null): string {
  if (sitmot === null) return "—";
  return SITMOT_LABELS[sitmot] ?? `Motivo ${sitmot}`;
}

// Domínio "USU_LSitPrz" do Senior (situação de prazo do item de proposta).
export const SITPRZ_LABELS: Record<number, string> = {
  0: "Não Iniciado",
  1: "Prazo Estourado",
  2: "Dentro do Prazo",
};
export function sitprzLabel(sitprz: number | null): string {
  if (sitprz === null) return "—";
  return SITPRZ_LABELS[sitprz] ?? `Situação ${sitprz}`;
}

// Domínio "USU_LFatSer" do Senior (faturamento do item de serviço).
export const FATSER_LABELS: Record<string, string> = {
  S: "Faturamento Normal",
  N: "Sem Faturamento",
  A: "Faturamento Antecipado",
  C: "Atividades Comercial",
  H: "Atividade Suporte",
  I: "Investimento",
};
export function fatserLabel(fatser: string | null): string {
  if (fatser === null) return "—";
  return FATSER_LABELS[fatser] ?? `Faturamento ${fatser}`;
}

// Domínio "USU_ForAte" do Senior (forma de atendimento da proposta).
export const FORATE_LABELS: Record<string, string> = {
  P: "Presencial",
  R: "Remoto",
};
export function forateLabel(forate: string | null): string {
  if (forate === null) return "—";
  return FORATE_LABELS[forate] ?? forate;
}

// Domínio "LSimNao" do Senior (S=Sim, N=Não) — usado em vários flags booleanos da proposta.
export function simNaoLabel(valor: string | null): string {
  if (valor === "S") return "Sim";
  if (valor === "N") return "Não";
  return "—";
}
