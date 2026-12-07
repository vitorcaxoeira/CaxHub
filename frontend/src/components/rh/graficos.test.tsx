import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BarrasH, Colunas, LinhaDoTempo, Ponte, Rosca } from "./graficos";
import { grupoAbre } from "./ModalOrigemRh";

// Clique dos gráficos que abre os dados de origem: só o item com ação vira botão; sem `aoClicar`, o gráfico fica como era.

const abrir = () => undefined;
const botoes = (html: string) => (html.match(/<button/g) ?? []).length;

describe("gráficos clicáveis", () => {
  const itens = [
    { rotulo: "Analista", valor: 5 },
    { rotulo: "Demais (grupos com menos de 3)", valor: 4 },
  ];

  it("barra vira botão só quando o item abre algo", () => {
    expect(botoes(renderToStaticMarkup(<BarrasH itens={itens} />))).toBe(0);
    const html = renderToStaticMarkup(<BarrasH itens={itens} aoClicar={(i) => (grupoAbre(i.rotulo) ? abrir : undefined)} />);
    expect(botoes(html)).toBe(1);
    expect(html).toContain("Analista: 5. Ver os dados de origem");
  });

  it("lista longa rola dentro do card sem perder nenhuma barra", () => {
    const muitos = Array.from({ length: 34 }, (_, i) => ({ rotulo: `Cargo ${i + 1}`, valor: 34 - i }));
    const html = renderToStaticMarkup(<BarrasH itens={muitos} linhasVisiveis={12} />);
    expect((html.match(/<li/g) ?? []).length).toBe(34);
    expect(html).toContain("overflow-y-auto");
    expect(renderToStaticMarkup(<BarrasH itens={muitos.slice(0, 12)} linhasVisiveis={12} />)).not.toContain("overflow-y-auto");
  });

  it("rolagem é o padrão: barras acima de 10 e legenda da rosca acima de 8", () => {
    const itens = (n: number) => Array.from({ length: n }, (_, i) => ({ rotulo: `Grupo ${i + 1}`, valor: n - i }));
    expect(renderToStaticMarkup(<BarrasH itens={itens(11)} />)).toContain("overflow-y-auto");
    expect(renderToStaticMarkup(<BarrasH itens={itens(10)} />)).not.toContain("overflow-y-auto");
    const rosca = renderToStaticMarkup(<Rosca itens={itens(9)} />);
    expect(rosca).toContain("overflow-y-auto");
    expect((rosca.match(/<li/g) ?? []).length).toBe(9);
    expect(renderToStaticMarkup(<Rosca itens={itens(8)} />)).not.toContain("overflow-y-auto");
  });

  it("fatia e legenda da rosca", () => {
    expect(botoes(renderToStaticMarkup(<Rosca itens={itens} />))).toBe(0);
    expect(botoes(renderToStaticMarkup(<Rosca itens={itens} aoClicar={(i) => (grupoAbre(i.rotulo) ? abrir : undefined)} />))).toBe(1);
  });

  it("mês das colunas", () => {
    const pontos = [
      { rotulo: "jan/26", valores: [2, 1] },
      { rotulo: "fev/26", valores: [3, 0] },
    ];
    const series = [
      { nome: "Admissões", cor: "primary" as const },
      { nome: "Desligamentos", cor: "destructive" as const },
    ];
    expect(renderToStaticMarkup(<Colunas pontos={pontos} series={series} />)).not.toContain('role="button"');
    const html = renderToStaticMarkup(<Colunas pontos={pontos} series={series} aoClicar={(i) => (i === 0 ? abrir : undefined)} />);
    expect(html.match(/role="button"/g)?.length).toBe(1);
    expect(html).toContain("jan/26: ver os dados de origem");
  });

  it("eixo esquerdo: compacto por padrão, e no formato pedido (horas em HH:MM)", () => {
    const pontos = [{ rotulo: "jan/26", valores: [100] }];
    const series = [{ nome: "Horas", cor: "primary" as const }];
    const padrao = renderToStaticMarkup(<Colunas pontos={pontos} series={series} />);
    expect(padrao).toContain(">25<");
    const horas = renderToStaticMarkup(<Colunas pontos={pontos} series={series} formatoEsquerdo={(v) => `${v}h`} />);
    expect(horas).toContain(">25h<");
    for (const r of ["0h", "25h", "50h", "75h", "100h"]) expect(horas).toContain(`>${r}<`);
  });

  it("degrau da ponte", () => {
    const ponte = { inicio: { rotulo: "ago", valor: 100 }, passos: [{ rotulo: "Entradas (1)", valor: 10 }], fim: { rotulo: "set", valor: 110 }, formato: String };
    expect(renderToStaticMarkup(<Ponte {...ponte} />)).not.toContain('role="button"');
    const html = renderToStaticMarkup(<Ponte {...ponte} aoClicar={(i) => (i === 1 ? abrir : undefined)} />);
    expect(html.match(/role="button"/g)?.length).toBe(1);
    expect(html).toContain("Entradas (1): ver os dados de origem");
  });

  it("o grupo 'Demais' não abre", () => {
    expect(grupoAbre("Demais (grupos com menos de 3)")).toBe(false);
    expect(grupoAbre("Demais setores")).toBe(true);
  });
});

describe("linha do tempo de férias", () => {
  const de = "2026-07-01";
  const ate = "2026-07-31";
  const faixa = (inicio: string, fim: string) => ({ inicio, fim, titulo: `${inicio} a ${fim}` });
  const barras = (html: string) => (html.match(/data-faixa/g) ?? []).length;

  it("uma linha por pessoa, com uma barra por gozo (cabeçalho do eixo não conta como pessoa)", () => {
    const itens = [
      { rotulo: "Ana", faixas: [faixa("2026-07-06", "2026-07-15"), faixa("2026-07-20", "2026-07-24")] },
      { rotulo: "Beto", faixas: [faixa("2026-07-10", "2026-07-19")] },
    ];
    const html = renderToStaticMarkup(<LinhaDoTempo de={de} ate={ate} itens={itens} />);
    expect((html.match(/<li/g) ?? []).length).toBe(3);
    expect(barras(html)).toBe(3);
  });

  it("barra cortada nas pontas perde o arredondamento, e gozo fora do período não desenha barra", () => {
    const html = renderToStaticMarkup(
      <LinhaDoTempo de={de} ate={ate} itens={[{ rotulo: "Cida", faixas: [faixa("2026-06-25", "2026-07-04"), faixa("2026-08-03", "2026-08-12")] }]} />,
    );
    expect(barras(html)).toBe(1);
    expect(html).not.toContain("rounded-l-full");
    expect(html).toContain("rounded-r-full");
  });

  it("sem pessoas mostra o aviso, e a marca de hoje só aparece dentro do período", () => {
    expect(renderToStaticMarkup(<LinhaDoTempo de={de} ate={ate} itens={[]} vazio="Ninguém de férias." />)).toContain("Ninguém de férias.");
    const itens = [{ rotulo: "Ana", faixas: [faixa("2026-07-06", "2026-07-15")] }];
    expect(renderToStaticMarkup(<LinhaDoTempo de={de} ate={ate} itens={itens} hoje="2026-07-10" />)).toContain('title="Hoje"');
    expect(renderToStaticMarkup(<LinhaDoTempo de={de} ate={ate} itens={itens} hoje="2026-09-01" />)).not.toContain('title="Hoje"');
  });
});
