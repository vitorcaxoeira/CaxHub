// Importa os treinamentos de 2026 da aba "Treinamento" da planilha "Indicadores DHO.xlsx" (tabelas "Treinamentos 2026" e "Custo Real dos
// Treinamentos 2026") para Treinamento › Treinamentos (treinamento_cursos + treinamento_participantes). Fase 2 do módulo de Treinamento.
// Rodar: node -r ts-node/register/transpile-only scripts/importar-treinamentos-2026.ts "<Indicadores DHO.xlsx>" [--mapa <mapa.json>] [--gravar]
// Sem --gravar é só ensaio: mostra cada curso, os participantes casados com o HCM, as pendências e os totais × os da planilha.
//
// Como lê:
//  - "Custo Real" (colunas L–S): uma linha por curso × participante (apelido), horas (N), valor/hora digitado (O) e valor do curso (Q). O
//    valor do curso entra uma vez por curso: a soma de Q nas linhas do curso (o DHO já punha o valor só na 1ª linha). O valor/hora digitado
//    vira o valor AJUSTADO (vale por cima do sugerido, para reproduzir a planilha); o sugerido é calculado igual à tela.
//  - "Treinamentos 2026" (colunas F–J): só a modalidade (Presencial Sim/Não), casada pelo nome do curso (tolera erro de digitação).
//  - Apelido → colaborador do HCM: apelido do HCM (apefun) ou nome em que cada palavra do apelido começa uma palavra (a 1ª, a 1ª), entre os não
//    desligados (sem nenhum ativo, o único desligado: a pessoa pode ter saído depois do curso); único ou nada.
//    Participante "Comercial" (grupo) não vira pessoa: fica de aviso.
// `--mapa` (JSON): { "pessoas": { "Guilherme": "1:1:123" }, "modalidades": { "Treinamento escala 6x1": "online" } } resolve o que o
// automático não resolve; com --gravar, tudo precisa estar resolvido (curso sem modalidade ou pessoa ambígua param a gravação).
// Curso já importado (mesmo nome, ano 2026, origem planilha_2026) não é alterado: o que o DHO mexeu na tela vence.
// A planilha tem dado real da empresa: fica fora do repositório.
import "dotenv/config";
import fs from "fs";
import { prisma } from "../src/db/prisma";
import { linhasDoXlsx } from "../src/domain/treinamento/xlsx";
import { custoDoCurso, numero, type Modalidade } from "../src/domain/treinamento/cursos";
import { sugerirValorHora } from "../src/domain/treinamento/cursosDados";
import { normalizarNome } from "../src/domain/vinculoConsultor";
import { chaveColaborador, lerChaveColaborador } from "../src/domain/treinamento/vinculo";

const ANO = 2026;
const ORIGEM = "planilha_2026";
const COL = { F: 5, G: 6, H: 7, I: 8, J: 9, L: 11, M: 12, N: 13, O: 14, Q: 16, S: 18 };

interface Mapa {
  pessoas?: Record<string, string>;
  modalidades?: Record<string, Modalidade>;
}

interface ColaboradorHcm {
  numemp: number;
  tipcol: number;
  numcad: number;
  nomfun: string | null;
  apefun: string | null;
  desligado: boolean;
}

const texto = (v: unknown) => (v == null ? "" : String(v).trim());

function distancia(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function lerNumero(v: unknown, avisos: string[], onde: string): number | null {
  if (v == null || v === "") return null;
  try {
    const n = numero(v, onde);
    if (typeof v === "string") avisos.push(`${onde}: valor digitado como texto ("${v}") lido como ${n} (a planilha não somava esse valor)`);
    return n;
  } catch {
    avisos.push(`${onde}: valor "${v}" ignorado (não é número)`);
    return null;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const arquivo = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--mapa");
  if (!arquivo) throw new Error('Informe a planilha: scripts/importar-treinamentos-2026.ts "<Indicadores DHO.xlsx>" [--mapa mapa.json] [--gravar]');
  const gravar = args.includes("--gravar");
  const iMapa = args.indexOf("--mapa");
  const mapa: Mapa = iMapa >= 0 ? JSON.parse(fs.readFileSync(args[iMapa + 1], "utf8")) : {};

  const linhas = await linhasDoXlsx(arquivo, 20, "Treinamento");
  const avisos: string[] = [];

  // Modalidade pela tabela "Treinamentos 2026" (F–J).
  const modalidades = new Map<string, Modalidade>();
  for (let i = 2; i < linhas.length; i++) {
    const nome = texto(linhas[i][COL.F]);
    const pres = normalizarNome(texto(linhas[i][COL.H]));
    if (!nome || !pres) continue;
    modalidades.set(normalizarNome(nome), pres === "sim" ? "presencial" : "online");
  }
  const modalidadeDe = (curso: string): Modalidade | null => {
    const fixa = mapa.modalidades?.[curso];
    if (fixa) return fixa;
    const n = normalizarNome(curso);
    if (modalidades.has(n)) return modalidades.get(n)!;
    const perto = [...modalidades.entries()].filter(([k]) => distancia(k, n) <= 2);
    return perto.length === 1 ? perto[0][1] : null;
  };

  // Colaboradores do HCM (não desligados) para casar apelidos.
  const hcm = await prisma.$queryRaw<ColaboradorHcm[]>`
    SELECT numemp, tipcol, numcad, nomfun, apefun, (COALESCE(sitafa, 0) = 7) AS desligado FROM hcm_colaboradores WHERE removido_em_senior IS NULL`;
  const pessoaDe = (apelido: string): { k: ColaboradorHcm | null; motivo: string } => {
    const fixa = mapa.pessoas?.[apelido];
    if (fixa) {
      const k = lerChaveColaborador(fixa);
      const c = k ? hcm.find((h) => h.numemp === k.numemp && h.tipcol === k.tipcol && h.numcad === k.numcad) : undefined;
      return c ? { k: c, motivo: "mapa" } : { k: null, motivo: `mapa aponta para ${fixa}, que não existe (ou está desligado) no HCM` };
    }
    const a = normalizarNome(apelido);
    // Ativos primeiro; sem nenhum ativo, o desligado (o treinamento é de 2026, a pessoa pode ter saído depois).
    const unico = (lista: ColaboradorHcm[]) => {
      const ativos = lista.filter((h) => !h.desligado);
      return ativos.length === 1 ? ativos[0] : ativos.length === 0 && lista.length === 1 ? lista[0] : null;
    };
    const comoDesligado = (h: ColaboradorHcm, m: string) => (h.desligado ? `${m}, desligado` : m);
    const porApelido = hcm.filter((h) => h.apefun && normalizarNome(h.apefun) === a);
    const ap = unico(porApelido);
    if (ap) return { k: ap, motivo: comoDesligado(ap, "apelido do HCM") };
    // Cada palavra do apelido é começo de uma palavra do nome, na ordem ("Ana Júlia" → Ana Julia Benting; "Jéssica Fronza" → Jessica ... Fronza).
    const partes = a.split(" ").filter(Boolean);
    const casa = (nome: string) => {
      const ps = normalizarNome(nome).split(" ");
      if (!ps[0]?.startsWith(partes[0])) return false;
      let i = 1;
      for (const p of partes.slice(1)) {
        while (i < ps.length && !ps[i].startsWith(p)) i++;
        if (i++ >= ps.length) return false;
      }
      return true;
    };
    const porNome = hcm.filter((h) => casa(h.nomfun ?? ""));
    const pn = unico(porNome);
    if (pn) return { k: pn, motivo: comoDesligado(pn, "nome") };
    return { k: null, motivo: porNome.length ? `ambíguo: ${porNome.filter((h) => !h.desligado).map((h) => `${h.nomfun} (${chaveColaborador(h)})`).join(", ")}` : "ninguém com esse nome" };
  };

  // Custo Real (L–S): agrupa por curso na ordem da planilha.
  interface Part {
    apelido: string;
    horas: number | null;
    valorHora: number | null;
    k: ColaboradorHcm | null;
    motivo: string;
  }
  const cursos = new Map<string, { nome: string; valor: number; parts: Part[] }>();
  for (let i = 2; i < linhas.length; i++) {
    const l = linhas[i];
    const nome = texto(l[COL.L]);
    if (!nome || /^total|^custo total|^valor total|^investimento/i.test(nome)) continue;
    const chave = normalizarNome(nome);
    const c = cursos.get(chave) ?? { nome, valor: 0, parts: [] };
    cursos.set(chave, c);
    const onde = `linha ${i + 1} (${nome})`;
    c.valor += lerNumero(l[COL.Q], avisos, `${onde}, valor do curso`) ?? 0;
    const apelido = texto(l[COL.M]);
    if (!apelido) continue;
    if (normalizarNome(apelido) === "comercial") {
      avisos.push(`${onde}: participante "Comercial" é um grupo, não uma pessoa: cadastre os participantes na tela`);
      continue;
    }
    const { k, motivo } = pessoaDe(apelido);
    c.parts.push({ apelido, horas: lerNumero(l[COL.N], avisos, `${onde}, horas`), valorHora: lerNumero(l[COL.O], avisos, `${onde}, valor/hora`), k, motivo });
  }

  const existentes = new Set((await prisma.treinamentoCurso.findMany({ where: { ano: ANO, origem: ORIGEM }, select: { nome: true } })).map((c) => normalizarNome(c.nome)));
  let pendencias = 0;
  let tot = { horas: 0, custoHoras: 0, valorCurso: 0, investimento: 0 };
  const aGravar: { nome: string; modalidade: Modalidade; valor: number; parts: Part[] }[] = [];

  for (const [chave, c] of cursos) {
    const modalidade = modalidadeDe(c.nome);
    const ja = existentes.has(chave);
    console.log(`\n${ja ? "[JÁ IMPORTADO, não muda] " : ""}${c.nome} | ${modalidade ?? "MODALIDADE ?"} | valor do curso ${c.valor.toFixed(2)}`);
    if (!modalidade) {
      pendencias++;
      console.log(`   ✗ modalidade não achada na tabela "Treinamentos 2026": informe em mapa.modalidades["${c.nome}"]`);
    }
    // Mesmo apelido duas vezes no curso (linha duplicada da planilha): fica a primeira.
    const vistos = new Set<string>();
    const parts = c.parts.filter((p) => {
      const id = p.k ? chaveColaborador(p.k) : `?${p.apelido}`;
      if (vistos.has(id)) {
        avisos.push(`${c.nome}: ${p.apelido} repetido no curso; fica a primeira linha`);
        return false;
      }
      vistos.add(id);
      return true;
    });
    for (const p of parts) {
      if (!p.k) pendencias++;
      console.log(`   ${p.k ? "✓" : "✗"} ${p.apelido.padEnd(16)} → ${p.k ? `${p.k.nomfun} (${chaveColaborador(p.k)}, ${p.motivo})` : p.motivo} | ${p.horas ?? "—"} h × ${p.valorHora ?? "—"}`);
    }
    const custo = custoDoCurso({ valorInscricao: c.valor, valorViagem: 0, participantes: parts.map((p) => ({ horas: p.horas, valorHoraSugerido: null, valorHoraAjustado: p.valorHora })) });
    tot = { horas: tot.horas + custo.horas, custoHoras: tot.custoHoras + custo.custoHoras, valorCurso: tot.valorCurso + custo.valorCurso, investimento: tot.investimento + custo.investimento };
    if (!ja && modalidade) aGravar.push({ nome: c.nome, modalidade, valor: c.valor, parts });
  }

  const r2 = (v: number) => Math.round(v * 100) / 100;
  console.log(`\nTotais lidos: ${cursos.size} cursos | ${r2(tot.horas)} h | custo das horas ${r2(tot.custoHoras)} | valor dos cursos ${r2(tot.valorCurso)} | investimento ${r2(tot.investimento)}`);
  console.log("Planilha:     186 h | custo das horas 6675.84 | valor dos cursos 4884.69 | investimento 11560.53 (a planilha não soma valor digitado como texto)");
  if (avisos.length) console.log(`\nAvisos:\n - ${avisos.join("\n - ")}`);

  if (!gravar) {
    console.log(`\nEnsaio: nada gravado. ${pendencias ? `${pendencias} pendência(s) (✗) para resolver no --mapa antes do --gravar.` : "Tudo resolvido: rode com --gravar."}`);
    return;
  }
  if (pendencias) throw new Error(`${pendencias} pendência(s) (✗): resolva no --mapa antes de gravar.`);

  let cursosCriados = 0;
  let participantesCriados = 0;
  for (const c of aGravar) {
    const sugestoes = await Promise.all(c.parts.map((p) => sugerirValorHora(p.k!, `${ANO}-12-01`)));
    await prisma.treinamentoCurso.create({
      data: {
        nome: c.nome,
        modalidade: c.modalidade,
        ano: ANO,
        valorInscricao: c.valor,
        origem: ORIGEM,
        observacao: "Importado da planilha Indicadores DHO (aba Treinamento 2026), sem datas.",
        participantes: {
          create: c.parts.map((p, i) => ({
            numemp: p.k!.numemp,
            tipcol: p.k!.tipcol,
            numcad: p.k!.numcad,
            horas: p.horas,
            valorHoraAjustado: p.valorHora,
            valorHoraSugerido: sugestoes[i]?.valor ?? null,
            valorHoraOrigem: sugestoes[i]?.origem ?? "Sem salário no HCM nem custo-hora de consultor",
            concluido: true,
          })),
        },
      },
    });
    cursosCriados++;
    participantesCriados += c.parts.length;
  }
  console.log(`\nGravado: ${cursosCriados} cursos, ${participantesCriados} participantes.`);
}

main()
  .catch((e) => {
    console.error("\nERRO:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
