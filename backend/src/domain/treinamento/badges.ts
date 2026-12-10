import { normalizarNome } from "../vinculoConsultor";
import { Celula, texto } from "./relatorioSenior";

// Matriz de certificações do DHO (Certificações.xlsx, aba "Atualizadas") → catálogo de badges. Funções PURAS, com teste.
// Formato: blocos ("Certificação ERP", "Certificação HCM", ...) com o título repetido nas células mescladas, um cabeçalho
// "Badge | Módulo | Prova | Colaborador...", e linhas Badge | Módulo | Prova | (apelido, status A/V/R, validade) × N.
// O status por pessoa da matriz NÃO é gravado (a fonte é a Senior): serve só para o relatório de divergência do script.

export interface ProvaDaMatriz {
  bloco: string;
  badge: string;
  modulo: string;
  prova: string;
  semLiberacao: boolean;
  pessoas: { apelido: string; status: string | null; validade: string | null }[];
}

const limpa = (c: Celula) => texto(c)?.replace(/\s+/g, " ").trim() ?? null;

export function lerMatrizDeBadges(linhas: Celula[][]): ProvaDaMatriz[] {
  const r: ProvaDaMatriz[] = [];
  let bloco = "";
  for (const l of linhas) {
    const [a, b, c] = [limpa(l[0]), limpa(l[1]), limpa(l[2])];
    if (!a) continue;
    if (a === "Badge" && b === "Módulo") continue;
    if (a === b && b === c) {
      bloco = a;
      continue;
    }
    if (!c || !bloco) continue;
    const pessoas: ProvaDaMatriz["pessoas"] = [];
    for (let k = 3; k + 2 < l.length + 2; k += 3) {
      const apelido = limpa(l[k]);
      if (!apelido) continue;
      pessoas.push({ apelido, status: limpa(l[k + 1]), validade: dataDaMatriz(l[k + 2]) });
    }
    r.push({ bloco, badge: a, modulo: b ?? "", prova: c.replace(/\(\s*não há liberação\s*\)/i, "").trim(), semLiberacao: /não há liberação/i.test(c), pessoas });
  }
  return r;
}

/** Validade da matriz: "31/12/26", "31/12/2026", "2027-11-10" ou Date. */
function dataDaMatriz(c: Celula): string | null {
  if (c instanceof Date) return c.toISOString().slice(0, 10);
  const s = limpa(c);
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/.exec(s);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2]}-${m[1]}`;
  return null;
}

// ─── Casamento prova da matriz → trilha da Universidade Corporativa ──────────────────────────────────────────────────────────

const RUIDO = new Set(["erp", "senior", "hcm", "aplicativos", "ferramentas", "e", "de", "do", "da", "das", "dos", "a", "o", "as", "os", "prova", "pro", "grs", "foco", "para"]);
const CONTEXTO = new Set(["x", "xt"]);

function palavras(s: string): string[] {
  const n = normalizarNome(s.replace(/\be[\s-]+social\b/gi, "esocial"));
  return n
    .split(" ")
    .filter(Boolean)
    .map((p) => (p.length > 3 && p.endsWith("s") ? p.slice(0, -1) : p)); // plural simples: relatórios = relatório
}
const significativas = (s: string) => new Set(palavras(s).filter((p) => !RUIDO.has(p) && !CONTEXTO.has(p)));
const contexto = (s: string) => new Set(palavras(s).filter((p) => CONTEXTO.has(p)));

/**
 * A trilha cujo nome contém todas as palavras significativas da prova (e o "X"/"XT" da prova, se houver), com o menor número de palavras a
 * mais. Empate desfeito pelo "X"/"XT" do nome do badge ("Gestão de Riscos e Segurança XT" → trilha GRS XT). Ainda empatado = null.
 */
export function casarProvaComTrilha<T extends { id: number; nome: string }>(prova: string, badge: string, trilhas: T[]): T | null {
  const sig = significativas(prova);
  if (sig.size === 0) return null;
  const ctx = contexto(prova);
  const candidatas = trilhas
    .map((t) => ({ t, sig: significativas(t.nome), ctx: contexto(t.nome) }))
    .filter((c) => [...sig].every((p) => c.sig.has(p)) && [...ctx].every((p) => c.ctx.has(p)))
    .map((c) => ({ ...c, extras: [...c.sig].filter((p) => !sig.has(p)).length }));
  if (!candidatas.length) return null;
  const menor = Math.min(...candidatas.map((c) => c.extras));
  let melhores = candidatas.filter((c) => c.extras === menor);
  if (melhores.length > 1) {
    const doBadge = contexto(badge);
    const preferida = doBadge.has("xt") ? "xt" : doBadge.has("x") ? "x" : null;
    if (preferida) melhores = melhores.filter((c) => c.ctx.has(preferida));
    else melhores = melhores.filter((c) => c.ctx.size === 0);
  }
  return melhores.length === 1 ? melhores[0].t : null;
}
