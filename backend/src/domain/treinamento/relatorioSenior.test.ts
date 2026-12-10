import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assinaturaDaTrilha,
  Celula,
  emissaoPeloNome,
  lerRelatorioSenior,
  porEquivalencia,
  RelatorioInvalido,
  situacaoDaCertificacao,
  ultimaSituacao,
  ultimaTentativa,
  validadeDaTrilha,
} from "./relatorioSenior";

// Amostra no formato real do relatório (nomes fictícios). 15 colunas: Trilha, Validade da Trilha, Certificado, Aproveitamento, Forma,
// Recurso, Tipo, Nota, Situação do Aluno, Validade do Recurso, Tentativa, Nota da Tentativa, Situação na Tentativa, Realização, Validade.
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const T = "Certificações na Trilha por Aluno";
const CAB = ["Trilha", "Validade da Trilha", "Certificado na Trilha", "Aproveitamento na Trilha", "Forma de Certificação", "Recurso de Aprendizagem", "Tipo", "Nota", "Situação do Aluno", "Validade do Recurso", "Tentativa", "Nota da Tentativa", "Situação na Tentativa", "Realização da Tentativa", "Validade da Tentativa"];
const linha = (...v: Celula[]): Celula[] => [...v, ...Array(15 - v.length).fill("")];

const AMOSTRA: Celula[][] = [
  Array(15).fill(T),
  ["Unidade:", ...Array(14).fill("UNIVERSIDADE CORPORATIVA/Canal/TESTE")],
  ["Aluno:", ...Array(14).fill("Ana Teste da Silva")],
  CAB,
  linha("Compras", "", "Sim", 100, "Cursos", "Prova de Compras - Pro", "Curso", 90, "Aprovado", "", 1, 90, "Aprovado", d("2020-08-26"), d("2026-12-31")),
  // 2ª tentativa na linha de continuação (reprovou e depois passou)
  linha("Qualidade", "", "Sim", 100, "Cursos", "Prova de Qualidade - Pro", "Curso", 85, "Aprovado", "", 1, 70, "Reprovado por nota", d("2020-10-05"), ""),
  linha("", "", "", "", "", "", "", "", "", "", 2, 85, "Aprovado", d("2020-12-11"), d("2028-03-25")),
  // Trilha com dois recursos (o segundo só na coluna do recurso)
  linha("Ferramentas I", "", "Sim", 100, "Cursos", "Prova de LSP - Pro", "Curso", 100, "Aprovado", "", 1, 100, "Aprovado", d("2020-09-02"), d("2026-12-31")),
  linha("", "", "", "", "", "Prova de Importação - Pro", "Curso", 95, "Aprovado", "", 1, 95, "Aprovado", d("2020-09-02"), d("2026-12-31")),
  // Por equivalência: sem tentativa nem validade
  linha("Estoques XT", "", "Sim", 100, "Cursos", "Prova Estoques - Pro", "Curso", "", "Liberado por equivalência"),
  // Venceu: a Senior tira o "Sim"; tentativa 1 de reciclagem "Não iniciado"
  linha("Faturamento", "", "Não", 0, "", "Prova de Faturamento - Pro", "Curso", 90, "Aprovado", "", 1, 90, "Aprovado", d("2020-08-26"), d("2023-01-31")),
  linha("", "", "", "", "", "", "", "", "", "", 1, 0, "Não iniciado", d("2023-01-13"), ""),
  // Nunca tentou (situação "Não", sem tentativa)
  linha("Patrimônio", "", "Não", 0, "", "Prova de Patrimônio - Pro", "Curso", "", "Não"),
  [""],
  ["Aluno:", ...Array(14).fill("Bruno Exemplo")],
  CAB,
  linha("Contabilidade", "", "Não", 0, "", "Prova de Contabilidade - Pro", "Curso", 60, "Reprovado", "", 1, 60, "Reprovado por nota", d("2026-11-10"), ""),
];

test("lê alunos, trilhas, recursos e tentativas carregando o contexto das linhas de continuação", () => {
  const r = lerRelatorioSenior(AMOSTRA);
  assert.equal(r.unidade, "UNIVERSIDADE CORPORATIVA/Canal/TESTE");
  assert.deepEqual(r.alunos.map((a) => [a.nome, a.trilhas.length]), [["Ana Teste da Silva", 6], ["Bruno Exemplo", 1]]);
  const [compras, qualidade, ferramentas, estoques, faturamento, patrimonio] = r.alunos[0].trilhas;
  assert.equal(compras.certificado, true);
  assert.equal(compras.recursos[0].tentativas[0].validade, "2026-12-31");
  assert.equal(qualidade.recursos[0].tentativas.length, 2);
  assert.equal(ferramentas.recursos.length, 2);
  assert.equal(estoques.recursos[0].tentativas.length, 0);
  assert.equal(faturamento.recursos[0].tentativas.length, 2);
  assert.equal(patrimonio.recursos[0].situacao, "Não");
  assert.deepEqual(r.avisos, []);
});

test("validade da trilha = maior validade de tentativa APROVADA; reprovada não conta", () => {
  const [, qualidade, , estoques, faturamento] = lerRelatorioSenior(AMOSTRA).alunos[0].trilhas;
  assert.equal(validadeDaTrilha(qualidade), "2028-03-25");
  assert.equal(validadeDaTrilha(estoques), null);
  assert.equal(validadeDaTrilha(faturamento), "2023-01-31");
  assert.equal(porEquivalencia(estoques), true);
  assert.equal(ultimaTentativa(qualidade), "2020-12-11");
});

test("situação da certificação em uma data", () => {
  const hoje = "2026-12-10";
  const base = { certificado: true, equivalencia: false, ultimaSituacao: "Aprovado" };
  assert.equal(situacaoDaCertificacao({ ...base, validade: "2026-12-31" }, hoje), "vencendo");
  assert.equal(situacaoDaCertificacao({ ...base, validade: "2028-03-25" }, hoje), "vigente");
  assert.equal(situacaoDaCertificacao({ ...base, validade: "2026-12-09" }, hoje), "vencida");
  assert.equal(situacaoDaCertificacao({ ...base, validade: null, equivalencia: true }, hoje), "equivalencia");
  assert.equal(situacaoDaCertificacao({ certificado: false, equivalencia: false, validade: "2023-01-31", ultimaSituacao: "Não iniciado" }, hoje), "vencida");
  assert.equal(situacaoDaCertificacao({ certificado: false, equivalencia: false, validade: null, ultimaSituacao: "Reprovado por nota" }, hoje), "reprovada");
  assert.equal(situacaoDaCertificacao({ certificado: false, equivalencia: false, validade: null, ultimaSituacao: null }, hoje), "nao_concluida");
});

test("última situação é a da tentativa mais recente", () => {
  const [, , , , faturamento] = lerRelatorioSenior(AMOSTRA).alunos[0].trilhas;
  assert.equal(ultimaSituacao(faturamento), "Não iniciado");
});

test("assinatura muda só quando o conteúdo muda", () => {
  const a = lerRelatorioSenior(AMOSTRA).alunos[0].trilhas[0];
  const b = lerRelatorioSenior(AMOSTRA).alunos[0].trilhas[0];
  assert.equal(assinaturaDaTrilha(a), assinaturaDaTrilha(b));
  b.recursos[0].tentativas[0].nota = 91;
  assert.notEqual(assinaturaDaTrilha(a), assinaturaDaTrilha(b));
});

test("aluno repetido em dois blocos vira um só, com aviso", () => {
  const r = lerRelatorioSenior([...AMOSTRA, ["Aluno:", ...Array(14).fill("Bruno  Exemplo")], CAB, linha("Tesouraria", "", "Sim", 100, "Cursos", "Prova T", "Curso", 90, "Aprovado")]);
  assert.equal(r.alunos.length, 2);
  assert.equal(r.alunos[1].trilhas.length, 2);
  assert.match(r.avisos[0], /repetido/);
});

test("arquivo que não é o relatório é recusado", () => {
  assert.throws(() => lerRelatorioSenior([["Nome", "Valor"], ["x", 1]]), RelatorioInvalido);
  assert.throws(() => lerRelatorioSenior([Array(15).fill(T)]), RelatorioInvalido);
});

test("emissão pelo nome do arquivo da Senior (horário de Brasília)", () => {
  assert.equal(emissaoPeloNome("relatorio_certificacao_trilha_detalhado-04122026105248.xlsx")?.toISOString(), "2026-12-04T13:52:48.000Z");
  assert.equal(emissaoPeloNome("certificacoes.xlsx"), null);
});
