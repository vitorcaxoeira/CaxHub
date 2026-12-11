import { Prisma } from "@prisma/client";
import type { Request, Response, Router } from "express";
import { prisma } from "../db/prisma";
import {
  type ColunaConsulta,
  condicoesDoCaminho,
  condicoesDosFiltros,
  descreverColunas,
  ErroEntradaConsulta,
  gruposSql,
  lerCaminhoConsulta,
  lerColunaDoGrupo,
  lerCalculadasConsulta,
  lerFiltrosEOrdemConsulta,
  lerResumoConsulta,
  ordenacaoSql,
  prepararColunasConsulta,
  respostaDoResumo,
  respostaDoGrupo,
  resumoSql,
  selecaoCalculadas,
  valoresDaColunaSql,
} from "../consultas/consultaColunas";
import { col } from "../consultas/colunasDeSubconsulta";
import { catalogoDaFonte, type FonteCampos } from "../consultas/camposRelacionados";
import { titulosDaTabela } from "../consultas/titulosDosCampos";
import type { FiltroColuna } from "../sync/filtroColunaLocal";
import { colunasDaExportacao, montarCsv } from "../consultas/csv";
import { TIPO_XLSX, montarXlsx } from "../consultas/xlsx";
import { lerInteiro } from "./parametrosConsulta";
import { gerarPdfDaPagina, RelatorioPdfError } from "../lib/relatorioPdf";

// Lista de uma tela com filtro e ordem por coluna, resumo no rodapé e colunas calculadas por fórmula (29/10/2026), a partir da consulta que
// a tela JÁ tinha: a rota entrega a consulta pronta (com os filtros do topo, sem ORDER BY nem LIMIT) e as colunas declaradas; aqui a consulta
// vira subconsulta `x` e por fora entram filtro, ordem, página, resumo e valores do funil. Registra, no router da tela:
//   GET <caminho>          lista paginada: { colunas, calculadasComProblema, itens, total, totais?, page, pageSize }
//   GET <caminho>/resumo   rodapé sobre TODAS as linhas do filtro
//   GET <caminho>/valores  aba "Valores" do funil
//   GET <caminho>/grupos   agrupamento (11/12/2026): os grupos de uma coluna dentro de um `caminho`, com a quantidade e o resumo do rodapé
//                          por grupo. A lista e o /resumo aceitam o mesmo `caminho` (as linhas e o rodapé de um grupo).
// O cliente só escolhe entre os NOMES declarados (nunca manda SQL); cada valor entra como parâmetro.

/** Sub-linha impressa sob uma linha do relatório: valor de cada coluna pelo NOME dela (as que faltam saem vazias). */
export type DetalheImpresso = Record<string, string | number | null>;

export interface ListaConsultavel {
  /**
   * Linhas de detalhe do relatório impresso/PDF (25/11/2026): recebe as linhas completas (todas as colunas da consulta) e devolve, na mesma ordem,
   * as sub-linhas de cada uma (ou null). Só é chamada por `GET <caminho>/impressao`; quem decide se há detalhe é a própria lista, lendo `req.query`.
   */
  detalheImpressao?: (linhas: Record<string, unknown>[], req: Request) => Promise<(DetalheImpresso[] | null)[]> | (DetalheImpresso[] | null)[];
  /** A consulta da tela com os filtros do topo, sem ORDER BY nem LIMIT. Expõe uma coluna por nome declarado em `colunas`. */
  interna: Prisma.Sql;
  colunas: ColunaConsulta[];
  /** ORDER BY de desempate/padrão, sobre `x` (ex.: `x."datpgt" DESC`). */
  ordemPadrao: Prisma.Sql;
  /** Colunas decimais somadas sobre TODAS as linhas do filtro (o total do cabeçalho); volta em `totais`. */
  totais?: string[];
  /** `WITH ...` que a consulta interna precisa na frente. */
  com?: Prisma.Sql;
  pageSizePadrao?: number;
  /** Acrescenta campos às linhas da página (ex.: texto que depende de outra consulta ou de regra em JS). Não vale para filtro e ordem. */
  decorar?: (linhas: Record<string, unknown>[]) => Promise<Record<string, unknown>[]> | Record<string, unknown>[];
  /** Teto de linhas por página (padrão 200). */
  paginaMaxima?: number;
  /**
   * Tabelas cujos campos a pessoa pode ligar como colunas extras (consultas/camposRelacionados.ts). Quem monta a lista já somou as colunas
   * pedidas em `campos` a `colunas`; aqui fica só a declaração, para o GET `<caminho>/campos` oferecer o catálogo.
   */
  fontes?: FonteCampos[];
}

const MAX_PAGINA = 200;
const executar = (sql: Prisma.Sql) => prisma.$queryRaw<Record<string, unknown>[]>(sql);

export { col };

/**
 * Consulta escrita com parâmetros posicionais ($1, $2...) como texto (as telas mais antigas montam o WHERE assim) vira Prisma.Sql para
 * entrar na subconsulta da lista. Cada $n vira um parâmetro de verdade, na ordem em que aparece.
 */
export function sqlPosicional(texto: string, params: unknown[]): Prisma.Sql {
  const partes = texto.split(/\$(\d+)/);
  const strings: string[] = [];
  const valores: unknown[] = [];
  for (let i = 0; i < partes.length; i++) {
    if (i % 2 === 0) strings.push(partes[i]);
    else valores.push(params[Number(partes[i]) - 1]);
  }
  return Prisma.sql(strings as unknown as TemplateStringsArray, ...valores);
}

/** `CASE expr WHEN v THEN rótulo ...`: o rótulo de um domínio como coluna SQL, para a lista filtrar e ordenar pelo texto que a tela mostra. */
export function casoSql<V extends string | number>(expr: Prisma.Sql, valores: readonly V[], rotulo: (v: V) => string, senao: Prisma.Sql = Prisma.sql`NULL`): Prisma.Sql {
  if (valores.length === 0) return senao;
  return Prisma.sql`(CASE ${Prisma.join(valores.map((v) => Prisma.sql`WHEN ${expr} = ${v} THEN ${rotulo(v)}`), " ")} ELSE ${senao} END)`;
}

function limpar(linha: Record<string, unknown>): Record<string, unknown> {
  const saida: Record<string, unknown> = {};
  for (const [chave, v] of Object.entries(linha)) {
    if (typeof v === "bigint") saida[chave] = Number(v);
    else if (v !== null && typeof v === "object" && Prisma.Decimal.isDecimal(v)) saida[chave] = (v as Prisma.Decimal).toNumber();
    else saida[chave] = v;
  }
  return saida;
}

function erroHttp(res: Response, erro: unknown, rotulo: string) {
  if (erro instanceof ErroEntradaConsulta) return res.status(erro.status).json({ error: erro.message });
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  console.error(`[lista:${rotulo}]`, mensagem);
  return res.status(500).json({ error: mensagem });
}

const de = (l: ListaConsultavel) => Prisma.sql`FROM (${l.interna}) x`;

/**
 * `montar(colunas)(filtros)(selecao)`: a consulta da lista com os filtros de coluna (comuns), no formato do resumoSql e do prepararColunasConsulta.
 * `extras`: condições a mais em E (o caminho de um grupo).
 */
const montarDe = (l: ListaConsultavel, extras: Prisma.Sql[] = []) => (colunas: ColunaConsulta[]) => (filtros: FiltroColuna[]) => (sel: Prisma.Sql) => {
  const condicoes = [...condicoesDosFiltros(colunas, filtros, { agregadas: false }), ...extras];
  const onde = condicoes.length ? Prisma.sql`WHERE ${Prisma.join(condicoes, " AND ")}` : Prisma.empty;
  return Prisma.sql`${l.com ?? Prisma.empty} SELECT ${sel} ${de(l)} ${onde}`;
};

/** O router já tem um POST exatamente neste caminho? */
function jaTemPost(router: Router, caminho: string): boolean {
  const pilha = (router as unknown as { stack?: { route?: { path?: unknown; methods?: Record<string, boolean> } }[] }).stack ?? [];
  return pilha.some((l) => l.route?.path === caminho && !!l.route.methods?.post);
}

/** O router já tem um GET exatamente neste caminho? (camadas de rota do Express) */
function jaTemGet(router: Router, caminho: string): boolean {
  const pilha = (router as unknown as { stack?: { route?: { path?: unknown; methods?: Record<string, boolean> } }[] }).stack ?? [];
  return pilha.some((l) => l.route?.path === caminho && !!l.route.methods?.get);
}

/**
 * Todas as linhas da lista (sem página nem ordem) que passam pelos filtros de coluna da query, com a `selecao` pedida sobre `x`. Para
 * ações em lote que precisam respeitar exatamente o filtro que a pessoa vê na tela (ex.: "Fechar Todos" das RATs).
 */
export async function linhasFiltradasDaLista(lista: ListaConsultavel, q: Record<string, unknown>, selecao: Prisma.Sql) {
  const montar = montarDe(lista);
  const { colunas, filtros } = await prepararColunasConsulta(executar, lista.colunas, q, montar(lista.colunas));
  return (await executar(montar(colunas)(filtros)(selecao))).map(limpar);
}

/** Teto de linhas de uma exportação CSV (uma lista de tela nunca chega perto; é guarda contra filtro vazio numa tabela enorme). */
const LIMITE_CSV = 50000;
/** Teto de linhas do relatório impresso (papel: acima disso a pessoa deve filtrar ou exportar para o Excel). */
const LIMITE_IMPRESSAO = 5000;

export function registrarListaConsultavel(
  router: Router,
  caminho: string,
  ler: (req: Request) => ListaConsultavel | Promise<ListaConsultavel>,
  rotulo: string,
) {
  const sub = (s: string) => (caminho === "/" ? s : `${caminho}${s}`);
  // Rota GET já registrada em `/resumo` ou `/valores` responde no lugar da lista (o Express atende a primeira): falha ao subir, não em
  // silêncio na tela. Aconteceu em Notas de Saída (29/10/2026): o `/resumo` antigo dos KPIs engolia o resumo do rodapé. O caminho da própria
  // lista fica de fora: há rota antes dela de propósito, que só trata `formato=csv` e chama next() (fluxo de caixa operacional).
  for (const p of [sub("/resumo"), sub("/valores"), sub("/campos"), sub("/grupos")]) {
    if (jaTemGet(router, p)) throw new Error(`registrarListaConsultavel(${rotulo}): GET ${p} já existe neste router`);
  }

  router.get(caminho, async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const lista = await ler(req);
      const page = lerInteiro(q.page, 1, 1, 100000);
      const pageSize = lerInteiro(q.pageSize, lista.pageSizePadrao ?? 50, 1, lista.paginaMaxima ?? MAX_PAGINA);
      const { colunas, problemas, filtros, ordem } = await prepararColunasConsulta(executar, lista.colunas, q, montarDe(lista)(lista.colunas));
      // Com `caminho`: só as linhas de um grupo do agrupamento (o TOTAL das calculadas continua sobre o filtro inteiro).
      const consulta = montarDe(lista, condicoesDoCaminho(colunas, lerCaminhoConsulta(colunas, q)))(colunas)(filtros);
      const pedidos = (lista.totais ?? []).map((coluna) => ({ coluna, funcao: "soma" as const }));
      const [linhas, resumo] = await Promise.all([
        executar(Prisma.sql`${consulta(Prisma.sql`x.*${selecaoCalculadas(colunas)}`)}
          ORDER BY ${ordenacaoSql(colunas, ordem, lista.ordemPadrao)} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
        executar(resumoSql(colunas, pedidos, consulta)),
      ]);
      const r = respostaDoResumo(resumo[0], pedidos);
      res.json({
        colunas: descreverColunas(colunas),
        calculadasComProblema: problemas,
        itens: lista.decorar ? await lista.decorar(linhas.map(limpar)) : linhas.map(limpar),
        total: r.linhas,
        totais: Object.fromEntries(pedidos.map((p) => [p.coluna, Number(r.valores[`${p.coluna}:soma`] ?? 0)])),
        page,
        pageSize,
      });
    } catch (erro) {
      erroHttp(res, erro, rotulo);
    }
  });

  router.get(sub("/resumo"), async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const lista = await ler(req);
      const { colunas, filtros } = await prepararColunasConsulta(executar, lista.colunas, q, montarDe(lista)(lista.colunas));
      const pedidos = lerResumoConsulta(colunas, q);
      const montar = montarDe(lista, condicoesDoCaminho(colunas, lerCaminhoConsulta(colunas, q)));
      const [linha] = await executar(resumoSql(colunas, pedidos, montar(colunas)(filtros)));
      res.json(respostaDoResumo(linha, pedidos));
    } catch (erro) {
      erroHttp(res, erro, `${rotulo}-resumo`);
    }
  });

  // Grupos de uma coluna (`coluna`) dentro do `caminho`, paginados, com a quantidade e o resumo do rodapé (`resumo`) de cada um. A ordem segue a
  // da coluna em `ordem` (se a pessoa ordenou por ela); senão crescente. Vazio por último.
  router.get(sub("/grupos"), async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const lista = await ler(req);
      const page = lerInteiro(q.page, 1, 1, 100000);
      const pageSize = lerInteiro(q.pageSize, lista.pageSizePadrao ?? 50, 1, lista.paginaMaxima ?? MAX_PAGINA);
      const { colunas, filtros, ordem } = await prepararColunasConsulta(executar, lista.colunas, q, montarDe(lista)(lista.colunas));
      const caminho = lerCaminhoConsulta(colunas, q);
      const coluna = lerColunaDoGrupo(colunas, q, caminho);
      const pedidos = lerResumoConsulta(colunas, q);
      const montar = montarDe(lista, condicoesDoCaminho(colunas, caminho))(colunas)(filtros);
      const sql = gruposSql(colunas, pedidos, coluna, montar, {
        direcao: ordem.find((o) => o.coluna === coluna.nome)?.direcao === "desc" ? "desc" : "asc",
        limite: pageSize,
        deslocamento: (page - 1) * pageSize,
      });
      const [linhas, [total]] = await Promise.all([executar(sql.grupos), executar(sql.total)]);
      res.json({ coluna: coluna.nome, grupos: linhas.map((l) => respostaDoGrupo(l, pedidos)), total: Number(total?.grupos ?? 0), page, pageSize });
    } catch (erro) {
      erroHttp(res, erro, `${rotulo}-grupos`);
    }
  });

  router.get(sub("/valores"), async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const lista = await ler(req);
      const { colunas } = lerCalculadasConsulta(lista.colunas, q);
      const { filtros } = lerFiltrosEOrdemConsulta(colunas, q);
      res.json(
        await valoresDaColunaSql(executar, colunas, typeof q.coluna === "string" ? q.coluna : "", {
          com: lista.com,
          de: de(lista),
          base: [],
          filtros,
          termo: typeof q.termo === "string" ? q.termo : "",
        }),
      );
    } catch (erro) {
      erroHttp(res, erro, `${rotulo}-valores`);
    }
  });

  // Catálogo dos campos que a pessoa pode ligar como coluna (só listas com `fontes`): a tela chama quando abre "Mais campos" ou quando já tem
  // campos ligados (para os títulos). O título vem do dicionário do Senior; sem ele, o nome do campo.
  router.get(sub("/campos"), async (req, res) => {
    try {
      const lista = await ler(req);
      const fontes = lista.fontes ?? [];
      res.json({
        fontes: await Promise.all(
          fontes.map(async (f) => {
            const titulos = await titulosDaTabela(f.tabela);
            return {
              id: f.id,
              titulo: f.titulo,
              campos: catalogoDaFonte(f).map((c) => ({
                nome: c.nome,
                tipo: c.tipo,
                titulo: titulos[c.coluna] ?? c.campo,
                descritivo: c.coluna in titulos,
                ...(c.dominio ? { dominio: c.dominio } : {}),
              })),
            };
          }),
        ),
      });
    } catch (erro) {
      erroHttp(res, erro, `${rotulo}-campos`);
    }
  });

  // Exportação e impressão: TODAS as linhas do filtro atual (não só a página), na ordem pedida, com as colunas que a pessoa deixou visíveis
  // (`colunasCsv`, na ordem da tela) e os títulos da tela (`cabecalhos`, JSON { nome: título }). Mesma consulta e mesmos filtros da lista.
  async function linhasExportadas(req: Request, limite: number) {
    const q = req.query as Record<string, unknown>;
    const lista = await ler(req);
    const montar = montarDe(lista);
    const { colunas, filtros, ordem } = await prepararColunasConsulta(executar, lista.colunas, q, montar(lista.colunas));
    const linhas = (
      await executar(Prisma.sql`${montar(colunas)(filtros)(Prisma.sql`x.*${selecaoCalculadas(colunas)}`)}
        ORDER BY ${ordenacaoSql(colunas, ordem, lista.ordemPadrao)} LIMIT ${limite + 1}`)
    ).map(limpar);
    const truncado = linhas.length > limite;
    if (truncado) linhas.length = limite;

    const porNome = new Map(colunas.map((c) => [c.nome, c]));
    const { nomes, tituloDe } = colunasDaExportacao(q, (n) => porNome.has(n), lista.colunas.map((c) => c.nome));
    return { lista, linhas, nomes, porNome, tituloDe, truncado };
  }

  if (!jaTemGet(router, sub("/csv"))) {
    router.get(sub("/csv"), async (req, res) => {
      try {
        const { linhas, nomes, porNome, tituloDe } = await linhasExportadas(req, LIMITE_CSV);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${rotulo.replace(/[^a-z0-9_-]/gi, "_")}_${Date.now()}.csv"`);
        // BOM + ponto e vírgula + vírgula decimal: abre direto no Excel em português (consultas/csv.ts).
        res.send(montarCsv(nomes, tituloDe, (n) => porNome.get(n), linhas));
      } catch (erro) {
        erroHttp(res, erro, `${rotulo}-csv`);
      }
    });
  }

  // A mesma exportação em .xlsx (consultas/xlsx.ts), com os tipos do Excel e a linha de total das colunas que a lista já soma.
  if (!jaTemGet(router, sub("/xlsx"))) {
    router.get(sub("/xlsx"), async (req, res) => {
      try {
        const { lista, linhas, nomes, porNome, tituloDe } = await linhasExportadas(req, LIMITE_CSV);
        const arquivo = await montarXlsx({ nomes, tituloDe, colunaDe: (n) => porNome.get(n), linhas, totais: lista.totais, aba: rotulo });
        res.setHeader("Content-Type", TIPO_XLSX);
        res.setHeader("Content-Disposition", `attachment; filename="${rotulo.replace(/[^a-z0-9_-]/gi, "_")}_${Date.now()}.xlsx"`);
        res.send(arquivo);
      } catch (erro) {
        erroHttp(res, erro, `${rotulo}-xlsx`);
      }
    });
  }

  // Relatório impresso (06/11/2026): as mesmas linhas da exportação, em JSON, só com as colunas visíveis (título e tipo de cada uma, para a
  // página formatar) e a soma das colunas de total da lista. Até LIMITE_IMPRESSAO linhas; acima disso volta `truncado` e a página avisa.
  if (!jaTemGet(router, sub("/impressao"))) {
    router.get(sub("/impressao"), async (req, res) => {
      try {
        // `completo=1` (PDF): sem o corte de 5.000 do relatório de tela, vale o teto do CSV (50.000, na prática todas as linhas).
        const limite = (req.query as Record<string, unknown>).completo === "1" ? LIMITE_CSV : LIMITE_IMPRESSAO;
        const { lista, linhas, nomes, porNome, tituloDe, truncado } = await linhasExportadas(req, limite);
        const totais = Object.fromEntries(
          (lista.totais ?? []).map((c) => [c, Math.round(linhas.reduce((soma, l) => soma + (Number(l[c]) || 0), 0) * 100) / 100])
        );
        // Detalhe por linha (opcional, só quando a lista declara `detalheImpressao` e a tela pediu): sub-linhas com valores por NOME de coluna.
        const detalhes = lista.detalheImpressao ? await lista.detalheImpressao(linhas, req) : undefined;
        res.json({
          colunas: nomes.map((n) => ({ nome: n, titulo: tituloDe(n), tipo: porNome.get(n)?.tipo ?? "texto", ...(porNome.get(n)?.formato ? { formato: porNome.get(n)!.formato } : {}) })),
          linhas: linhas.map((l) => Object.fromEntries(nomes.map((n) => [n, l[n] ?? null]))),
          ...(detalhes ? { detalhes } : {}),
          total: linhas.length,
          truncado,
          limite,
          totais,
        });
      } catch (erro) {
        erroHttp(res, erro, `${rotulo}-impressao`);
      }
    });
  }

  // PDF (06/11/2026): o mesmo relatório do "Imprimir" (página /relatorio/lista/:id), gerado no servidor com Chromium e SEM o corte de linhas
  // (completo=1). O corpo traz o título, os parâmetros da exportação (filtros da tela, filtros e ordem por coluna, colunas visíveis e títulos),
  // a orientação e o tema. A url da lista vem do próprio router (nunca do corpo), e a página consulta /impressao com o token de quem pediu:
  // o escopo é o da lista.
  if (!jaTemPost(router, sub("/pdf"))) {
    router.post(sub("/pdf"), async (req, res) => {
      try {
        const corpo = (req.body ?? {}) as Record<string, unknown>;
        const titulo = typeof corpo.titulo === "string" && corpo.titulo.trim() ? corpo.titulo.trim().slice(0, 120) : rotulo;
        const bruto = corpo.params && typeof corpo.params === "object" ? (corpo.params as Record<string, unknown>) : {};
        const params: Record<string, string | number | boolean> = {};
        for (const [k, v] of Object.entries(bruto)) {
          if ((typeof v === "string" && v.length <= 5000) || typeof v === "number" || typeof v === "boolean") params[k] = v;
        }
        const orientacao = corpo.orientacao === "retrato" ? "retrato" : "paisagem";
        const tema = corpo.tema === "escuro" ? "escuro" : "claro";
        const id = `pdf${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        const espec = { titulo, url: `/api${req.baseUrl}${sub("")}`, params, criadoEm: Date.now() };
        const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
        const pdf = await gerarPdfDaPagina(`/relatorio/lista/${id}?orientacao=${orientacao}&tema=${tema}&completo=1`, token, {
          [`caxhub-relatorio-lista:${id}`]: JSON.stringify(espec),
        });
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${rotulo.replace(/[^a-z0-9_-]/gi, "_")}_${Date.now()}.pdf"`);
        res.send(pdf);
      } catch (erro) {
        if (erro instanceof RelatorioPdfError) {
          console.error(`[lista:${rotulo}-pdf]`, erro.message);
          res.status(erro.status).json({ error: erro.message });
          return;
        }
        erroHttp(res, erro, `${rotulo}-pdf`);
      }
    });
  }
}
