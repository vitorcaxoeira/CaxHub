// Pré-preenche o complemento das vagas da Senior X (seniorx_vagas_complemento) a partir da aba "R&S" da planilha "Indicadores DHO.xlsx",
// que o DHO mantinha à mão antes do painel Pessoas › Recrutamento.
// Rodar: node -r ts-node/register/transpile-only scripts/importar-complemento-recrutamento.ts "<planilha.xlsx>" [--mapa 2=56,5=60] [--gravar]
// Sem --gravar é só ensaio: mostra o casamento linha × vaga e o que gravaria. `--mapa linha=código` fixa o casamento revisado à mão (a
// pontuação automática é conservadora e erra com título digitado diferente), e vence o automático.
//
// Casamento: cada linha da planilha (vaga, abertura, fechamento) procura a vaga da Senior X aberta até 10 dias antes ou depois, pontuando a
// diferença das datas e a semelhança do título. Só grava o casamento seguro (pontuação baixa, folga para o 2º colocado, uma vaga por linha).
// Admitido: a planilha só tem a data de admissão; ele é procurado no HCM pela data, na empresa da vaga, e só entra quando há um único
// colaborador admitido naquele dia (com mais de um, desempata pelo cargo do HCM parecido com o cargo, o título ou o nome da vaga na planilha). Vaga que já tem complemento não é alterada (o que o DHO digitou na tela vence).
// A planilha tem dado real da empresa: fica fora do repositório.
import "dotenv/config";
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/db/prisma";
import { condicoesColaborador } from "../src/domain/rh/filtros";
import { diaBr } from "../src/domain/rh/recrutamento";

const DIA = 86400000;
const JANELA_DIAS = 10;
const PONTUACAO_MAXIMA = 15;
const FOLGA_MINIMA = 5;

interface Linha {
  linha: number;
  vaga: string;
  abertura: string;
  fechamento: string | null;
  propostasFeitas: number | null;
  propostasAceitas: number | null;
  aumentoQuadro: boolean | null;
  indicacao: boolean | null;
  interna: boolean | null;
  admitidoEm: string | null;
  permanece: boolean | null;
}

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : null);
const inteiro = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
function simNao(v: unknown): boolean | null {
  const t = typeof v === "string" ? v.trim().toLowerCase() : "";
  return t === "sim" ? true : t === "não" || t === "nao" ? false : null;
}
const normalizar = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((p) => p.length > 2 && !["de", "da", "do", "em", "area", "suporte", "tecnico", "analista", "junior", "pleno"].includes(p));
function semelhanca(a: string, b: string): number {
  const x = new Set(normalizar(a));
  const y = new Set(normalizar(b));
  if (!x.size || !y.size) return 0;
  const comum = [...x].filter((p) => y.has(p)).length;
  return comum / Math.min(x.size, y.size);
}
const dias = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DIA;

async function lerPlanilha(arquivo: string): Promise<Linha[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(arquivo);
  const ws = wb.getWorksheet("R&S");
  if (!ws) throw new Error('aba "R&S" não encontrada');
  const linhas: Linha[] = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const vaga = row.getCell(1).value;
    const abertura = iso(row.getCell(2).value);
    if (typeof vaga !== "string" || !vaga.trim() || !abertura) return;
    linhas.push({
      linha: n,
      vaga: vaga.trim(),
      abertura,
      fechamento: iso(row.getCell(3).value),
      propostasFeitas: inteiro(row.getCell(4).value),
      propostasAceitas: inteiro(row.getCell(5).value),
      aumentoQuadro: simNao(row.getCell(6).value),
      indicacao: simNao(row.getCell(7).value),
      interna: simNao(row.getCell(8).value),
      admitidoEm: iso(row.getCell(9).value),
      permanece: simNao(row.getCell(10).value),
    });
  });
  return linhas;
}

async function main() {
  const [arquivo, ...flags] = process.argv.slice(2);
  if (!arquivo) throw new Error("Informe a planilha .xlsx");
  const gravar = flags.includes("--gravar");
  const iMapa = flags.indexOf("--mapa");
  const mapa = new Map<number, number>(
    iMapa >= 0
      ? (flags[iMapa + 1] ?? "").split(",").filter(Boolean).map((par) => {
          const [l, c] = par.split("=").map(Number);
          if (!Number.isInteger(l) || !Number.isInteger(c)) throw new Error(`--mapa inválido: ${par}`);
          return [l, c] as [number, number];
        })
      : [],
  );
  const linhas = await lerPlanilha(arquivo);

  const admin = await prisma.user.findFirst({ where: { role: { name: "admin" }, status: "ativo" }, orderBy: { id: "asc" }, select: { id: true } });
  if (!admin) throw new Error("sem usuário admin para registrar a autoria");
  const vagas = (
    await prisma.seniorxVaga.findMany({ where: { removidaEmSenior: null }, include: { complemento: { select: { vagaId: true } } } })
  ).map((v) => ({ ...v, aberta: diaBr(v.abertaEm), concluida: diaBr(v.concluidaEm) }));

  const fixadas = new Set(mapa.values());
  // Pontua cada par linha × vaga e escolhe o melhor de cada linha.
  const escolhas = linhas.map((l) => {
    const candidatas = vagas
      // Vaga fixada pelo --mapa para outra linha sai da disputa automática.
      .filter((v) => v.aberta && dias(v.aberta, l.abertura) <= JANELA_DIAS && !fixadas.has(v.codigo))
      .map((v) => {
        const sim = semelhanca(l.vaga, v.titulo);
        const pontos = dias(v.aberta!, l.abertura) + (l.fechamento && v.concluida ? Math.min(dias(v.concluida, l.fechamento), 30) : 10) + (1 - sim) * 20;
        return { v, pontos: Math.round(pontos * 10) / 10, sim };
      })
      .sort((a, b) => a.pontos - b.pontos);
    const fixada = mapa.get(l.linha);
    if (fixada != null) {
      const v = vagas.find((x) => x.codigo === fixada);
      if (!v) throw new Error(`--mapa: vaga ${fixada} não existe`);
      return { l, melhor: { v, pontos: 0, sim: semelhanca(l.vaga, v.titulo) }, segunda: undefined, seguro: true, revisado: true };
    }
    const [melhor, segunda] = candidatas;
    const seguro = !!melhor && melhor.pontos <= PONTUACAO_MAXIMA && (!segunda || segunda.pontos - melhor.pontos >= FOLGA_MINIMA);
    return { l, melhor, segunda, seguro, revisado: false };
  });
  // Uma vaga só pode receber uma linha: se duas linhas escolheram a mesma, nenhuma entra.
  const usos = new Map<string, number>();
  for (const e of escolhas) if (e.seguro) usos.set(e.melhor.v.id, (usos.get(e.melhor.v.id) ?? 0) + 1);

  let gravadas = 0;
  console.log(`${gravar ? "GRAVANDO" : "ENSAIO"}: ${linhas.length} linhas da aba R&S, ${vagas.length} vagas da Senior X\n`);
  for (const { l, melhor, segunda, seguro, revisado } of escolhas) {
    const cab = `L${l.linha} "${l.vaga}" ${l.abertura}→${l.fechamento ?? "aberta"}`;
    if (!melhor) {
      console.log(`✗ ${cab}: nenhuma vaga aberta ±${JANELA_DIAS} dias`);
      continue;
    }
    const alvo = `#${melhor.v.codigo} "${melhor.v.titulo.trim()}" ${melhor.v.aberta}→${melhor.v.concluida ?? "aberta"} ${melhor.v.situacao} ${revisado ? "(mapa revisado)" : `(pontos ${melhor.pontos}${segunda ? `, 2ª #${segunda.v.codigo} ${segunda.pontos}` : ""})`}`;
    if (!seguro || usos.get(melhor.v.id)! > 1) {
      console.log(`? ${cab} ~ ${alvo}: casamento incerto, não grava`);
      continue;
    }
    if (melhor.v.complemento) {
      console.log(`= ${cab} → ${alvo}: já tem complemento, não altera`);
      continue;
    }

    // Admitido: único colaborador admitido no dia, na empresa da vaga.
    let admitido: { numemp: number; tipcol: number; numcad: number; nome: string; demissao: string | null; cargo: string | null } | null = null;
    let notaAdmitido = "sem data de admissão na planilha";
    if (l.admitidoEm) {
      const achados = await prisma.$queryRaw<{ numemp: number; tipcol: number; numcad: number; nome: string; demissao: string | null; cargo: string | null }[]>(Prisma.sql`
        SELECT c.numemp, c.tipcol, c.numcad, btrim(c.nomfun) AS nome, CASE WHEN c.sitafa = 7 THEN to_char(c.datafa, 'YYYY-MM-DD') END AS demissao,
          btrim(ca.titcar) AS cargo
        FROM hcm_colaboradores c
        LEFT JOIN hcm_cargos ca ON ca.estcar = c.estcar AND ca.codcar = c.codcar
        WHERE ${condicoesColaborador({ de: "1900-01-01", ate: "2999-12-31" })} AND c.datadm = ${l.admitidoEm}::date
          ${melhor.v.empresaCodigo != null ? Prisma.sql`AND c.numemp = ${melhor.v.empresaCodigo}` : Prisma.empty}`);
      // Mais de um admitido no dia: fica o único cujo cargo do HCM se parece com o cargo da vaga, o título dela ou o nome na planilha (o cargo
      // da Senior X costuma ser genérico, "Suporte Técnico II").
      const referencias = [melhor.v.cargo, melhor.v.titulo, l.vaga].filter((r): r is string => !!r);
      const porCargo = achados
        .map((a) => ({ a, sim: a.cargo ? Math.max(...referencias.map((r) => semelhanca(a.cargo!, r))) : 0 }))
        .sort((x, y) => y.sim - x.sim);
      const desempate = achados.length > 1 && porCargo[0].sim >= 0.5 && porCargo[0].sim > porCargo[1].sim ? porCargo[0].a : null;
      if (achados.length === 1 || desempate) {
        admitido = desempate ?? achados[0];
        notaAdmitido = `admitido ${admitido.numcad} (${admitido.nome}, ${admitido.cargo ?? "sem cargo"})${desempate ? ` — desempate pelo cargo entre ${achados.length}` : ""}`;
      } else notaAdmitido = achados.length ? `${achados.length} admitidos em ${l.admitidoEm}: admitido fica em branco` : `ninguém admitido em ${l.admitidoEm} no HCM`;
    }
    const avisos: string[] = [];
    if (l.aumentoQuadro != null && (melhor.v.motivo === "STAFF_INCREASE") !== l.aumentoQuadro) avisos.push(`aumento de quadro: planilha ${l.aumentoQuadro ? "Sim" : "Não"}, Senior ${melhor.v.motivo}`);
    if (l.fechamento && melhor.v.situacao === "CANCELED") avisos.push("a planilha dá como fechada, a Senior como CANCELADA");
    const aceitas = l.propostasAceitas != null && l.propostasFeitas != null && l.propostasAceitas > l.propostasFeitas ? null : l.propostasAceitas;
    if (aceitas !== l.propostasAceitas) avisos.push("aceitas > feitas na planilha: aceitas fica em branco");

    console.log(
      `✓ ${cab} → ${alvo}\n    propostas ${l.propostasFeitas ?? "—"}/${aceitas ?? "—"}, indicação ${l.indicacao ?? "—"}, interna ${l.interna ?? "—"}, ${notaAdmitido}` +
        (avisos.length ? `\n    ! ${avisos.join("; ")}` : ""),
    );
    if (gravar) {
      await prisma.seniorxVagaComplemento.create({
        data: {
          vagaId: melhor.v.id,
          propostasFeitas: l.propostasFeitas,
          propostasAceitas: aceitas,
          indicacaoInterna: l.indicacao,
          preenchidaInternamente: l.interna,
          admitidoNumemp: admitido?.numemp ?? null,
          admitidoTipcol: admitido?.tipcol ?? null,
          admitidoNumcad: admitido?.numcad ?? null,
          observacao: `Importado da planilha "Indicadores DHO" (aba R&S, linha ${l.linha}) em ${new Date().toISOString().slice(0, 10)}.`,
          atualizadoPor: admin.id,
        },
      });
      gravadas++;
    }
  }
  console.log(`\n${gravar ? `${gravadas} complementos gravados.` : "Ensaio: nada gravado. Rode com --gravar para gravar os ✓."}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
