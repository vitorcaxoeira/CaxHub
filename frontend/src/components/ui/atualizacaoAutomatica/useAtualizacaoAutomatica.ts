import { useCallback, useEffect, useRef, useState } from "react";
import { usePadroesFiltros } from "../padroesFiltros/usePadroesFiltros";
import { CAMPO_PREFERENCIA, criarAgendador, gravarPreferencia, lerPreferencia, type Preferencia, type ResultadoRodada } from "./atualizacaoAutomatica";

/** O que o botão "Atualizar" precisa para mostrar e mudar a opção (MenuAtualizacaoAutomatica). */
export interface ControleAutomatico extends Preferencia {
  /** Horário (ms) da próxima rodada; null com a opção desligada. */
  proxima: number | null;
  /** Lendo ou gravando a preferência: os controles esperam. */
  indisponivel: boolean;
  alterar: (mudanca: Partial<Preferencia>) => void;
}

interface Opcoes {
  /** Chave da tela em `preferencias_filtros`. */
  tela: string;
  /** Quem está na tela pode disparar o lote (a mesma regra do servidor; no CaxHub nem sempre é só papel, ex.: gestor de departamento). */
  pode: boolean;
  /** O lote está rodando; quando termina, a contagem recomeça. */
  loteRodando: boolean;
  /** Dispara uma rodada com os filtros que estão na tela agora. */
  rodar: () => Promise<ResultadoRodada>;
  /** Outra pessoa atualizou desde que a tela foi desenhada: recarregar a lista. */
  aoHaverDadosNovos?: () => void;
}

/**
 * "Atualizar automaticamente" de uma tela: guarda a escolha por usuário e tela e agenda as rodadas ENQUANTO a tela está montada (a aba pode
 * estar em segundo plano). Sair da tela para tudo.
 */
export function useAtualizacaoAutomatica({ tela, pode, loteRodando, rodar, aoHaverDadosNovos }: Opcoes): ControleAutomatico {
  const { padroes, salvando, salvar } = usePadroesFiltros(tela);
  const { ligado, minutos } = lerPreferencia(padroes?.[CAMPO_PREFERENCIA]);
  const ativo = pode && ligado;

  const [proxima, setProxima] = useState<number | null>(null);
  const agendador = useRef<ReturnType<typeof criarAgendador> | null>(null);
  const rodarAtual = useRef(rodar);
  const novosAtual = useRef(aoHaverDadosNovos);
  rodarAtual.current = rodar;
  novosAtual.current = aoHaverDadosNovos;

  useEffect(() => {
    if (!ativo) return;
    const novo = criarAgendador({
      intervaloMs: minutos * 60_000,
      rodar: async () => {
        const resultado = await rodarAtual.current();
        if (resultado.tipo === "recente" && resultado.dadosNovos) novosAtual.current?.();
        return resultado;
      },
      aoAgendar: setProxima,
    });
    agendador.current = novo;
    return () => {
      novo.parar();
      agendador.current = null;
      setProxima(null);
    };
  }, [ativo, minutos]);

  const rodavaAntes = useRef(loteRodando);
  useEffect(() => {
    if (rodavaAntes.current && !loteRodando) agendador.current?.reiniciar();
    rodavaAntes.current = loteRodando;
  }, [loteRodando]);

  const alterar = useCallback(
    (mudanca: Partial<Preferencia>) => salvar(CAMPO_PREFERENCIA, gravarPreferencia({ ligado, minutos, ...mudanca }), { silencioso: true }),
    [salvar, ligado, minutos]
  );

  return { ligado, minutos, proxima: ativo ? proxima : null, indisponivel: padroes === null || !!salvando[CAMPO_PREFERENCIA], alterar };
}
