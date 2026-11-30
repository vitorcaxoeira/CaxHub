import { Router } from "express";
import { Prisma } from "@prisma/client";
import bcrypt from "bcrypt";
import crypto from "crypto";
import { requireAuth, requireRole, AuthenticatedRequest } from "../auth/middleware";
import { signToken } from "../auth/jwt";
import { invalidarStatusUsuario } from "../auth/statusUsuario";
import { consultoresPorEmail } from "../auth/acessoConsultor";
import { resumoDoConsultor } from "../domain/acessoConsultor";
import { prisma } from "../db/prisma";
import { papelSugeridoPorTipusurat } from "../domain/usuariosDominio";
import { parseIntListParam } from "../lib/queryParams";

export const usersRouter = Router();
usersRouter.use(requireAuth, requireRole("admin"));

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONVITE_VALIDADE_DIAS = 7;

// Situações possíveis de User.status (ver model no schema.prisma) — mesmo estilo de
// STATUS_VALIDOS em routes/sincronizacao.ts.
const STATUS_VALIDOS = ["ativo", "pendente", "inativo"] as const;

// "Conectado" no CaxHub Desktop = computador autorizado (não revogado e dentro dos 30 dias de validade,
// que deslizam a cada uso — ver routes/desktop.ts) de um usuário ATIVO: inativo ou pendente não
// consegue trocar o token do computador por uma sessão, então o computador dele não está conectado
// de verdade. Mesma definição da lista do próprio usuário em Meu perfil (GET /desktop/dispositivos).
function dispositivoAtivo(agora: Date): Prisma.DispositivoDesktopWhereInput {
  return { revogadoEm: null, expiraEm: { gt: agora } };
}

function toPublicUser(
  user: {
    id: number;
    email: string;
    nome: string;
    fotoUrl: string | null;
    roleId: number;
    status: string;
    role: { id: number; name: string };
  },
  desktopConectados = 0
) {
  return {
    id: user.id,
    email: user.email,
    nome: user.nome,
    fotoUrl: user.fotoUrl,
    roleId: user.roleId,
    roleName: user.role.name,
    status: user.status,
    desktopConectados,
  };
}

function handleError(res: import("express").Response, error: unknown, label: string) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[users:${label}]`, message);
  res.status(500).json({ error: message });
}

// ---------- Papéis disponíveis (para o select do formulário) ----------
usersRouter.get("/roles", async (_req, res) => {
  try {
    const roles = await prisma.role.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
    res.json({ roles });
  } catch (error) {
    handleError(res, error, "roles");
  }
});

// Totais por situação da base INTEIRA, sem nenhum filtro da tela — mesma decisão já tomada em
// GET /sincronizacao/indicadores: o KPI mostra sempre o todo, só a lista abaixo dele reage aos
// filtros. Carregado uma vez pela tela, não a cada mudança de filtro.
usersRouter.get("/indicadores", async (_req, res) => {
  try {
    const [grupos, comDesktop] = await Promise.all([
      prisma.user.groupBy({ by: ["status"], _count: true }),
      // Usuários DISTINTOS (não computadores): quem tem 2 PCs conta uma vez.
      prisma.user.count({ where: { status: "ativo", dispositivosDesktop: { some: dispositivoAtivo(new Date()) } } }),
    ]);
    const totais: Record<string, number> = { ativo: 0, pendente: 0, inativo: 0 };
    for (const g of grupos) {
      if (g.status in totais) totais[g.status] = g._count;
    }
    res.json({ ...totais, comDesktop });
  } catch (error) {
    handleError(res, error, "indicadores");
  }
});

// ---------- Sugestão de nome/papel a partir do Consultor (pra pré-preencher o convite) ----------
usersRouter.get("/convites/sugestao", async (req, res) => {
  try {
    const email = String(req.query.email ?? "").trim();
    if (!email) {
      res.status(400).json({ error: "email é obrigatório" });
      return;
    }

    const consultor = await prisma.consultor.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
    });
    if (!consultor) {
      res.json({ encontrado: false });
      return;
    }

    const roleNome = papelSugeridoPorTipusurat(consultor.tipusurat);
    const role = roleNome ? await prisma.role.findUnique({ where: { name: roleNome } }) : null;

    res.json({
      encontrado: true,
      nome: consultor.nomcom ?? consultor.nomfor ?? "",
      roleId: role?.id ?? null,
      roleName: role?.name ?? null,
    });
  } catch (error) {
    handleError(res, error, "convites-sugestao");
  }
});

// ---------- Criar convite ----------
usersRouter.post("/convites", async (req, res) => {
  try {
    const { email, nome, roleId } = req.body ?? {};

    if (typeof email !== "string" || !EMAIL_REGEX.test(email)) {
      res.status(400).json({ error: "E-mail inválido" });
      return;
    }
    if (typeof nome !== "string" || nome.trim() === "") {
      res.status(400).json({ error: "Nome é obrigatório" });
      return;
    }
    const roleIdNum = Number(roleId);
    if (!Number.isFinite(roleIdNum)) {
      res.status(400).json({ error: "Papel (role) é obrigatório" });
      return;
    }

    const role = await prisma.role.findUnique({ where: { id: roleIdNum } });
    if (!role) {
      res.status(400).json({ error: "Papel (role) não encontrado" });
      return;
    }

    const consultor = await prisma.consultor.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
    });

    const inviteToken = crypto.randomBytes(32).toString("hex");
    const inviteExpiresAt = new Date(Date.now() + CONVITE_VALIDADE_DIAS * 24 * 60 * 60 * 1000);

    const user = await prisma.user.create({
      data: {
        email,
        nome,
        roleId: roleIdNum,
        status: "pendente",
        passwordHash: null,
        inviteToken,
        inviteExpiresAt,
        consultorCodemp: consultor?.codemp,
        consultorCodusu: consultor?.codusu,
      },
      include: { role: true },
    });

    res.status(201).json({ user: toPublicUser(user), inviteLink: `/aceitar-convite?token=${inviteToken}` });
  } catch (error: any) {
    if (error?.code === "P2002") {
      res.status(409).json({ error: "Já existe um usuário com esse e-mail" });
      return;
    }
    handleError(res, error, "convites-criar");
  }
});

// ---------- Reenviar convite (gera novo token/validade) ----------
usersRouter.post("/:id/convites/reenviar", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    if (existing.status !== "pendente") {
      res.status(400).json({ error: "Esse usuário já aceitou o convite" });
      return;
    }

    const inviteToken = crypto.randomBytes(32).toString("hex");
    const inviteExpiresAt = new Date(Date.now() + CONVITE_VALIDADE_DIAS * 24 * 60 * 60 * 1000);
    await prisma.user.update({ where: { id }, data: { inviteToken, inviteExpiresAt } });

    res.json({ inviteLink: `/aceitar-convite?token=${inviteToken}` });
  } catch (error) {
    handleError(res, error, "convites-reenviar");
  }
});

// ---------- Inativar / reativar ----------
// Inativar bloqueia login E derruba a sessão já aberta (requireAuth consulta o status, ver
// auth/statusUsuario.ts) sem apagar nada — o histórico (auditoria, atividades, RATs) continua
// ligado ao usuário, o que a exclusão não garante. Só "ativo" pode ser inativado: convite
// pendente se cancela (excluir), e um inativo sempre já teve senha, então reativar volta direto
// pra "ativo".
usersRouter.post("/:id/inativar", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    if (id === req.user!.userId) {
      res.status(400).json({ error: "Você não pode inativar seu próprio usuário" });
      return;
    }

    const existing = await prisma.user.findUnique({ where: { id }, include: { role: true } });
    if (!existing) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    if (existing.status === "inativo") {
      res.status(400).json({ error: "Esse usuário já está inativo" });
      return;
    }
    if (existing.status !== "ativo") {
      res.status(400).json({ error: "Convite pendente não pode ser inativado — cancele o convite" });
      return;
    }

    if (existing.role.name === "admin") {
      const outrosAdminsAtivos = await prisma.user.count({
        where: { role: { name: "admin" }, status: "ativo", id: { not: id } },
      });
      if (outrosAdminsAtivos === 0) {
        res.status(400).json({ error: "Não é possível inativar o único administrador ativo restante" });
        return;
      }
    }

    const user = await prisma.user.update({ where: { id }, data: { status: "inativo" }, include: { role: true } });
    invalidarStatusUsuario(id);
    res.json({ user: toPublicUser(user) });
  } catch (error) {
    handleError(res, error, "inativar");
  }
});

usersRouter.post("/:id/reativar", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    if (existing.status !== "inativo") {
      res.status(400).json({ error: "Só é possível reativar um usuário inativo" });
      return;
    }

    const user = await prisma.user.update({ where: { id }, data: { status: "ativo" }, include: { role: true } });
    invalidarStatusUsuario(id);
    res.json({ user: toPublicUser(user) });
  } catch (error) {
    handleError(res, error, "reativar");
  }
});

// ---------- Gerar token de API de longa duração pra conta de serviço (papel "system") ----------
usersRouter.post("/:id/token-servico", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id }, include: { role: true } });
    if (!user) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    if (user.role.name !== "system") {
      res.status(400).json({ error: "Só é possível gerar token de serviço para usuários com papel \"system\"" });
      return;
    }

    const token = signToken({ userId: user.id, role: user.role.name }, "365d");
    res.json({ token });
  } catch (error) {
    handleError(res, error, "token-servico");
  }
});

// ---------- Listagem ----------
// Filtros opcionais e combináveis (AND): busca (nome OU email), roleId (lista via
// parseIntListParam, "1,4" -> [1,4]) e status (um valor só, vindo do clique num KPI).
usersRouter.get("/", async (req, res) => {
  try {
    const busca = typeof req.query.busca === "string" ? req.query.busca.trim() : "";
    const roleIds = parseIntListParam(req.query.roleId);
    const status =
      typeof req.query.status === "string" && (STATUS_VALIDOS as readonly string[]).includes(req.query.status)
        ? req.query.status
        : null;

    const where: Prisma.UserWhereInput = {};
    if (busca) {
      where.OR = [
        { nome: { contains: busca, mode: "insensitive" } },
        { email: { contains: busca, mode: "insensitive" } },
      ];
    }
    if (roleIds) where.roleId = { in: roleIds };
    if (status) where.status = status;
    const agora = new Date();
    // AND com o filtro de situação: "só com desktop" + "inativos" dá lista vazia, como o KPI diz.
    if (req.query.desktop === "1") {
      where.AND = [{ status: "ativo" }, { dispositivosDesktop: { some: dispositivoAtivo(agora) } }];
    }

    const users = await prisma.user.findMany({ where, include: { role: true }, orderBy: { nome: "asc" } });

    // Uma consulta só pra contagem de todos os usuários da página (nada de N+1).
    const idsAtivos = users.filter((u) => u.status === "ativo").map((u) => u.id);
    const contagens = idsAtivos.length
      ? await prisma.dispositivoDesktop.groupBy({
          by: ["userId"],
          where: { userId: { in: idsAtivos }, ...dispositivoAtivo(agora) },
          _count: true,
        })
      : [];
    const porUsuario = new Map(contagens.map((c) => [c.userId, c._count]));
    // Consultor associado e acesso pelo ERP, com a mesma associação e a mesma decisão do login (lido da tabela local de consultores).
    const consultores = await consultoresPorEmail(users.map((u) => u.email));
    res.json({
      users: users.map((u) => {
        const consultor = resumoDoConsultor(consultores.get(u.email) ?? []);
        return {
          ...toPublicUser(u, porUsuario.get(u.id) ?? 0),
          consultorCodusu: consultor?.codusu ?? null,
          consultorConhab: consultor?.conhab ?? null,
          consultorCodusus: consultor?.codusus ?? [],
        };
      }),
    });
  } catch (error) {
    handleError(res, error, "list");
  }
});

// ---------- Computadores conectados (CaxHub Desktop) ----------
usersRouter.get("/:id/desktop", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!user) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const dispositivos = await prisma.dispositivoDesktop.findMany({
      where: { userId: id, ...dispositivoAtivo(new Date()) },
      orderBy: { ultimoUsoEm: "desc" },
      select: { id: true, nome: true, criadoEm: true, ultimoUsoEm: true },
    });
    res.json({ dispositivos });
  } catch (error) {
    handleError(res, error, "desktop-list");
  }
});

// Revoga o computador de OUTRO usuário (PC perdido, colaborador que saiu): o app dele cai no login na
// próxima troca de token. O dono refaz o login pelo app se for o caso.
usersRouter.delete("/:id/desktop/:dispositivoId", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const dispositivoId = Number(req.params.dispositivoId);
    if (!Number.isInteger(id) || !Number.isInteger(dispositivoId)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const r = await prisma.dispositivoDesktop.updateMany({
      where: { id: dispositivoId, userId: id, revogadoEm: null },
      data: { revogadoEm: new Date() },
    });
    if (r.count === 0) {
      res.status(404).json({ error: "Computador não encontrado" });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "desktop-delete");
  }
});

// ---------- Criação ----------
usersRouter.post("/", async (req, res) => {
  try {
    const { email, password, nome, roleId, fotoUrl } = req.body ?? {};

    if (typeof email !== "string" || !EMAIL_REGEX.test(email)) {
      res.status(400).json({ error: "E-mail inválido" });
      return;
    }
    if (typeof password !== "string" || password.length < 6) {
      res.status(400).json({ error: "Senha precisa ter pelo menos 6 caracteres" });
      return;
    }
    if (typeof nome !== "string" || nome.trim() === "") {
      res.status(400).json({ error: "Nome é obrigatório" });
      return;
    }
    const roleIdNum = Number(roleId);
    if (!Number.isFinite(roleIdNum)) {
      res.status(400).json({ error: "Papel (role) é obrigatório" });
      return;
    }

    const role = await prisma.role.findUnique({ where: { id: roleIdNum } });
    if (!role) {
      res.status(400).json({ error: "Papel (role) não encontrado" });
      return;
    }

    // Mesma resolução de POST /convites (linha ~107) — sem ela, um usuário criado direto
    // por aqui nunca fica visível como avatar real no Kanban/Atividades (join
    // Consultor.usuariosCaxHub em carregarAtividadesVisiveis depende desse vínculo).
    const consultor = await prisma.consultor.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
    });

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        nome,
        roleId: roleIdNum,
        fotoUrl: fotoUrl || null,
        consultorCodemp: consultor?.codemp,
        consultorCodusu: consultor?.codusu,
      },
      include: { role: true },
    });

    res.status(201).json({ user: toPublicUser(user) });
  } catch (error: any) {
    if (error?.code === "P2002") {
      res.status(409).json({ error: "Já existe um usuário com esse e-mail" });
      return;
    }
    handleError(res, error, "create");
  }
});

// ---------- Atualização ----------
usersRouter.put("/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    const existing = await prisma.user.findUnique({ where: { id }, include: { role: true } });
    if (!existing) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const { email, password, nome, roleId, fotoUrl } = req.body ?? {};

    if (email !== undefined && (typeof email !== "string" || !EMAIL_REGEX.test(email))) {
      res.status(400).json({ error: "E-mail inválido" });
      return;
    }
    if (password !== undefined && (typeof password !== "string" || password.length < 6)) {
      res.status(400).json({ error: "Senha precisa ter pelo menos 6 caracteres" });
      return;
    }
    if (nome !== undefined && (typeof nome !== "string" || nome.trim() === "")) {
      res.status(400).json({ error: "Nome é obrigatório" });
      return;
    }

    let roleIdNum: number | undefined;
    if (roleId !== undefined) {
      roleIdNum = Number(roleId);
      if (!Number.isFinite(roleIdNum)) {
        res.status(400).json({ error: "Papel (role) inválido" });
        return;
      }
      const role = await prisma.role.findUnique({ where: { id: roleIdNum } });
      if (!role) {
        res.status(400).json({ error: "Papel (role) não encontrado" });
        return;
      }
    }

    // Impede remover o papel de admin do último administrador (evitaria bloqueio total do sistema).
    if (existing.role.name === "admin" && roleIdNum !== undefined) {
      const novoRole = await prisma.role.findUnique({ where: { id: roleIdNum } });
      if (novoRole?.name !== "admin") {
        // Só admin ATIVO conta: com o outro admin inativo, tirar o papel deste deixaria o sistema
        // sem ninguém que consiga entrar.
        const outrosAdmins = await prisma.user.count({ where: { role: { name: "admin" }, status: "ativo", id: { not: id } } });
        if (outrosAdmins === 0) {
          res.status(400).json({ error: "Não é possível remover o papel de administrador do único admin restante" });
          return;
        }
      }
    }

    const data: Record<string, unknown> = {};
    if (email !== undefined) data.email = email;
    if (nome !== undefined) data.nome = nome;
    if (fotoUrl !== undefined) data.fotoUrl = fotoUrl || null;
    if (roleIdNum !== undefined) data.roleId = roleIdNum;
    if (password) data.passwordHash = await bcrypt.hash(password, 10);

    // E-mail mudou: revincula ao Consultor certo (mesma resolução de POST / e
    // POST /convites) — sem isso, o usuário fica com um vínculo apontando pro Consultor
    // do e-mail antigo (ou nenhum), quebrando o avatar real no Kanban/Atividades.
    if (email !== undefined && email !== existing.email) {
      const consultor = await prisma.consultor.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
      });
      data.consultorCodemp = consultor?.codemp ?? null;
      data.consultorCodusu = consultor?.codusu ?? null;
    }

    const user = await prisma.user.update({ where: { id }, data, include: { role: true } });
    res.json({ user: toPublicUser(user) });
  } catch (error: any) {
    if (error?.code === "P2002") {
      res.status(409).json({ error: "Já existe um usuário com esse e-mail" });
      return;
    }
    handleError(res, error, "update");
  }
});

// ---------- Exclusão ----------
usersRouter.delete("/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    if (id === req.user!.userId) {
      res.status(400).json({ error: "Você não pode excluir seu próprio usuário" });
      return;
    }

    const existing = await prisma.user.findUnique({ where: { id }, include: { role: true } });
    if (!existing) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    if (existing.role.name === "admin") {
      const outrosAdmins = await prisma.user.count({ where: { role: { name: "admin" }, status: "ativo", id: { not: id } } });
      if (outrosAdmins === 0) {
        res.status(400).json({ error: "Não é possível excluir o único administrador restante" });
        return;
      }
    }

    await prisma.user.delete({ where: { id } });
    res.status(204).send();
  } catch (error) {
    handleError(res, error, "delete");
  }
});
