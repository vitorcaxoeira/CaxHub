import { useFiltrosChamados } from "../../components/analisesKyria/FiltrosChamados";
import { API_CHAMADOS, CabecalhoChamados } from "../../components/analisesKyria/comum";
import { ListaServidor } from "../../components/colunas/ListaServidor";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { fmtInt, fmtVariacao } from "../../components/rh/formato";
import { cn } from "../../lib/cn";
import { fmtHorasMinutos } from "../bonificacao/comum";

// Análises Kyria › Chamados por Cliente (16/12/2026): lista do kit (filtro e ordem por coluna, rodapé, CSV, Excel, impressão e PDF).

interface LinhaCliente {
  cliente: string;
  chamados: number;
  anoAnterior: number;
  variacao: number | null;
  emAberto: number;
  minutos: number;
}

const COLUNAS: DefColuna<LinhaCliente>[] = [
  { nome: "cliente", titulo: "Cliente", fixa: true, largura: 320, classe: "text-sm font-medium text-foreground", texto: (l) => l.cliente, render: (l) => l.cliente },
  { nome: "chamados", titulo: "Chamados", direita: true, largura: 120, dica: "Abertos nos meses escolhidos do ano", classe: "tabular-nums text-sm", render: (l) => fmtInt(l.chamados) },
  { nome: "anoAnterior", titulo: "Ano anterior", direita: true, largura: 130, dica: "Abertos nos mesmos meses do ano anterior", classe: "tabular-nums text-sm text-muted", render: (l) => fmtInt(l.anoAnterior) },
  {
    nome: "variacao",
    titulo: "Variação",
    direita: true,
    largura: 110,
    classe: "tabular-nums text-sm",
    formatarResumo: (v) => fmtVariacao(v),
    render: (l) => <span className={cn(l.variacao != null && l.variacao > 0 && "text-warning")}>{fmtVariacao(l.variacao)}</span>,
  },
  { nome: "emAberto", titulo: "Em aberto hoje", direita: true, largura: 140, classe: "tabular-nums text-sm", render: (l) => fmtInt(l.emAberto) },
  {
    nome: "minutos",
    titulo: "Horas apontadas",
    direita: true,
    largura: 140,
    dica: "Horas apontadas no Kyria, nos meses escolhidos do ano, em chamados do cliente",
    classe: "font-mono text-sm tabular-nums",
    formatarResumo: (v) => fmtHorasMinutos(v),
    render: (l) => fmtHorasMinutos(l.minutos),
  },
];

export function ClientesChamados() {
  const filtros = useFiltrosChamados("analises-kyria.chamados-clientes");

  return (
    <div className="space-y-5">
      <CabecalhoChamados titulo="Chamados por Cliente">Volume, comparação com o ano anterior, backlog de hoje e esforço de cada cliente.</CabecalhoChamados>
      {filtros.barra}
      {filtros.pronto && (
        <ListaServidor<LinhaCliente>
          chave="analises-kyria.chamados-clientes"
          url={`${API_CHAMADOS}/clientes`}
          params={filtros.params}
          defs={COLUNAS}
          chaveLinha={(l) => l.cliente}
          rotulo="clientes"
          vazio="Nenhum cliente com chamado neste recorte."
          pageSize={25}
          exportavel="chamados-por-cliente"
          imprimir={{ titulo: `Chamados por cliente ${filtros.ano}` }}
          pdf={{ titulo: `Chamados por cliente ${filtros.ano}`, arquivo: "chamados-por-cliente" }}
        />
      )}
    </div>
  );
}
