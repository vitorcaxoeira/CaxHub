import fs from "fs";
import path from "path";

// process.cwd() é sempre a raiz do projeto backend (tanto rodando via ts-node-dev
// quanto o build compilado em dist/), diferente de __dirname que varia entre os dois.
export const UPLOADS_DIR = path.join(process.cwd(), "uploads");

// Única subpasta de uploads servida como estático (express.static, sem auth) — avatar
// precisa carregar via <img src> puro, sem header Authorization. Todo outro upload do
// projeto continua só acessível via rota autenticada (res.download), de propósito.
export const AVATARS_DIR = path.join(UPLOADS_DIR, "avatars");

// Anexos de Solicitações de Viagem (cotações, comprovantes, vouchers) — só via rota autenticada.
export const VIAGEM_DIR = path.join(UPLOADS_DIR, "solicitacoes-viagem");

// Fotos da Gestão 5S (avaliações, observações da equipe) — só via rota autenticada.
export const CINCO_S_DIR = path.join(UPLOADS_DIR, "gestao-5s");

// Comprovantes (foto/PDF) das despesas de viagem das RATs — só via rota autenticada.
export const COMPROVANTES_RAT_DIR = path.join(UPLOADS_DIR, "comprovantes-rat");

// Evidências da apuração do Plano de Evolução (certificado, case, aprovação, competências) — só via rota autenticada.
export const PLANO_EVIDENCIAS_DIR = path.join(UPLOADS_DIR, "plano-evidencias");

export function garantirDiretorioUploads(): void {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
  fs.mkdirSync(VIAGEM_DIR, { recursive: true });
  fs.mkdirSync(CINCO_S_DIR, { recursive: true });
  fs.mkdirSync(COMPROVANTES_RAT_DIR, { recursive: true });
  fs.mkdirSync(PLANO_EVIDENCIAS_DIR, { recursive: true });
}
