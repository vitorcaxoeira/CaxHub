import ExcelJS from "exceljs";
import { readFile } from "fs/promises";
import JSZip from "jszip";
import { Celula } from "./relatorioSenior";

const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
const escaparXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Tira os blocos CDATA do XML das planilhas (11/12/2026). O relatório da Senior passou a gravar cada texto como `<t><![CDATA[...]]></t>` e o
 * ExcelJS 4.4.0 ignora CDATA (o parser dele só escuta texto comum), então TODA célula de texto chegava vazia e a importação recusava o arquivo.
 * O texto vira XML comum, escapado. Sem CDATA, devolve o mesmo buffer (nada é regravado).
 */
export async function semCdata(arquivo: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(arquivo);
  const partes = Object.keys(zip.files).filter((n) => /^xl\/(worksheets\/[^/]+|sharedStrings)\.xml$/.test(n));
  let mudou = false;
  for (const nome of partes) {
    const xml = await zip.file(nome)!.async("string");
    if (!xml.includes("<![CDATA[")) continue;
    zip.file(nome, xml.replace(CDATA, (_, conteudo: string) => escaparXml(conteudo)));
    mudou = true;
  }
  return mudou ? zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }) : arquivo;
}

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
  const bruto = typeof arquivo === "string" ? await readFile(arquivo) : arquivo;
  // O tipo do ExcelJS espera o Buffer antigo do Node; o conteúdo é o mesmo.
  await wb.xlsx.load((await semCdata(bruto)) as unknown as ArrayBuffer);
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
