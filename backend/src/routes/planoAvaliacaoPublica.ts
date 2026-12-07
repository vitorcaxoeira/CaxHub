import { Router, Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { prisma } from "../db/prisma";
import { handleError } from "./planoEvolucaoComum";
import { carregarNomesDeConsultores } from "../domain/planoEvolucao/planoEvolucaoDados";
import { PERGUNTAS_AVALIACAO, PERGUNTA_ABERTA, estadoDoLink, hashDoToken, tokenComFormatoValido, validarResposta } from "../domain/planoEvolucao/avaliacaoCliente";

// ÚNICA rota pública do CaxHub (decisão do Vitor, 07/12/2026): o cliente do atendimento responde a Avaliação de Clientes do Plano de Evolução
// (item 6.2.1) por um link com token, sem login. Montada em /publico/avaliacao-cliente SEM requireAuth.
// Postura: o token (32 bytes aleatórios) é a única credencial e nunca é gravado (só o sha256); a resposta é aceita UMA vez; nada além do que o
// formulário precisa é devolvido (nome do consultor, nome do cliente e as perguntas: nunca valor hora, outros consultores ou dados do plano).
export const planoAvaliacaoPublicaRouter = Router();

// Só tentativa que NÃO achou um link válido gasta o limite: o cliente real nunca esbarra nele; quem adivinha token, sim.
const limiteDeFalhas = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: "Muitas tentativas. Aguarde alguns minutos e tente de novo." },
});

planoAvaliacaoPublicaRouter.use((_req: Request, res: Response, next: NextFunction) => {
  res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" });
  next();
});
planoAvaliacaoPublicaRouter.use(limiteDeFalhas);

const NAO_ENCONTRADO = { error: "Este link de avaliação não existe." };

async function carregarLink(token: unknown) {
  if (!tokenComFormatoValido(token)) return null;
  return prisma.planoAvaliacaoCliente.findUnique({ where: { tokenHash: hashDoToken(token) } });
}

function mensagemDoEstado(estado: "respondido" | "cancelado" | "expirado"): string {
  if (estado === "respondido") return "Esta avaliação já foi respondida. Obrigado!";
  if (estado === "cancelado") return "Este link de avaliação foi cancelado.";
  return "Este link de avaliação expirou. Peça um novo à Soeltech.";
}

planoAvaliacaoPublicaRouter.get("/:token", async (req, res) => {
  try {
    const link = await carregarLink(req.params.token);
    if (!link) {
      res.status(404).json(NAO_ENCONTRADO);
      return;
    }
    const estado = estadoDoLink(link, new Date());
    if (estado !== "gerado") {
      res.status(410).json({ error: mensagemDoEstado(estado), estado });
      return;
    }
    const participante = await prisma.planoParticipante.findUnique({ where: { id: link.participanteId }, select: { codfor: true } });
    const nomes = await carregarNomesDeConsultores(participante ? [participante.codfor] : []);
    res.json({
      consultor: participante ? nomes.get(participante.codfor)?.nome ?? null : null,
      cliente: link.clienteNome,
      atendimento: link.descricao,
      valeAte: link.expiraEm,
      perguntas: PERGUNTAS_AVALIACAO,
      perguntaAberta: PERGUNTA_ABERTA,
    });
  } catch (error) {
    handleError(res, error, "avaliacao-publica-ver");
  }
});

planoAvaliacaoPublicaRouter.post("/:token", async (req, res) => {
  try {
    const link = await carregarLink(req.params.token);
    if (!link) {
      res.status(404).json(NAO_ENCONTRADO);
      return;
    }
    const agora = new Date();
    const estado = estadoDoLink(link, agora);
    if (estado !== "gerado") {
      res.status(410).json({ error: mensagemDoEstado(estado), estado });
      return;
    }
    const v = validarResposta(req.body);
    if (!v.ok) {
      res.status(400).json({ error: v.erro });
      return;
    }
    // Uma resposta só, mesmo com duas abas enviando juntas: a condição vai no UPDATE, não numa leitura anterior.
    const [n1, n2, n3, n4, n5] = v.notas;
    const gravou = await prisma.planoAvaliacaoCliente.updateMany({
      where: { id: link.id, status: "gerado", expiraEm: { gt: agora } },
      data: { status: "respondido", nota1: n1, nota2: n2, nota3: n3, nota4: n4, nota5: n5, comentario: v.comentario, respondidoEm: agora },
    });
    if (gravou.count !== 1) {
      res.status(410).json({ error: mensagemDoEstado("respondido"), estado: "respondido" });
      return;
    }
    res.status(201).json({ ok: true });
  } catch (error) {
    handleError(res, error, "avaliacao-publica-responder");
  }
});
