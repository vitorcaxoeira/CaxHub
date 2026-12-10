import ExcelJS from "exceljs";
import { Celula } from "./relatorioSenior";

/** Valor "visível" da célula do ExcelJS: resultado da fórmula, texto do rich text, hyperlink pelo texto; erro vira null. */
export function valorDaCelula(v: ExcelJS.CellValue): Celula {
  if (v == null) return null;
  if (v instanceof Date || typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  const o = v as unknown as Record<string, unknown>;
  if ("result" in o) return valorDaCelula(o.result as ExcelJS.CellValue);
  if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join("");
  if (typeof o.text === "string") return o.text;
  return null;
}

/** Linhas da aba (a primeira, se não disser qual), cada uma com `colunas` células a partir da coluna A. */
export async function linhasDoXlsx(arquivo: Buffer | string, colunas = 15, aba?: string): Promise<Celula[][]> {
  const wb = new ExcelJS.Workbook();
  if (typeof arquivo === "string") await wb.xlsx.readFile(arquivo);
  // O tipo do ExcelJS espera o Buffer antigo do Node; o conteúdo é o mesmo.
  else await wb.xlsx.load(arquivo as unknown as ArrayBuffer);
  const ws = aba ? wb.getWorksheet(aba) : wb.worksheets[0];
  if (!ws) throw new Error(aba ? `A planilha não tem a aba "${aba}".` : "A planilha não tem nenhuma aba.");
  const linhas: Celula[][] = [];
  ws.eachRow({ includeEmpty: true }, (row) => {
    const r: Celula[] = [];
    for (let c = 1; c <= colunas; c++) r.push(valorDaCelula(row.getCell(c).value));
    linhas.push(r);
  });
  return linhas;
}
