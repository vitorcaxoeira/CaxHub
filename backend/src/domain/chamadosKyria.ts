// Análises Kyria › Indicadores de Chamados (16/12/2026): regras puras das telas de chamados (réplica do BI de abertura e das visões do Suporte
// ERP). Sem banco: quem carrega é chamadosKyriaDados.ts. Nada é inventado: o que o Kyria não tem vira "Não informado" ou fica de fora.

export const NAO_INFORMADO = "Não informado";
export const SEM_CLIENTE = "Sem cliente";
export const SEM_RESPONSAVEL = "Sem responsável";
export const SEM_TIME = "Sem time";

/** Histórico guardado: só status, triagem, cronômetro, responsável, time e o nascimento do chamado. Comentários e anexos ficam de fora. */
export function eventoEntraNoHistorico(eventType: string): boolean {
  return /^(status_|ticket_|triage_time_|time_tracking_|assignee_|team_)/.test(eventType);
}

// Papéis dos campos personalizados (chaves do GET /ticket-fields conferidas em 16/12/2026). Campo novo no Kyria entra aqui.
export const CHAVES_MODULO = ["modulo", "modulo-hcm", "modulo-grs", "area", "tipo-de-sistema"] as const;
export const CHAVES_PROCESSO = ["processo-erp", "mercado", "processo-hcm", "processo-ti", "processo", "processo-grs", "processos-grs", "aplicativos", "sistemas-web"] as const;
export const CHAVE_NATUREZA = "natureza";
export const CHAVES_DOS_PAPEIS: string[] = [...CHAVES_MODULO, ...CHAVES_PROCESSO, CHAVE_NATUREZA];

export const PRIORIDADES = ["urgent", "high", "medium", "low"] as const;
export type Prioridade = (typeof PRIORIDADES)[number];
export const ROTULO_PRIORIDADE: Record<Prioridade, string> = { urgent: "Urgente", high: "Alta", medium: "Média", low: "Baixa" };

export type CategoriaStatus = "triage" | "queue" | "awaiting_return" | "execution" | "done" | "cancelled";

export interface Chamado {
  id: string;
  codigo: string | null;
  titulo: string;
  time: string;
  situacao: string;
  categoria: CategoriaStatus;
  prioridade: Prioridade;
  cliente: string;
  responsavel: string;
  modulo: string;
  processo: string;
  servico: string;
  /** Valor do campo Natureza (para o SLA); null quando não informado. */
  naturezaValor: string | null;
  abertoEm: Date;
  fechadoEm: Date | null;
  /** Dia de Brasília, "AAAA-MM-DD". */
  abertoDia: string;
  fechadoDia: string | null;
  cancelado: boolean;
  emAberto: boolean;
}

export const DIMENSOES_FILTRO = ["situacao", "time", "modulo", "processo", "servico", "cliente", "responsavel", "prioridade"] as const;
export type DimensaoFiltro = (typeof DIMENSOES_FILTRO)[number];

export type FiltrosChamados = Record<DimensaoFiltro, string[]> & {
  ano: number;
  /** Meses escolhidos (1 a 12); vazio = os meses do ano que já começaram (ano corrente) ou todos (anos anteriores). */
  meses: number[];
};

export function valorDaDimensao(c: Chamado, d: DimensaoFiltro): string {
  return d === "prioridade" ? ROTULO_PRIORIDADE[c.prioridade] : c[d];
}

export function passaDimensoes(c: Chamado, f: FiltrosChamados): boolean {
  return DIMENSOES_FILTRO.every((d) => f[d].length === 0 || f[d].includes(valorDaDimensao(c, d)));
}

/** Os meses que a tela compara: os escolhidos; sem escolha, do ano corrente até o mês de hoje (o ano anterior usa os mesmos). */
export function mesesEfetivos(f: Pick<FiltrosChamados, "ano" | "meses">, hojeDia: string): number[] {
  if (f.meses.length) return [...f.meses].sort((a, b) => a - b);
  const ate = f.ano === Number(hojeDia.slice(0, 4)) ? Number(hojeDia.slice(5, 7)) : 12;
  return Array.from({ length: ate }, (_, i) => i + 1);
}

export type Periodo = "atual" | "anterior";

export function periodoDe(dia: string | null, ano: number, meses: ReadonlySet<number>): Periodo | null {
  if (!dia) return null;
  const a = Number(dia.slice(0, 4));
  if (!meses.has(Number(dia.slice(5, 7)))) return null;
  return a === ano ? "atual" : a === ano - 1 ? "anterior" : null;
}

export const MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

export function variacaoPct(atual: number, anterior: number): number | null {
  return anterior ? Math.round((1000 * (atual - anterior)) / anterior) / 10 : null;
}

export const arred1 = (v: number) => Math.round(v * 10) / 10;

export function pct(parte: number, total: number): number | null {
  return total ? Math.round((1000 * parte) / total) / 10 : null;
}

/** Quantil com interpolação linear (0,5 = mediana), com 1 casa. */
export function quantil(valores: number[], q: number): number | null {
  if (!valores.length) return null;
  const s = [...valores].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const baixo = Math.floor(i);
  const alto = Math.ceil(i);
  return arred1(s[baixo] + (s[alto] - s[baixo]) * (i - baixo));
}

export function media(valores: number[]): number | null {
  return valores.length ? arred1(valores.reduce((s, v) => s + v, 0) / valores.length) : null;
}

/** Dias corridos entre dois "AAAA-MM-DD". */
export function diasEntreDias(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

export interface Par {
  rotulo: string;
  atual: number;
  anterior: number;
}

/** Contagem de abertos por chave, no período e no ano anterior, do maior para o menor. */
export function pares<T>(itens: T[], periodo: (i: T) => Periodo | null, chave: (i: T) => string, peso: (i: T) => number = () => 1): Par[] {
  const grupos = new Map<string, Par>();
  for (const i of itens) {
    const p = periodo(i);
    if (!p) continue;
    const rotulo = chave(i);
    const g = grupos.get(rotulo) ?? { rotulo, atual: 0, anterior: 0 };
    g[p] += peso(i);
    grupos.set(rotulo, g);
  }
  return [...grupos.values()].sort((a, b) => b.atual - a.atual || b.anterior - a.anterior || a.rotulo.localeCompare(b.rotulo, "pt-BR"));
}

// ---------------------------------------------------------------------------------------------
// Abertura (o BI antigo)
// ---------------------------------------------------------------------------------------------

export function abertura(chamados: Chamado[], f: FiltrosChamados, hojeDia: string) {
  const meses = mesesEfetivos(f, hojeDia);
  const set = new Set(meses);
  const filtrados = chamados.filter((c) => passaDimensoes(c, f));
  const periodo = (c: Chamado) => periodoDe(c.abertoDia, f.ano, set);
  const doPeriodo = filtrados.filter((c) => periodo(c) != null);
  const atuais = doPeriodo.filter((c) => periodo(c) === "atual");
  const anteriores = doPeriodo.length - atuais.length;

  let acumAtual = 0;
  let acumAnterior = 0;
  const porMes = meses.map((m) => {
    const doMes = doPeriodo.filter((c) => Number(c.abertoDia.slice(5, 7)) === m);
    const atual = doMes.filter((c) => periodo(c) === "atual").length;
    const anterior = doMes.length - atual;
    acumAtual += atual;
    acumAnterior += anterior;
    return { mes: m, rotulo: MESES_CURTOS[m - 1], atual, anterior, acumAtual, acumAnterior };
  });

  const situacoes = new Map<string, number>();
  for (const c of atuais) situacoes.set(c.situacao, (situacoes.get(c.situacao) ?? 0) + 1);

  return {
    meses,
    kpis: { atual: atuais.length, anterior: anteriores, variacao: variacaoPct(atuais.length, anteriores), abertosAgora: filtrados.filter((c) => c.emAberto).length },
    porMes,
    porResponsavel: pares(doPeriodo, periodo, (c) => c.responsavel),
    porModulo: pares(doPeriodo, periodo, (c) => c.modulo),
    porProcesso: pares(doPeriodo, periodo, (c) => c.processo),
    porCliente: pares(doPeriodo, periodo, (c) => c.cliente),
    porServico: pares(doPeriodo, periodo, (c) => c.servico),
    porSituacao: [...situacoes.entries()].map(([rotulo, valor]) => ({ rotulo, valor })).sort((a, b) => b.valor - a.valor),
  };
}

// ---------------------------------------------------------------------------------------------
// Backlog e resolução
// ---------------------------------------------------------------------------------------------

export const FAIXAS_IDADE = [
  { rotulo: "0–7 dias", ate: 7 },
  { rotulo: "8–15 dias", ate: 15 },
  { rotulo: "16–30 dias", ate: 30 },
  { rotulo: "31–90 dias", ate: 90 },
  { rotulo: "Mais de 90 dias", ate: Infinity },
];
export const CATEGORIAS_BACKLOG: { categoria: CategoriaStatus; rotulo: string }[] = [
  { categoria: "triage", rotulo: "Triagem" },
  { categoria: "queue", rotulo: "Na fila" },
  { categoria: "execution", rotulo: "Em atendimento" },
  { categoria: "awaiting_return", rotulo: "Aguardando retorno" },
];

/** O que o histórico diz sobre um chamado aberto direto no Kyria (ver slaKyria.ts). */
export interface ResumoHistorico {
  /** Horas corridas da abertura até a 1ª passagem para "Em atendimento"; null se nunca passou. */
  horasAteAtendimento: number | null;
  reaberto: boolean;
}

export function backlog(chamados: Chamado[], f: FiltrosChamados, hojeDia: string, historico: Map<string, ResumoHistorico>) {
  const meses = mesesEfetivos(f, hojeDia);
  const set = new Set(meses);
  const filtrados = chamados.filter((c) => passaDimensoes(c, f));

  // Resolvidos: fechados com data, sem cancelados (chamado fechado sem data fica de fora, sem data inventada).
  const resolvido = (c: Chamado) => c.fechadoDia != null && !c.cancelado;
  // Tempo de resolução em dias corridos com fração (pelo horário): aberto e fechado em 3 dias e meio não conta como "até 3 dias".
  const dias = (c: Chamado) => arred1((c.fechadoEm!.getTime() - c.abertoEm.getTime()) / 86_400_000);
  const periodoFechamento = (c: Chamado) => (resolvido(c) ? periodoDe(c.fechadoDia, f.ano, set) : null);
  const resolvidos = filtrados.filter((c) => periodoFechamento(c) === "atual");
  const resolvidosAa = filtrados.filter((c) => periodoFechamento(c) === "anterior");
  const ate3 = (lista: Chamado[]) => pct(lista.filter((c) => dias(c) <= 3).length, lista.length);

  // Em aberto é o de hoje: o período não se aplica.
  const abertos = filtrados.filter((c) => c.emAberto);
  const idade = (c: Chamado) => diasEntreDias(c.abertoDia, hojeDia);

  const nativosDoPeriodo = filtrados.filter((c) => periodoDe(c.abertoDia, f.ano, set) === "atual" && historico.has(c.id));
  const iniciados = nativosDoPeriodo.map((c) => historico.get(c.id)!.horasAteAtendimento).filter((v): v is number => v != null);

  const fluxo = meses.map((m) => {
    const prefixo = `${f.ano}-${String(m).padStart(2, "0")}`;
    const abertosNoMes = filtrados.filter((c) => c.abertoDia.startsWith(prefixo)).length;
    const fechadosNoMes = filtrados.filter((c) => resolvido(c) && c.fechadoDia!.startsWith(prefixo));
    const tempos = fechadosNoMes.map(dias);
    return {
      mes: m,
      rotulo: MESES_CURTOS[m - 1],
      abertos: abertosNoMes,
      resolvidos: fechadosNoMes.length,
      saldo: abertosNoMes - fechadosNoMes.length,
      mediana: quantil(tempos, 0.5),
      media: media(tempos),
      p90: quantil(tempos, 0.9),
    };
  });

  const faixaDe = (c: Chamado) => FAIXAS_IDADE.find((x) => idade(c) <= x.ate)!.rotulo;
  const porIdade = FAIXAS_IDADE.map((faixa) => ({
    rotulo: faixa.rotulo,
    valores: CATEGORIAS_BACKLOG.map((cat) => abertos.filter((c) => c.categoria === cat.categoria && faixaDe(c) === faixa.rotulo).length),
  }));

  const carga = new Map<string, { rotulo: string; ate30: number; mais30: number; urgentesAltas: number }>();
  for (const c of abertos) {
    const g = carga.get(c.responsavel) ?? { rotulo: c.responsavel, ate30: 0, mais30: 0, urgentesAltas: 0 };
    if (idade(c) > 30) g.mais30++;
    else g.ate30++;
    if (c.prioridade === "urgent" || c.prioridade === "high") g.urgentesAltas++;
    carga.set(c.responsavel, g);
  }

  return {
    meses,
    kpis: {
      resolvidos: resolvidos.length,
      resolvidosAnterior: resolvidosAa.length,
      variacaoResolvidos: variacaoPct(resolvidos.length, resolvidosAa.length),
      medianaDias: quantil(resolvidos.map(dias), 0.5),
      medianaDiasAnterior: quantil(resolvidosAa.map(dias), 0.5),
      ate3Pct: ate3(resolvidos),
      ate3PctAnterior: ate3(resolvidosAa),
      emAberto: abertos.length,
      emAbertoMais30: abertos.filter((c) => idade(c) > 30).length,
      inicioHoras: quantil(iniciados, 0.5),
      reabertosPct: pct(nativosDoPeriodo.filter((c) => historico.get(c.id)!.reaberto).length, nativosDoPeriodo.length),
      nativosComHistorico: nativosDoPeriodo.length,
    },
    fluxo,
    categorias: CATEGORIAS_BACKLOG.map((c) => c.rotulo),
    porIdade,
    carga: [...carga.values()].sort((a, b) => b.ate30 + b.mais30 - (a.ate30 + a.mais30)),
  };
}

/** Os chamados em aberto mais antigos (lista do kit "Mais antigos", 17/12/2026): o recorte "Top N" é daqui; o resto da lista (filtro, ordem, campos) é do kit. */
export function chamadosMaisAntigos(chamados: Chamado[], f: FiltrosChamados, hojeDia: string, limite = 20) {
  return chamados
    .filter((c) => passaDimensoes(c, f) && c.emAberto)
    .sort((a, b) => a.abertoDia.localeCompare(b.abertoDia) || a.id.localeCompare(b.id))
    .slice(0, limite)
    .map((c) => ({
      id: c.id,
      chamado: c.codigo ?? c.id,
      titulo: c.titulo,
      time: c.time,
      modulo: c.modulo,
      processo: c.processo,
      servico: c.servico,
      situacao: c.situacao,
      prioridade: ROTULO_PRIORIDADE[c.prioridade],
      cliente: c.cliente,
      responsavel: c.responsavel,
      idadeDias: diasEntreDias(c.abertoDia, hojeDia),
    }));
}

// ---------------------------------------------------------------------------------------------
// Esforço (horas apontadas) e clientes
// ---------------------------------------------------------------------------------------------

/** Horas já somadas no banco por chamado, pessoa e mês. */
export interface HorasApontadas {
  ticketId: string;
  pessoa: string;
  /** "AAAA-MM" do início do apontamento (Brasília). */
  mes: string;
  minutos: number;
}

export function esforco(chamados: Chamado[], horas: HorasApontadas[], f: FiltrosChamados, hojeDia: string) {
  const meses = mesesEfetivos(f, hojeDia);
  const set = new Set(meses);
  const validos = new Set(chamados.filter((c) => passaDimensoes(c, f)).map((c) => c.id));
  const periodo = (h: HorasApontadas) => periodoDe(`${h.mes}-01`, f.ano, set);
  const doPeriodo = horas.filter((h) => validos.has(h.ticketId) && periodo(h) != null);
  const soma = (p: Periodo, filtro: (h: HorasApontadas) => boolean = () => true) => doPeriodo.filter((h) => periodo(h) === p && filtro(h)).reduce((s, h) => s + h.minutos, 0);

  const atual = soma("atual");
  const anterior = soma("anterior");
  return {
    meses,
    kpis: { minutos: Math.round(atual), minutosAnterior: Math.round(anterior), variacao: variacaoPct(atual, anterior) },
    porMes: meses.map((m) => {
      const doMes = (h: HorasApontadas) => Number(h.mes.slice(5, 7)) === m;
      return { mes: m, rotulo: MESES_CURTOS[m - 1], atual: Math.round(soma("atual", doMes)), anterior: Math.round(soma("anterior", doMes)) };
    }),
    porPessoa: pares(doPeriodo, periodo, (h) => h.pessoa, (h) => h.minutos)
      .map((p) => ({ rotulo: p.rotulo, atual: Math.round(p.atual), anterior: Math.round(p.anterior) }))
      .filter((p) => p.atual >= 30 || p.anterior >= 30),
  };
}

export interface LinhaCliente {
  cliente: string;
  chamados: number;
  anoAnterior: number;
  variacao: number | null;
  emAberto: number;
  minutos: number;
}

export function clientes(chamados: Chamado[], horas: HorasApontadas[], f: FiltrosChamados, hojeDia: string): LinhaCliente[] {
  const set = new Set(mesesEfetivos(f, hojeDia));
  const filtrados = chamados.filter((c) => passaDimensoes(c, f));
  const clienteDe = new Map(filtrados.map((c) => [c.id, c.cliente]));
  const linhas = new Map<string, LinhaCliente>();
  const linha = (cliente: string) => {
    let l = linhas.get(cliente);
    if (!l) linhas.set(cliente, (l = { cliente, chamados: 0, anoAnterior: 0, variacao: null, emAberto: 0, minutos: 0 }));
    return l;
  };
  for (const c of filtrados) {
    const p = periodoDe(c.abertoDia, f.ano, set);
    if (p === "atual") linha(c.cliente).chamados++;
    if (p === "anterior") linha(c.cliente).anoAnterior++;
    if (c.emAberto) linha(c.cliente).emAberto++;
  }
  for (const h of horas) {
    const cliente = clienteDe.get(h.ticketId);
    if (cliente && periodoDe(`${h.mes}-01`, f.ano, set) === "atual") linha(cliente).minutos += h.minutos;
  }
  return [...linhas.values()]
    .filter((l) => l.chamados || l.anoAnterior || l.emAberto || l.minutos)
    .map((l) => ({ ...l, variacao: variacaoPct(l.chamados, l.anoAnterior), minutos: Math.round(l.minutos) }))
    .sort((a, b) => b.chamados - a.chamados || b.emAberto - a.emAberto);
}
