import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BarrasH, Colunas, Ponte, Rosca } from "./graficos";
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
