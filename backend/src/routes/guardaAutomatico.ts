// Trava do disparo AUTOMÁTICO de um lote (`automatico: true` no corpo), trazida do CaxHub_Dash em 11/12/2026 com o "Atualizar automaticamente"
// (frontend components/ui/atualizacaoAutomatica). Cedo demais, responde 200 "recente" sem consultar a origem. O clique no botão não traz a
// marca e passa direto. `chaveDoLote` diz de quem é o lote (no Dash era a tela; aqui pode depender de quem pede, ex.: o time do gestor).
import type { NextFunction, Request, Response } from "express";
import { esperaDoAutomatico } from "../sync/atualizacaoEtapas";

export function guardaAutomatico<R extends Request>(chaveDoLote: (req: R) => Promise<string>, ultimaAtualizacao: (chave: string) => Promise<string | null>) {
  return async (req: R, res: Response, next: NextFunction): Promise<void> => {
    if (req.body?.automatico !== true) return next();
    try {
      const chave = await chaveDoLote(req);
      const esperaMs = await esperaDoAutomatico(chave, () => ultimaAtualizacao(chave));
      if (esperaMs === 0) return next();
      res.json({ status: "recente", esperaMs, proximaLiberacaoEm: new Date(Date.now() + esperaMs).toISOString() });
    } catch (error) {
      // Sem permissão (ou outra recusa com status), o próprio disparo responde com a mensagem certa.
      if (error instanceof Error && typeof (error as { status?: unknown }).status === "number") return next();
      console.error("[guarda-automatico] não conferiu o intervalo da atualização automática:", error instanceof Error ? error.message : error);
      res.status(500).json({ error: "Não foi possível conferir a última atualização da tela" });
    }
  };
}
