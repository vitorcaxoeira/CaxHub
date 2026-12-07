import { ReactNode } from "react";
import { brl2, matrizDoRegulamento, pctNum } from "../../lib/planoEvolucao";
import { Cartao } from "../eficiencia/comum";

const Cod = ({ children }: { children: ReactNode }) => <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[12.5px] text-foreground">{children}</code>;

// As regras do regulamento v3.1 e, principalmente, COMO o CaxHub mede cada coisa. Texto próprio (não copia o documento): o que muda é o que o sistema faz.
export function ComoCalculamosPlano() {
  const matriz = matrizDoRegulamento(100);
  const defs: [string, ReactNode][] = [
    [
      "Os 5 requisitos",
      <>
        Cada ciclo (6 meses) avalia 5 requisitos de 1% cada. Os <b>4 individuais</b> (certificações, avaliação de clientes, case técnico e eficiência individual) são
        <b> indivisíveis</b>: cumprir três dos quatro dá 0%, não 3%. O <b>global</b> (eficiência da área) é coletivo e opcional: soma 1% quando a área atinge a meta e, se não atingir, não gera
        penalidade nem quebra a sequência.
      </>,
    ],
    [
      "Portão de entrada",
      <>
        Antes de pontuar, o consultor precisa ter contrato ativo no ciclo inteiro, completar os 6 meses e tirar <b>80% ou mais</b> na Avaliação de Competências. Reprovar no portão equivale a descumprir o ciclo.
      </>,
    ],
    [
      "Valor Hora do ciclo",
      <>
        <Cod>Valor Hora Base × (1 + pontuação + reforçador)</Cod>, sempre sobre a base contratada, nunca sobre o ciclo anterior (sem juro sobre juro). Pontuação é 4% ou 5%. O{" "}
        <b>reforçador</b> soma 0,5 ponto percentual por ciclo consecutivo já cumprido (0 no 1º, 4,5 no 10º). O valor é reconstruído a cada ciclo e <b>pode cair</b> quando a área não atinge a meta global.
      </>,
    ],
    [
      "Apuração do ciclo",
      <>
        Depois do corte de evidências, o administrador do plano <b>fecha o índice global</b> do ciclo (um só resultado para todos). O gestor lança o que depende de evidência (competências, certificações, avaliação de clientes, case e os
        indicadores manuais) e o sistema junta com os indicadores automáticos. <b>Apurar congela o resultado</b>: o que foi apurado é o que se explica, mesmo que os dados mudem depois. A sequência do reforçador vem das
        apurações <b>encerradas</b> dos ciclos anteriores; um ciclo anterior ainda aberto bloqueia o seguinte.
      </>,
    ],
    [
      "Devolutiva e contestação",
      <>
        O resultado só aparece para o consultor depois que o gestor registra a <b>devolutiva</b>, e vem com a <b>memória de cálculo</b> (tela e PDF): portão, os 5 requisitos, reforçador e valor hora. Se o consultor contestar,
        o gestor registra a contestação e o desfecho. Contestação <b>procedente</b> (administrador do plano) reabre a apuração para corrigir os lançamentos, e a versão anterior fica guardada. Só se encerra com nenhuma contestação aberta; no
        10º ciclo, encerrar <b>efetiva</b> o novo Valor Hora Base.
      </>,
    ],
    [
      "Descumprir e efetivar",
      <>
        Falhar em qualquer requisito individual ou no portão zera a pontuação e o reforçador, volta à base vigente e recomeça a contagem. Ao cumprir <b>10 ciclos consecutivos</b>, o valor do 10º ciclo vira a nova base
        (efetivação, irreversível) e o plano recomeça sobre ela.
      </>,
    ],
    [
      "Eficiência pelo ITEM da proposta",
      <>
        A eficiência olha o <b>item da proposta</b>, não a atividade atribuída ao consultor. O orçado é a hora vendida do item e o executado é tudo que foi apontado nele. Cada hora apontada no ciclo, em ordem de data, é
        classificada como <b>dentro</b> ou <b>acima</b> do orçado do item (contando o que o item já tinha executado antes do ciclo). O estouro cai em quem apontou depois de o item passar do vendido.
      </>,
    ],
    [
      "Eficiência individual e global",
      <>
        A <b>individual</b> (produtividade) continua hora a hora: <Cod>horas dentro do orçado ÷ horas executadas</Cod> do consultor nos itens da área. A <b>global</b> segue o regulamento (6.5):
        <Cod>Σ horas orçadas ÷ Σ horas executadas × 100</Cod> dos itens da área (por padrão, Consultoria ERP e HCM) <b>encerrados no ciclo</b>, sem teto de 100%. Um item está encerrado quando todas as
        alocações ativas dele estão na coluna final do quadro; item encerrado sem nenhuma hora apontada fica fora da conta e é listado na memória. A meta é escrita nesta escala.
      </>,
    ],
    [
      "Sem base",
      <>
        O regulamento não prevê amostra mínima de horas, então ela vem <b>desligada</b>; a gestão pode ligá-la nos parâmetros do ciclo. Quem não tem nenhuma hora no ciclo (ou fica abaixo da amostra, se ligada) fica <b>sem base</b> naquele indicador: não aprova nem reprova. Indicador sem base não entra na nota da eficiência individual.
      </>,
    ],
    [
      "Apontamento online",
      <>
        Parte das horas do ciclo apontadas <b>ao vivo</b>, pelo Start/Stop. Sessão criada mais de 5 minutos depois de começar, ou nascida de uma solicitação de apontamento aprovada, conta como retroativa. Seguindo o item 6.4 do regulamento ("online, via StartStop, no momento da execução"),{" "}
        <b>só o Start/Stop ao vivo</b> é online: lançamento no Senior, mesmo no mesmo dia, não conta.
      </>,
    ],
    [
      "O que o gestor lança",
      <>
        Certificações, avaliação de clientes, case técnico, nota de competências e os indicadores manuais (retrabalho, qualidade técnica, aderência a processos) dependem de evidência e são lançados pelo gestor na
        apuração. A prévia mostra esses requisitos como <b>pendentes</b> e projeta o ciclo assumindo que serão cumpridos.
      </>,
    ],
    [
      "Quem vê o quê",
      <>
        O <b>administrador</b> e os <b>gestores da Consultoria ERP e HCM</b> administram o plano: veem e mantêm tudo, inclusive o Valor Hora Base e o valor projetado em R$ (o valor hora é dado sensível e não aparece para mais ninguém). O{" "}
        <b>consultor</b> vê só o próprio andamento, sem colegas.
      </>,
    ],
    [
      "Parâmetros travados",
      <>
        Meta, indicadores, pesos, área e calendário valem para o ciclo inteiro: ao publicar, ficam travados, como manda o regulamento. Qualquer mudança vale a partir do ciclo seguinte.
      </>,
    ],
  ];

  return (
    <div className="space-y-5">
      <Cartao titulo="Como calculamos" nota="Regulamento v3.1 · vigência 01/01/2027">
        <dl className="grid gap-x-8 gap-y-3 md:grid-cols-[minmax(150px,220px)_1fr]">
          {defs.map(([termo, texto]) => (
            <div key={termo} className="contents">
              <dt className="font-semibold text-foreground">{termo}</dt>
              <dd className="text-sm text-muted">{texto}</dd>
            </div>
          ))}
        </dl>
      </Cartao>

      <Cartao titulo="Matriz de evolução" nota="Exemplo com Valor Hora Base de R$ 100,00 (item 7.3 do regulamento)">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-right font-mono text-[10.5px] uppercase tracking-wider text-muted">
                <th className="px-2.5 py-2 text-left font-medium">Ciclo</th>
                <th className="px-2.5 py-2 font-medium">Reforçador</th>
                <th className="px-2.5 py-2 font-medium">Com global</th>
                <th className="px-2.5 py-2 font-medium">Valor hora</th>
                <th className="px-2.5 py-2 font-medium">Sem global</th>
                <th className="px-2.5 py-2 font-medium">Valor hora</th>
              </tr>
            </thead>
            <tbody>
              {matriz.map((l) => (
                <tr key={l.ciclo} className="border-t border-border/60 text-right font-mono tabular-nums">
                  <td className="px-2.5 py-1.5 text-left font-sans text-foreground">{l.ciclo}º{l.ciclo === 10 ? " (efetivação)" : ""}</td>
                  <td className="px-2.5 py-1.5 text-muted">+{l.reforcador.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}</td>
                  <td className="px-2.5 py-1.5">{pctNum(l.comGlobal.pct)}</td>
                  <td className="px-2.5 py-1.5 font-semibold text-foreground">{brl2(l.comGlobal.valor)}</td>
                  <td className="px-2.5 py-1.5">{pctNum(l.semGlobal.pct)}</td>
                  <td className="px-2.5 py-1.5 font-semibold text-foreground">{brl2(l.semGlobal.valor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-[12.5px] text-muted">
          As duas colunas não são trajetórias fixas: são os dois valores possíveis de cada ciclo. O mesmo consultor passa de uma para a outra conforme a área atinja ou não a meta coletiva.
        </p>
      </Cartao>

      <Cartao titulo="O que ainda não temos">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li><b className="text-foreground">Prazos:</b> a contestação só é aceita até 5 dias corridos depois da devolutiva, e a resposta do gestor vence em 10 dias corridos. O CaxHub avisa admin e gestores dois dias antes e no vencimento. Uma interrupção formal acima de 30 dias desloca o corte, a apuração, a devolutiva e a contestação desse consultor pelos mesmos dias, sem quebrar a sequência.</li>
          <li><b className="text-foreground">Evidências:</b> certificado e case são anexados em arquivo (pelo gestor ou pelo próprio consultor, em Meu plano) até o corte de evidências, D+150; depois dele não se envia nem se exclui. Cada requisito só vale como cumprido com o anexo que o sustenta. A aprovação do case e a Avaliação de Competências são anexadas pelo gestor.</li>
          <li><b className="text-foreground">Cumprimento de cronogramas:</b> automático: % dos itens encerrados no ciclo até a data prevista de fim. Item sem data prevista não entra na conta. Vem desativado; o gestor define peso e meta.</li>
          <li><b className="text-foreground">Encerramento de tarefa:</b> o item do Senior não tem data de encerramento; o CaxHub a deriva do quadro (data em que o último cartão do item entrou na coluna final). Voltar um cartão reabre o item.</li>
          <li><b className="text-foreground">Avaliação de Clientes por formulário:</b> o gestor gera um link por atendimento (válido por 30 dias) e o envia ele mesmo ao cliente; o CaxHub não envia e-mail. O cliente responde sem login, uma vez, às 5 perguntas fixas (0 a 10). A média é a soma de todas as notas ÷ (5 × formulários respondidos), nunca média de médias, truncada em 2 casas; o comentário aberto não entra na conta. Com menos de 3 respondidos, o requisito é cumprido. Link ainda aberto segura a apuração: espere a resposta ou cancele o link.</li>
        </ul>
      </Cartao>
    </div>
  );
}
