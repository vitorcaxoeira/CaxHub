import assert from "node:assert/strict";
import { test } from "node:test";
import { casarProvaComTrilha, lerMatrizDeBadges } from "./badges";

const TRILHAS = [
  "ERP Senior XT Estoques", "ERP Senior XT Contabilidade", "Contabilidade de Custos", "HCM Integrador", "GRS X Integrador", "HCM Integrador SST",
  "GRS XT Controle de Acesso", "GRS X Controle de Acesso", "GRS XT Integrações", "Básico de Integrações", "HCM Ferramenta Migrador eSocial",
  "Aplicativos e Ferramentas Gerador de Relatórios", "Aplicativos e Ferramentas SQL", "HCM Painel de Gestão", "HCM Gestão do Recrutamento",
  "ERP Senior XT Vendas e Faturamento", "Vendas",
].map((nome, id) => ({ id, nome }));
const casar = (prova: string, badge = "Senior Certified Teste") => casarProvaComTrilha(prova, badge, TRILHAS)?.nome ?? null;

test("prova curta casa com a trilha de nome completo", () => {
  assert.equal(casar("Estoques"), "ERP Senior XT Estoques");
  assert.equal(casar("SQL"), "Aplicativos e Ferramentas SQL");
  assert.equal(casar("Painel de Gestão "), "HCM Painel de Gestão");
  assert.equal(casar("ERP XT Vendas e Faturamento "), "ERP Senior XT Vendas e Faturamento");
});

test("menos palavras a mais vence; plural e e-Social normalizados", () => {
  assert.equal(casar("Contabilidade "), "ERP Senior XT Contabilidade");
  assert.equal(casar("Integrador HCM "), "HCM Integrador");
  assert.equal(casar("Gerador de Relatório "), "Aplicativos e Ferramentas Gerador de Relatórios");
  assert.equal(casar("Migrador E-social"), "HCM Ferramenta Migrador eSocial");
});

test("X e XT: o da prova manda; empate decide pelo badge", () => {
  assert.equal(casar("Controle de Acesso X"), "GRS X Controle de Acesso");
  assert.equal(casar("Controle de Acesso", "Certified Gestão de Riscos e Segurança XT"), "GRS XT Controle de Acesso");
  assert.equal(casar("Integrações", "Certified Gestão de Riscos e Segurança XT"), "GRS XT Integrações");
  assert.equal(casar("Integrador Senior X"), "GRS X Integrador");
});

test("sem trilha com todas as palavras: nada (o DHO acerta na tela)", () => {
  assert.equal(casar("Gestão do Recrutamento e Seleção"), null);
  assert.equal(casar("Agronegócio"), null);
});

test("lê blocos, ignora cabeçalho, separa pessoas e marca 'não há liberação'", () => {
  const linhas = [
    Array(6).fill("Certificação ERP"),
    ["Badge ", "Módulo", "Prova", "Colaborador", "Colaborador", "Colaborador"],
    ["Senior Certified Mercado ", "Mercado", "Distribuição ", "Graci ", "A", "31/12/26", null, null, null, "André ", "A", new Date("2028-11-17T00:00:00Z")],
    ["Senior Certified Mercado ", "Básicas", "ERP Básico de Finanças (Não há liberação)"],
  ];
  const r = lerMatrizDeBadges(linhas);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], {
    bloco: "Certificação ERP", badge: "Senior Certified Mercado", modulo: "Mercado", prova: "Distribuição", semLiberacao: false,
    pessoas: [{ apelido: "Graci", status: "A", validade: "2026-12-31" }, { apelido: "André", status: "A", validade: "2028-11-17" }],
  });
  assert.equal(r[1].semLiberacao, true);
  assert.equal(r[1].prova, "ERP Básico de Finanças");
});
