// Catálogo de badges do Treinamento a partir da matriz do DHO (Certificações.xlsx, aba "Atualizadas"). Carga ÚNICA (depois o catálogo
// muda pouco e a trilha de cada prova se acerta na tela Treinamento › Badges).
//
// Rodar: node -r ts-node/register/transpile-only scripts/importar-badges-treinamento.ts "<Certificações.xlsx>" [--gravar]
// Sem --gravar é ENSAIO: mostra o casamento prova → trilha e as divergências entre o status da matriz (A/V/R) e a Senior, sem gravar.
// Rodar DEPOIS de importar o relatório da Universidade Corporativa (as trilhas vêm de lá). Reexecutar não duplica (badge por bloco+nome,
// prova por badge+módulo+prova) e não troca a trilha de uma prova que já tem trilha (o DHO pode ter acertado à mão).
import "dotenv/config";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/db/prisma";
import { casarProvaComTrilha, lerMatrizDeBadges } from "../src/domain/treinamento/badges";
import { linhasDoXlsx } from "../src/domain/treinamento/xlsx";
import { normalizarNome } from "../src/domain/vinculoConsultor";
import { situacaoDaCertificacao } from "../src/domain/treinamento/relatorioSenior";
import { hojeIso } from "../src/domain/eficienciaAcoes";

async function main() {
  const arquivo = process.argv[2];
  const gravar = process.argv.includes("--gravar");
  if (!arquivo) throw new Error('Informe o arquivo: scripts/importar-badges-treinamento.ts "<Certificações.xlsx>" [--gravar]');

  const provas = lerMatrizDeBadges(await linhasDoXlsx(arquivo, 30, "Atualizadas"));
  const trilhas = await prisma.treinamentoTrilha.findMany({ select: { id: true, nome: true } });
  if (!trilhas.length) throw new Error("Nenhuma trilha no banco: importe antes o relatório da Universidade Corporativa (Treinamento › Importar).");

  console.log(`${gravar ? "GRAVANDO" : "ENSAIO"}: ${provas.length} provas em ${new Set(provas.map((p) => `${p.bloco}|${p.badge}`)).size} badges\n`);
  const casadas = provas.map((p) => ({ ...p, trilha: p.semLiberacao ? null : casarProvaComTrilha(p.prova, p.badge, trilhas) }));
  for (const p of casadas) {
    const marca = p.semLiberacao ? "—  (não há liberação)" : p.trilha ? `→ ${p.trilha.nome}` : "?  SEM TRILHA (acertar na tela)";
    console.log(`  [${p.bloco}] ${p.badge} › ${p.prova} ${marca}`);
  }
  const semTrilha = casadas.filter((p) => !p.semLiberacao && !p.trilha).length;
  console.log(`\nCasadas: ${casadas.filter((p) => p.trilha).length} | sem trilha: ${semTrilha} | sem liberação: ${casadas.filter((p) => p.semLiberacao).length}`);

  // Divergência matriz × Senior: apelido → aluno pelo primeiro nome (prefixo), só quando há UM aluno que casa.
  const alunos = await prisma.treinamentoAluno.findMany({ select: { id: true, nome: true } });
  const porApelido = (apelido: string) => {
    const a = normalizarNome(apelido);
    const achados = alunos.filter((x) => normalizarNome(x.nome).split(" ")[0].startsWith(a));
    return achados.length === 1 ? achados[0] : null;
  };
  const certs = await prisma.$queryRaw<{ alunoId: number; trilhaId: number; certificado: boolean; equivalencia: boolean; validade: string | null }[]>(Prisma.sql`
    SELECT aluno_id AS "alunoId", trilha_id AS "trilhaId", certificado, equivalencia, to_char(validade, 'YYYY-MM-DD') AS validade
    FROM treinamento_certificacoes WHERE NOT removida_no_relatorio`);
  const hoje = hojeIso();
  const divergencias: string[] = [];
  const apelidosSemAluno = new Set<string>();
  for (const p of casadas) {
    if (!p.trilha) continue;
    for (const pessoa of p.pessoas) {
      const aluno = porApelido(pessoa.apelido);
      if (!aluno) {
        apelidosSemAluno.add(pessoa.apelido);
        continue;
      }
      const c = certs.find((x) => x.alunoId === aluno.id && x.trilhaId === p.trilha!.id);
      const sit = c ? situacaoDaCertificacao({ ...c, ultimaSituacao: null }, hoje) : "sem registro";
      const valida = sit === "vigente" || sit === "vencendo" || sit === "equivalencia";
      if (pessoa.status === "A" && !valida) divergencias.push(`${aluno.nome} · ${p.prova}: matriz diz Aprovado, Senior diz ${sit}`);
      else if (pessoa.status === "A" && c?.validade && pessoa.validade && c.validade !== pessoa.validade)
        divergencias.push(`${aluno.nome} · ${p.prova}: validade na matriz ${pessoa.validade}, na Senior ${c.validade}`);
      else if (pessoa.status !== "A" && valida) divergencias.push(`${aluno.nome} · ${p.prova}: matriz diz ${pessoa.status ?? "?"}, Senior diz ${sit}`);
    }
  }
  console.log(`\nDivergências matriz × Senior (${divergencias.length}):`);
  for (const d of divergencias) console.log(`  - ${d}`);
  if (apelidosSemAluno.size) console.log(`Apelidos sem aluno único na Senior: ${[...apelidosSemAluno].join(", ")}`);

  if (!gravar) {
    console.log("\nENSAIO: nada gravado. Rode com --gravar para gravar o catálogo.");
    return;
  }
  const ordemBadge = new Map<string, number>();
  for (const p of casadas) if (!ordemBadge.has(`${p.bloco}|${p.badge}`)) ordemBadge.set(`${p.bloco}|${p.badge}`, ordemBadge.size);
  let criadas = 0;
  let trilhasDefinidas = 0;
  await prisma.$transaction(async (tx) => {
    for (const [i, p] of casadas.entries()) {
      const badge = await tx.treinamentoBadge.upsert({
        where: { bloco_nome: { bloco: p.bloco, nome: p.badge } },
        update: { ordem: ordemBadge.get(`${p.bloco}|${p.badge}`)! },
        create: { bloco: p.bloco, nome: p.badge, ordem: ordemBadge.get(`${p.bloco}|${p.badge}`)! },
      });
      const chave = { badgeId_modulo_prova: { badgeId: badge.id, modulo: p.modulo, prova: p.prova } };
      const existente = await tx.treinamentoBadgeProva.findUnique({ where: chave });
      if (!existente) {
        await tx.treinamentoBadgeProva.create({ data: { badgeId: badge.id, modulo: p.modulo, prova: p.prova, ordem: i, semLiberacao: p.semLiberacao, trilhaId: p.trilha?.id ?? null } });
        criadas++;
        if (p.trilha) trilhasDefinidas++;
      } else if (existente.trilhaId == null && p.trilha) {
        await tx.treinamentoBadgeProva.update({ where: { id: existente.id }, data: { trilhaId: p.trilha.id } });
        trilhasDefinidas++;
      }
    }
  });
  console.log(`\nGRAVADO: ${criadas} provas novas, ${trilhasDefinidas} trilhas definidas.`);
}

main()
  .catch((e) => {
    console.error("\nERRO:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
