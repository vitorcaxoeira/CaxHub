import { Prisma } from "@prisma/client";
import {
  ativoEm, consulta, dataBr, fimDoMes, Grupo, inicioDoMes, mesesDoPeriodo, nomeVisivel, num, numBr, OrigemDoIndicador, PedidoDeDetalhe, PedidoInvalido,
  respostaDeOrigem, rotuloMes, suprimir,
} from "./comum";
import { condicoesColaborador, FiltroRh } from "./filtros";
import { ESTADO_CIVIL, GRAU_INSTRUCAO, SEXO, TIPO_COLABORADOR } from "./dominios";
import { JOIN_POSTO, joinCargo, joinCcu, ROTULO_POSTO, rotuloCargo, rotuloCcu } from "./recortes";

// Quadro de Pessoal: quem trabalha aqui na data final do período (`ate`), com o recorte de cadastro
// do filtro. Headcount = admitido até a data e, se desligado, desligado depois dela; afastado conta.

const DEMAIS_ROTULO = "Não informado";

const FAIXA_ETARIA = (ate: string) => `CASE
  WHEN c.datnas IS NULL THEN NULL
  WHEN age('${ate}'::date, c.datnas) < interval '20 years' THEN '1 até 19'
  WHEN age('${ate}'::date, c.datnas) < interval '30 years' THEN '2 20 a 29'
  WHEN age('${ate}'::date, c.datnas) < interval '40 years' THEN '3 30 a 39'
  WHEN age('${ate}'::date, c.datnas) < interval '50 years' THEN '4 40 a 49'
  WHEN age('${ate}'::date, c.datnas) < interval '60 years' THEN '5 50 a 59'
  ELSE '6 60 ou mais' END`;

const FAIXA_TEMPO_CASA = (ate: string) => `CASE
  WHEN age('${ate}'::date, c.datadm) < interval '1 year' THEN '1 Menos de 1 ano'
  WHEN age('${ate}'::date, c.datadm) < interval '3 years' THEN '2 1 a 3 anos'
  WHEN age('${ate}'::date, c.datadm) < interval '5 years' THEN '3 3 a 5 anos'
  WHEN age('${ate}'::date, c.datadm) < interval '10 years' THEN '4 5 a 10 anos'
  ELSE '5 10 anos ou mais' END`;

/** Um recorte do quadro: a expressão SQL do grupo, o join que ela pede e como o valor vira rótulo. A tela e o detalhe usam a mesma
 * definição, então o rótulo clicado é sempre o mesmo que o detalhe encontra. */
interface Dimensao {
  titulo: string;
  expr: (ate: string) => string;
  join?: string;
  ordem?: string;
  limite?: number;
  mapa?: Record<string | number, string>;
  /** Faixas com prefixo de ordem ("1 Menos de 1 ano"): o prefixo sai do rótulo. */
  prefixo?: boolean;
}

const J_SITUACAO = "LEFT JOIN hcm_situacoes s ON s.codsit = c.sitafa";
const J_LOCAL = "LEFT JOIN hcm_locais lo ON lo.taborg = c.taborg AND lo.numloc = c.numloc";

export const DIMENSOES_QUADRO = {
  porTipo: { titulo: "Tipo de colaborador", expr: () => "c.tipcol", mapa: TIPO_COLABORADOR },
  porSexo: { titulo: "Gênero", expr: () => "c.tipsex", mapa: SEXO },
  porEstadoCivil: { titulo: "Estado civil", expr: () => "c.estciv", mapa: ESTADO_CIVIL },
  porEscolaridade: { titulo: "Escolaridade", expr: () => "c.grains", ordem: "1", mapa: GRAU_INSTRUCAO },
  porSituacao: { titulo: "Situação hoje", expr: () => "COALESCE(s.dessit, c.sitafa::text)", join: J_SITUACAO },
  porFaixaEtaria: { titulo: "Faixa etária", expr: FAIXA_ETARIA, ordem: "1", prefixo: true },
  porTempoDeCasa: { titulo: "Tempo de casa", expr: FAIXA_TEMPO_CASA, ordem: "1", prefixo: true },
  porCentroCusto: { titulo: "Centro de custo", expr: () => rotuloCcu(), join: joinCcu(), limite: 30 },
  porCargo: { titulo: "Cargo", expr: () => rotuloCargo(), join: joinCargo(), limite: 30 },
  porLocal: { titulo: "Local de trabalho", expr: () => "COALESCE(NULLIF(btrim(lo.nomloc), ''), c.numloc::text)", join: J_LOCAL, limite: 30 },
  porPosto: { titulo: "Posto de trabalho", expr: () => ROTULO_POSTO, join: JOIN_POSTO, limite: 30 },
} satisfies Record<string, Dimensao>;

type ChaveDimensao = keyof typeof DIMENSOES_QUADRO;
const CHAVES_DIMENSAO = Object.keys(DIMENSOES_QUADRO) as ChaveDimensao[];

function rotuloDoGrupo(d: Dimensao, chave: string | number | null): string {
  if (chave == null) return DEMAIS_ROTULO;
  if (d.prefixo && typeof chave === "string") return chave.replace(/^\d /, "");
  return d.mapa?.[chave] ?? String(chave);
}

async function distribuicao(f: FiltroRh, d: Dimensao): Promise<Grupo[]> {
  const cond = condicoesColaborador(f);
  const linhas = await consulta<{ chave: string | number | null; qtd: number }>(Prisma.sql`
    SELECT ${Prisma.raw(d.expr(f.ate))} AS chave, count(*)::int AS qtd
    FROM hcm_colaboradores c ${Prisma.raw(d.join ?? "")}
    WHERE ${cond} AND ${ativoEm("c", f.ate)}
    GROUP BY 1
    ORDER BY ${Prisma.raw(d.ordem ?? "2 DESC, 1")}
    ${Prisma.raw(d.limite ? `LIMIT ${Number(d.limite)}` : "")}`);
  return linhas.map((l) => ({ rotulo: rotuloDoGrupo(d, l.chave), qtd: l.qtd }));
}

/** Os números dos cartões de cima, sobre os ativos em `ate`. O detalhe usa a mesma conta. */
async function kpisDoQuadro(f: FiltroRh) {
  const cond = condicoesColaborador(f);
  const [kpi] = await consulta<{ ativos: number; afastados: number; tempo_medio: number | null; idade_media: number | null }>(Prisma.sql`
    SELECT count(*)::int AS ativos,
           count(*) FILTER (WHERE c.sitafa NOT IN (1, 7))::int AS afastados,
           round(avg((${f.ate}::date - c.datadm) / 365.25)::numeric, 1)::float8 AS tempo_medio,
           round(avg(extract(year FROM age(${f.ate}::date, c.datnas)))::numeric, 1)::float8 AS idade_media
    FROM hcm_colaboradores c WHERE ${cond} AND ${ativoEm("c", f.ate)}`);
  return kpi;
}

export async function quadro(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  const ativos = Prisma.sql`FROM hcm_colaboradores c WHERE ${cond} AND ${ativoEm("c", f.ate)}`;

  const kpi = await kpisDoQuadro(f);

  const [mov] = await consulta<{ admitidos: number; desligados: number }>(Prisma.sql`
    SELECT count(*) FILTER (WHERE c.datadm BETWEEN ${f.de}::date AND ${f.ate}::date)::int AS admitidos,
           count(*) FILTER (WHERE c.sitafa = 7 AND c.datafa BETWEEN ${f.de}::date AND ${f.ate}::date)::int AS desligados
    FROM hcm_colaboradores c WHERE ${cond}`);

  const [hcInicio] = await consulta<{ qtd: number }>(Prisma.sql`
    SELECT count(*)::int AS qtd FROM hcm_colaboradores c
    WHERE ${cond} AND ${ativoEm("c", new Date(new Date(`${f.de}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10))}`);

  const [maisNovo] = await consulta<{ nome: string; datadm: Date }>(Prisma.sql`
    SELECT c.nomfun AS nome, c.datadm ${ativos} ORDER BY c.datadm DESC, c.numcad LIMIT 1`);
  const [maisAntigo] = await consulta<{ nome: string; datadm: Date }>(Prisma.sql`
    SELECT c.nomfun AS nome, c.datadm ${ativos} ORDER BY c.datadm ASC, c.numcad LIMIT 1`);

  const grupos = await Promise.all(CHAVES_DIMENSAO.map((k) => distribuicao(f, DIMENSOES_QUADRO[k])));
  const porDimensao = Object.fromEntries(CHAVES_DIMENSAO.map((k, i) => [k, suprimir(grupos[i], individual)])) as Record<ChaveDimensao, Grupo[]>;

  const evolucao = await consulta<{ mes: string; headcount: number; admissoes: number; desligamentos: number }>(Prisma.sql`
    SELECT to_char(ms.mes, 'YYYY-MM') AS mes,
      (SELECT count(*) FROM hcm_colaboradores c
        WHERE ${cond}
          AND c.datadm <= ${fimDoMes("ms.mes", f)}
          AND (c.sitafa <> 7 OR c.datafa > ${fimDoMes("ms.mes", f)}))::int AS headcount,
      (SELECT count(*) FROM hcm_colaboradores c
        WHERE ${cond} AND c.datadm BETWEEN ${inicioDoMes("ms.mes", f)} AND ${fimDoMes("ms.mes", f)})::int AS admissoes,
      (SELECT count(*) FROM hcm_colaboradores c
        WHERE ${cond} AND c.sitafa = 7 AND c.datafa BETWEEN ${inicioDoMes("ms.mes", f)} AND ${fimDoMes("ms.mes", f)})::int AS desligamentos
    FROM ${mesesDoPeriodo(f)}
    ORDER BY ms.mes`);

  // Aniversário de empresa no mês de `ate`: quem completa 1, 2, 3... anos.
  const aniversarios = await consulta<{ nome: string; anos: number; datadm: Date }>(Prisma.sql`
    SELECT c.nomfun AS nome, (extract(year FROM ${f.ate}::date) - extract(year FROM c.datadm))::int AS anos, c.datadm
    ${ativos}
      AND extract(month FROM c.datadm) = extract(month FROM ${f.ate}::date)
      AND extract(year FROM c.datadm) < extract(year FROM ${f.ate}::date)
    ORDER BY extract(day FROM c.datadm), c.nomfun`);

  return {
    referencia: f.ate,
    kpis: {
      headcount: kpi.ativos,
      headcountInicioPeriodo: hcInicio.qtd,
      afastados: kpi.afastados,
      admitidosNoPeriodo: mov.admitidos,
      desligadosNoPeriodo: mov.desligados,
      tempoMedioCasaAnos: kpi.tempo_medio,
      idadeMedia: kpi.idade_media,
    },
    // Nome + data de admissão do mais novo e do mais antigo identificam a pessoa: só para o papel rh.
    extremos: individual
      ? {
          maisNovo: maisNovo ? { nome: nomeVisivel(maisNovo.nome, individual), admissao: maisNovo.datadm } : null,
          maisAntigo: maisAntigo ? { nome: nomeVisivel(maisAntigo.nome, individual), admissao: maisAntigo.datadm } : null,
        }
      : null,
    ...porDimensao,
    evolucao: evolucao.map((e) => ({ mes: e.mes, rotulo: rotuloMes(e.mes), headcount: num(e.headcount), admissoes: e.admissoes, desligamentos: e.desligamentos })),
    aniversariosDeEmpresa: individual
      ? aniversarios.map((a) => ({ nome: a.nome, anos: a.anos, admissao: a.datadm }))
      : { quantidade: aniversarios.length },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem: GET /rh/quadro/detalhe?indicador=...&grupo=...&mes=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_QUADRO = ["headcount", "admitidos", "desligados", "afastados", "tempoMedio", "idadeMedia", "mes", ...CHAVES_DIMENSAO] as const;

export interface ColaboradorDeOrigem {
  numemp: number;
  tipcol: number;
  numcad: number;
  nome: string | null;
  tipo: string;
  situacao: string;
  admissao: string | null;
  desligamento: string | null;
  genero: string;
  idade: number | null;
  tempoCasa: number;
  escolaridade: string;
  centroCusto: string;
  cargo: string;
  local: string;
  posto: string;
  /** Só no detalhe de um mês da evolução. */
  noFim?: boolean;
  admitido?: boolean;
  desligado?: boolean;
}

interface LinhaBruta {
  numemp: number;
  tipcol: number;
  numcad: number;
  nome: string | null;
  admissao: string | null;
  desligamento: string | null;
  ativo: boolean;
  afastado: boolean;
  admitido_periodo: boolean;
  desligado_periodo: boolean;
  idade: number | null;
  tempo_casa: number;
  no_fim: boolean | null;
  admitido_mes: boolean | null;
  desligado_mes: boolean | null;
  [chave: `d_${string}`]: string | number | null;
}

export async function detalheQuadro(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const cond = condicoesColaborador(f);
  const mes = p.indicador === "mes" ? p.mes : undefined;
  if (p.indicador === "mes" && !mes) throw new PedidoInvalido("Informe um mês do período (AAAA-MM)");
  const dimensao = (CHAVES_DIMENSAO as string[]).includes(p.indicador) ? DIMENSOES_QUADRO[p.indicador as ChaveDimensao] : undefined;
  if (dimensao && !p.grupo) throw new PedidoInvalido("Informe o grupo");

  // As mesmas datas do gráfico de evolução: o mês abre no início do período e fecha na data final.
  const inicioMes = mes ? inicioDoMes(`'${mes}-01'`, f) : Prisma.sql`NULL::date`;
  const fimMes = mes ? fimDoMes(`'${mes}-01'`, f) : Prisma.sql`NULL::date`;
  const colunasDim = CHAVES_DIMENSAO.map((k) => `${DIMENSOES_QUADRO[k].expr(f.ate)} AS "d_${k}"`).join(",\n      ");
  const joins = [...new Set(CHAVES_DIMENSAO.map((k) => (DIMENSOES_QUADRO[k] as Dimensao).join).filter(Boolean))].join("\n    ");

  const brutas = await consulta<LinhaBruta>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.datadm::text AS admissao,
      CASE WHEN c.sitafa = 7 THEN c.datafa::text END AS desligamento,
      ${ativoEm("c", f.ate)} AS ativo,
      (c.sitafa NOT IN (1, 7)) AS afastado,
      (c.datadm BETWEEN ${f.de}::date AND ${f.ate}::date) AS admitido_periodo,
      (c.sitafa = 7 AND c.datafa BETWEEN ${f.de}::date AND ${f.ate}::date) AS desligado_periodo,
      extract(year FROM age(${f.ate}::date, c.datnas))::int AS idade,
      ((${f.ate}::date - c.datadm) / 365.25)::float8 AS tempo_casa,
      (c.datadm <= ${fimMes} AND (c.sitafa <> 7 OR c.datafa > ${fimMes})) AS no_fim,
      (c.datadm BETWEEN ${inicioMes} AND ${fimMes}) AS admitido_mes,
      (c.sitafa = 7 AND c.datafa BETWEEN ${inicioMes} AND ${fimMes}) AS desligado_mes,
      ${Prisma.raw(colunasDim)}
    FROM hcm_colaboradores c
    ${Prisma.raw(joins)}
    WHERE ${cond}
    ORDER BY c.nomfun, c.numcad`);

  const rotulo = (b: LinhaBruta, k: ChaveDimensao) => rotuloDoGrupo(DIMENSOES_QUADRO[k], b[`d_${k}`]);
  const paraLinha = (b: LinhaBruta): ColaboradorDeOrigem => ({
    numemp: b.numemp,
    tipcol: b.tipcol,
    numcad: b.numcad,
    nome: b.nome,
    tipo: rotulo(b, "porTipo"),
    situacao: rotulo(b, "porSituacao"),
    admissao: b.admissao,
    desligamento: b.desligamento,
    genero: rotulo(b, "porSexo"),
    idade: b.idade,
    tempoCasa: Math.round(b.tempo_casa * 100) / 100,
    escolaridade: rotulo(b, "porEscolaridade"),
    centroCusto: rotulo(b, "porCentroCusto"),
    cargo: rotulo(b, "porCargo"),
    local: rotulo(b, "porLocal"),
    posto: rotulo(b, "porPosto"),
    ...(mes ? { noFim: !!b.no_fim, admitido: !!b.admitido_mes, desligado: !!b.desligado_mes } : {}),
  });

  const ate = dataBr(f.ate);
  const periodo = `${dataBr(f.de)} a ${ate}`;
  const ativos = brutas.filter((b) => b.ativo);
  let o: Omit<OrigemDoIndicador<ColaboradorDeOrigem>, "tipoLinha" | "formato">;

  switch (p.indicador) {
    case "headcount":
      o = {
        titulo: "Headcount",
        subtitulo: `ativos em ${ate}`,
        valor: ativos.length,
        conta: [{ rotulo: "Headcount", conta: `admitidos até ${ate} e não desligados até essa data = ${ativos.length}` }],
        nota: "Afastado (férias, licença, auxílio) conta como ativo. Recortes de cadastro usam o cadastro atual.",
        linhas: ativos.map(paraLinha),
      };
      break;
    case "admitidos": {
      const l = brutas.filter((b) => b.admitido_periodo);
      o = { titulo: "Admitidos no período", subtitulo: periodo, valor: l.length, conta: [{ rotulo: "Admitidos", conta: `data de admissão entre ${periodo} = ${l.length}` }], nota: "Pela data de admissão do cadastro.", linhas: l.map(paraLinha) };
      break;
    }
    case "desligados": {
      const l = brutas.filter((b) => b.desligado_periodo);
      o = {
        titulo: "Desligados no período",
        subtitulo: periodo,
        valor: l.length,
        conta: [{ rotulo: "Desligados", conta: `situação Demitido com data entre ${periodo} = ${l.length}` }],
        nota: "Pela data de afastamento da situação Demitido.",
        linhas: l.map(paraLinha),
      };
      break;
    }
    case "afastados": {
      const l = ativos.filter((b) => b.afastado);
      o = {
        titulo: "Afastados hoje",
        subtitulo: `ativos em ${ate}`,
        valor: l.length,
        conta: [{ rotulo: "Afastados", conta: `ativos em ${ate} com situação diferente de Trabalhando e de Demitido = ${l.length}` }],
        nota: "Férias, licenças e auxílios. A situação é a atual do cadastro.",
        linhas: l.map(paraLinha),
      };
      break;
    }
    case "tempoMedio":
    case "idadeMedia": {
      const k = await kpisDoQuadro(f);
      const tempo = p.indicador === "tempoMedio";
      const base = tempo ? ativos : ativos.filter((b) => b.idade != null);
      const soma = base.reduce((s, b) => s + (tempo ? b.tempo_casa : num(b.idade)), 0);
      const valor = tempo ? k.tempo_medio : k.idade_media;
      o = {
        titulo: tempo ? "Tempo médio de casa" : "Idade média",
        subtitulo: `ativos em ${ate}`,
        valor,
        conta: [
          { rotulo: tempo ? "Soma do tempo de casa" : "Soma das idades", conta: `${numBr(soma)} anos (${base.length} pessoas)` },
          { rotulo: "Média", conta: `${numBr(soma)} ÷ ${base.length} = ${numBr(valor)} anos` },
        ],
        nota: tempo
          ? `Tempo de casa = (${ate} − admissão) ÷ 365,25.`
          : `Idade completa em ${ate}. Quem não tem data de nascimento no cadastro fica de fora.`,
        linhas: base.map(paraLinha),
      };
      break;
    }
    case "mes": {
      const l = brutas.filter((b) => b.no_fim || b.admitido_mes || b.desligado_mes);
      const hc = l.filter((b) => b.no_fim).length;
      const adm = l.filter((b) => b.admitido_mes).length;
      const desl = l.filter((b) => b.desligado_mes).length;
      o = {
        titulo: `Quadro de ${rotuloMes(mes!)}`,
        subtitulo: "headcount no fim do mês e as entradas e saídas dele",
        valor: hc,
        conta: [
          { rotulo: "Headcount no fim", conta: `${hc}` },
          { rotulo: "Admissões", conta: `${adm}` },
          { rotulo: "Desligamentos", conta: `${desl}` },
        ],
        nota: "Headcount no último dia do mês (o mês corrente fecha na data final do filtro). Lista quem estava no quadro no fim do mês e quem entrou ou saiu nele.",
        linhas: l.map(paraLinha),
      };
      break;
    }
    default: {
      const k = p.indicador as ChaveDimensao;
      const d = DIMENSOES_QUADRO[k] as Dimensao;
      const l = ativos.filter((b) => rotulo(b, k) === p.grupo);
      o = {
        titulo: `${d.titulo}: ${p.grupo}`,
        subtitulo: `ativos em ${ate}`,
        valor: l.length,
        conta: [{ rotulo: p.grupo!, conta: `ativos em ${ate} com ${d.titulo.toLowerCase()} "${p.grupo}" = ${l.length}` }],
        nota: "Recortes de cadastro usam o cadastro atual do colaborador.",
        linhas: l.map(paraLinha),
      };
    }
  }
  const media = p.indicador === "tempoMedio" || p.indicador === "idadeMedia";
  return respostaDeOrigem({ ...o, tipoLinha: mes ? "colaboradoresMes" : "colaboradores", formato: media ? "anos" : "int" }, individual, "centroCusto");
}
