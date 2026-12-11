import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { linhasDoXlsx, semCdata } from "./xlsx";

/** Um xlsx pequeno: título, aluno, um número e uma data. */
async function planilha(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Relatório");
  ws.addRow(["Certificações na Trilha por Aluno"]);
  ws.addRow(["Aluno:", "Ana & Cia <teste>"]);
  ws.addRow([null, null, null, 90, null]);
  ws.addRow([null, new Date("2026-12-31T00:00:00.000Z")]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** O mesmo arquivo com os textos como a Senior grava desde 11/12/2026: string inline dentro de CDATA (sem sharedStrings). */
async function comoASenior(xlsx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(xlsx);
  const ss = await zip.file("xl/sharedStrings.xml")!.async("string");
  const textos = [...ss.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  const nome = Object.keys(zip.files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))!;
  const xml = await zip.file(nome)!.async("string");
  zip.file(
    nome,
    xml.replace(/<c([^>]*?) t="s"([^>]*)><v>(\d+)<\/v><\/c>/g, (_, a: string, b: string, i: string) => `<c${a} t="inlineStr"${b}><is><t xml:space="preserve"><![CDATA[${textos[Number(i)]}]]></t></is></c>`),
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

test("texto em CDATA (formato novo da Senior) é lido, com & e <; número e data não mudam", async () => {
  const senior = await comoASenior(await planilha());
  assert.match(await (await JSZip.loadAsync(senior)).file("xl/worksheets/sheet1.xml")!.async("string"), /CDATA\[Certificações/);
  const linhas = await linhasDoXlsx(senior, 5);
  assert.equal(linhas[0][0], "Certificações na Trilha por Aluno");
  assert.deepEqual(linhas[1].slice(0, 2), ["Aluno:", "Ana & Cia <teste>"]);
  assert.equal(linhas[2][3], 90);
  assert.equal((linhas[3][1] as Date).toISOString().slice(0, 10), "2026-12-31");
});

test("sem CDATA, o arquivo passa intacto (mesmo buffer) e é lido como antes", async () => {
  const xlsx = await planilha();
  assert.equal(await semCdata(xlsx), xlsx);
  assert.equal((await linhasDoXlsx(xlsx, 2))[1][1], "Ana & Cia <teste>");
});
