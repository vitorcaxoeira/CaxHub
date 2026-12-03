// Regras puras da tela Pessoas › Configurações (categorias eSocial ignoradas).

export interface CategoriaEsocial {
  cateso: number;
  descricao: string | null;
  colaboradores: number;
  ativos: number;
  consultores: number;
  ignorada: boolean;
}

const semAcento = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** "Só em uso" nunca esconde o que está marcado (ou gravado como marcado): a pessoa precisa conseguir ver e desmarcar. */
export function visiveis(categorias: CategoriaEsocial[], marcadas: Set<number>, busca: string, soEmUso: boolean): CategoriaEsocial[] {
  const termo = semAcento(busca.trim());
  return categorias.filter(
    (c) => (!soEmUso || c.colaboradores > 0 || c.ignorada || marcadas.has(c.cateso)) && (!termo || semAcento(`${c.cateso} ${c.descricao ?? ""}`).includes(termo)),
  );
}

export function mudancas(categorias: CategoriaEsocial[], marcadas: Set<number>) {
  return {
    entram: categorias.filter((c) => !c.ignorada && marcadas.has(c.cateso)),
    saem: categorias.filter((c) => c.ignorada && !marcadas.has(c.cateso)),
  };
}

export function resumoDe(categorias: CategoriaEsocial[]) {
  return categorias.reduce(
    (s, c) => ({ colaboradores: s.colaboradores + c.colaboradores, ativos: s.ativos + c.ativos, consultores: s.consultores + c.consultores }),
    { colaboradores: 0, ativos: 0, consultores: 0 },
  );
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

export function textoDoResumo(r: { colaboradores: number; ativos: number; consultores: number }): string {
  return `${plural(r.colaboradores, "colaborador", "colaboradores")} (${plural(r.ativos, "ativo", "ativos")}), ${plural(r.consultores, "consultor vinculado", "consultores vinculados")}`;
}
