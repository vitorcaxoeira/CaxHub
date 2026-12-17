import "dotenv/config";
import express from "express";
import { garantirDiretorioUploads, AVATARS_DIR } from "./config/uploads";
import { authRouter } from "./auth/routes";
import { perfilRouter } from "./routes/perfil";
import { desktopRouter } from "./routes/desktop";
import { dashboardRouter } from "./routes/dashboard";
import { financeiroRouter } from "./routes/financeiro";
import { recebimentosRouter } from "./routes/recebimentos";
import { inadimplenciaRouter } from "./routes/inadimplencia";
import { clientesFinanceiroRouter } from "./routes/clientesFinanceiro";
import { fluxoCaixaRouter } from "./routes/fluxoCaixa";
import { historicoFinanceiroRouter } from "./routes/historicoFinanceiro";
import { contabilRouter } from "./routes/contabil";
import { rentabilidadeIndicadoresRouter } from "./routes/rentabilidadeIndicadores";
import { consultoresVinculosRouter } from "./routes/consultoresVinculos";
import { custoHoraRouter } from "./routes/custoHora";
import { scheduleCustoHoraJob } from "./domain/custoHoraJob";
import { projetosRouter } from "./routes/projetos";
import { gestaoPropostasRouter } from "./routes/gestaoPropostas";
import { atividadesRouter } from "./routes/atividades";
import { apontamentosRouter } from "./routes/apontamentos";
import { ratsRouter } from "./routes/rats";
import { pedidosRouter } from "./routes/pedidos";
import { analiseFaturamentoRouter } from "./routes/analiseFaturamento";
import { pedidoVisualizacaoRouter } from "./routes/pedidoVisualizacao";
import { ratVisualizacaoRouter } from "./routes/ratVisualizacao";
import { notificacoesRouter } from "./routes/notificacoes";
import { usersRouter } from "./routes/users";
import { sincronizacaoRouter } from "./routes/sincronizacao";
import { syncErpRouter, syncHcmRouter } from "./routes/syncErp";
import { rhRouter } from "./routes/rh";
import { syncKyriaRouter } from "./routes/syncKyria";
import { syncKyriaMappingRouter } from "./routes/syncKyriaMapping";
import { syncKyriaDadosRouter } from "./routes/syncKyriaDados";
import { syncKyriaDepartamentosRouter } from "./routes/syncKyriaDepartamentos";
import { scheduleKyriaTeamsSync } from "./kyria/teamsSync";
import { scheduleKyriaMembersSync } from "./kyria/membersSync";
import { scheduleKyriaCustomersSync } from "./kyria/customersSync";
import { scheduleKyriaTicketStatusesSync } from "./kyria/ticketStatusesSync";
import { scheduleKyriaLabelsSync } from "./kyria/labelsSync";
import { scheduleKyriaLabelGroupsSync } from "./kyria/labelGroupsSync";
import { scheduleKyriaTicketsSync } from "./kyria/ticketsSync";
import { scheduleKyriaTicketHoursSync } from "./kyria/ticketHoursSync";
import { scheduleKyriaCustomerHoursSync } from "./kyria/customerHoursSync";
import { scheduleKyriaTimeEntriesSync } from "./kyria/timeEntriesSync";
import { scheduleKyriaTicketLabelsSync } from "./kyria/ticketLabelsSync";
import { scheduleKyriaTicketFieldsSync } from "./kyria/ticketFieldsSync";
import { scheduleKyriaTicketFieldValuesSync } from "./kyria/ticketFieldValuesSync";
import { scheduleKyriaTicketHistorySync } from "./kyria/ticketHistorySync";
import { syncSeniorXRouter } from "./routes/syncSeniorX";
import { agendarSeniorx } from "./seniorx/registry";
import { seniorxChaveConfigurada, seniorxUsuarioConfigurado } from "./seniorx/client";
import { JOB_NAME as SENIORX_VAGAS_JOB, scheduleSeniorxVagasSync } from "./seniorx/vagasSync";
import { JOB_NAME as SENIORX_REQUISICOES_JOB, scheduleSeniorxRequisicoesSync } from "./seniorx/requisicoesSync";
import { JOB_NAME as SENIORX_INDICADORES_JOB, scheduleSeniorxIndicadoresSync } from "./seniorx/indicadoresSync";
import { JOB_NAME as SENIORX_PDI_JOB, scheduleSeniorxPdiSync } from "./seniorx/pdiSync";
import { alocacaoRouter } from "./routes/alocacao";
import { planoAvaliacaoPublicaRouter } from "./routes/planoAvaliacaoPublica";
import { eficienciaRouter } from "./routes/eficiencia";
import { planoEvolucaoRouter } from "./routes/planoEvolucao";
import { solicitacoesExcedenteRouter } from "./routes/solicitacoesExcedente";
import { solicitacoesApontamentoRouter } from "./routes/solicitacoesApontamento";
import { solicitacoesAjusteRouter } from "./routes/solicitacoesAjuste";
import { solicitacoesConfigPropostaRouter } from "./routes/solicitacoesConfigProposta";
import { solicitacoesViagemRouter } from "./routes/solicitacoesViagem";
import { jornadasRouter } from "./routes/jornadas";
import { calendarioRouter } from "./routes/calendario";
import { feriasRouter } from "./routes/ferias";
import { propostaVisualizacaoRouter } from "./routes/propostaVisualizacao";
import { auditoriaRouter } from "./routes/auditoria";
import { painelTvRouter } from "./routes/painelTv";
import { metasComercialRouter } from "./routes/metasComercial";
import { gestao5sRouter } from "./routes/gestao5s";
import { attachCorrelationId } from "./audit/correlationId";
import { scheduleEmpresaSync } from "./sync/empresaSync";
import { scheduleFilialSync } from "./sync/filialSync";
import { scheduleClienteSync } from "./sync/clienteSync";
import { scheduleTipoTituloSync } from "./sync/tipoTituloSync";
import { scheduleTituloReceberSync } from "./sync/tituloReceberSync";
import { scheduleMovimentoTituloReceberSync } from "./sync/movimentoTituloReceberSync";
import { scheduleRepresentanteSync } from "./sync/representanteSync";
import { scheduleCentroCustoSync } from "./sync/centroCustoSync";
import { scheduleMovimentoContaSync } from "./sync/movimentoContaSync";
import { scheduleFornecedorSync } from "./sync/fornecedorSync";
import { scheduleTituloPagarSync } from "./sync/tituloPagarSync";
import { scheduleMovimentoTituloPagarSync } from "./sync/movimentoTituloPagarSync";
import { scheduleRateioTituloPagarSync } from "./sync/rateioTituloPagarSync";
import { scheduleNaturezaFinanceiraSync } from "./sync/naturezaFinanceiraSync";
import { schedulePortadorSync } from "./sync/portadorSync";
import { scheduleMoedaSync } from "./sync/moedaSync";
import { scheduleContaCorrenteSync } from "./sync/contaCorrenteSync";
import { scheduleTransacaoSync } from "./sync/transacaoSync";
import { schedulePropostaSync } from "./sync/propostaSync";
import { schedulePropostaItemSync } from "./sync/propostaItemSync";
import { scheduleConsultorSync } from "./sync/consultorSync";
import { scheduleContratoConsultorSync } from "./sync/contratoConsultorSync";
import { scheduleDepartamentoGestorSync } from "./sync/departamentoGestorSync";
import { scheduleDepartamentoTimeSync } from "./sync/departamentoTimeSync";
import { scheduleAtividadeConsultorSync } from "./sync/atividadeConsultorSync";
import { scheduleFasePropostaSync } from "./sync/fasePropostaSync";
import { scheduleRatSync } from "./sync/ratSync";
import { scheduleRatItemSync } from "./sync/ratItemSync";
import { schedulePedidoSync } from "./sync/pedidoSync";
import { scheduleFormaPagamentoSync } from "./sync/formaPagamentoSync";
import { scheduleCondicaoPagamentoSync } from "./sync/condicaoPagamentoSync";
import { schedulePlanoContabilSync } from "./sync/planoContabilSync";
import { scheduleLancamentoContabilSync } from "./sync/lancamentoContabilSync";
import { scheduleRateioLancamentoSync } from "./sync/rateioLancamentoSync";
import { scheduleHistoricoPadraoSync } from "./sync/historicoPadraoSync";
import { scheduleModeloPlanoSync } from "./sync/modeloPlanoSync";
import { scheduleProjetoSync } from "./sync/projetoSync";
import { scheduleContratoCompraSync } from "./sync/contratoCompraSync";
import { scheduleContratoCompraServicoSync } from "./sync/contratoCompraServicoSync";
import { scheduleContratoCompraReajusteSync } from "./sync/contratoCompraReajusteSync";
import { scheduleOrcamentoContabilSync } from "./sync/orcamentoContabilSync";
import { scheduleRegistroDespesaViagemSync } from "./sync/registroDespesaViagemSync";
import { scheduleRotaViagemSync } from "./sync/rotaViagemSync";
import { schedulePercursoViagemSync } from "./sync/percursoViagemSync";
import { scheduleRotaPercursoSync } from "./sync/rotaPercursoSync";
import { scheduleProdutoSync } from "./sync/produtoSync";
import { scheduleDerivacaoProdutoSync } from "./sync/derivacaoProdutoSync";
import { scheduleServicoSync } from "./sync/servicoSync";
import { scheduleNotaFiscalVendaSync } from "./sync/notaFiscalVendaSync";
import { scheduleItemServicoNfVendaSync } from "./sync/itemServicoNfVendaSync";
import { scheduleItemProdutoNfVendaSync } from "./sync/itemProdutoNfVendaSync";
import { scheduleRateioNfVendaSync } from "./sync/rateioNfVendaSync";
import { scheduleMetaAnualSync } from "./sync/metaAnualSync";
import { scheduleContratoVendaSync } from "./sync/contratoVendaSync";
import { scheduleContratoVendaServicoSync } from "./sync/contratoVendaServicoSync";
import { scheduleContratoVendaReajusteSync } from "./sync/contratoVendaReajusteSync";
import { schedulePedidoItemServicoSync } from "./sync/pedidoItemServicoSync";
import { schedulePedidoItemProdutoSync } from "./sync/pedidoItemProdutoSync";
import { schedulePedidoRateioSync } from "./sync/pedidoRateioSync";
import { recuperarEnviosInterrompidos, scheduleOutboxSeniorSync } from "./sync/outboxSenior";
import { recuperarEnviosDespesaInterrompidos, scheduleOutboxSeniorDespesaSync } from "./sync/outboxSeniorDespesa";
import { recuperarEnviosSituacaoInterrompidos, scheduleOutboxSeniorPropostaSync } from "./sync/outboxSeniorProposta";
import { agendarParadaAutomatica } from "./sync/pararExecucoesAutomaticamente";
import { agendarParadaPorFechamento } from "./sync/pararSessoesAoFecharPagina";
import { agendarAcoesVencidas } from "./sync/acoesEficienciaVencidas";
import { agendarPrazosDeContestacao } from "./sync/planoPrazosContestacao";
import { agendarFechamentoDescontos } from "./sync/fechamentoDescontos";
import { scheduleFilaSemanalSync } from "./kyria/filaSemanalSync";
import { agendarRegistroDeLeituras } from "./kyria/registroLeitura";
import { descontosRouter } from "./routes/descontos";
import { bonificacaoRouter } from "./routes/bonificacao";
import { treinamentoRouter } from "./routes/treinamento";
import { agendarAvisosDeVencimento } from "./sync/treinamentoVencimentos";
import { treinamentoPdiRouter } from "./routes/treinamentoPdi";
import { agendarParadaSessoesPdi } from "./sync/pararSessoesPdi";
import { analisesKyriaRouter } from "./routes/analisesKyria";
import { carregarFiltrosAtivos } from "./sync/filtrosAtivos";
import { carregarModosVarreduraAtivos } from "./sync/politicaVarredura";
import { carregarTamanhosLoteAtivos } from "./sync/politicaLote";
import { TODOS_OS_SYNC_JOBS } from "./sync/registry";
import { agendarSyncHcm } from "./sync/agendamentoHcm";

garantirDiretorioUploads();

const app = express();
// Desliga o ETag automático do Express pra API — com ele, o navegador guarda cada resposta
// autenticada e revalida via If-None-Match, e o servidor então responde 304 SEM recalcular
// headers como X-Renewed-Token (29/08/2026, incidente em produção: ver o middleware no-store
// logo abaixo pro porquê disso quebrava sessão de verdade). express.static (avatares) gera o
// próprio ETag por fora, não é afetado.
app.set("etag", false);
app.use(express.json());
app.use(attachCorrelationId);

// Única pasta de upload servida como estático — sem requireAuth de propósito, avatar
// precisa carregar via <img src> puro (sem header Authorization). Cache-busting vem da
// query string `?v=timestamp` gravada em User.fotoUrl a cada troca, não de headers HTTP.
app.use("/uploads/avatars", express.static(AVATARS_DIR));

// INCIDENTE EM PRODUÇÃO (29/08/2026): toda resposta JSON da API saía com ETag e sem
// Cache-Control — o Chrome cacheava, e ao revalidar (If-None-Match) o servidor respondia 304
// sem reemitir X-Renewed-Token. O navegador então entregava ao JS a resposta ARMAZENADA,
// headers antigos inclusos — o interceptor de renovação por deslizamento (AuthContext.tsx)
// achava um X-Renewed-Token de HORAS atrás, já expirado (ou de outra sessão, no caso do menu
// vazando pra conta errada), e sobrescrevia o token válido por ele. Próxima /auth/me: 401,
// auto-logout. Reproduzível sempre que /api/atividades/minha-sessao-aberta (corpo estável,
// consultado em toda tela por VigiaFimDeJornada.tsx) batia 304 logo depois do login. Nenhuma
// resposta de API deve ir pro cache do navegador — cada uma é específica da sessão que a pediu.
app.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

app.use("/auth", authRouter);
app.use("/perfil", perfilRouter);
app.use("/desktop", desktopRouter);
app.use("/dashboard", dashboardRouter);
app.use("/financeiro", financeiroRouter);
app.use("/financeiro/recebimentos", recebimentosRouter);
app.use("/financeiro/inadimplencia", inadimplenciaRouter);
app.use("/financeiro/clientes", clientesFinanceiroRouter);
app.use("/financeiro/fluxo-caixa", fluxoCaixaRouter);
app.use("/financeiro/historico", historicoFinanceiroRouter);
app.use("/contabil", contabilRouter);
app.use("/rentabilidade", rentabilidadeIndicadoresRouter);
app.use("/consultores-vinculos", consultoresVinculosRouter);
app.use("/custo-hora", custoHoraRouter);
app.use("/projetos", projetosRouter);
app.use("/gestao-propostas", gestaoPropostasRouter);
app.use("/atividades", atividadesRouter);
app.use("/apontamentos", apontamentosRouter);
app.use("/rats", ratsRouter);
app.use("/pedidos", pedidosRouter);
app.use("/analise-faturamento", analiseFaturamentoRouter);
app.use("/pedido-visualizacao", pedidoVisualizacaoRouter);
app.use("/rat-visualizacao", ratVisualizacaoRouter);
app.use("/notificacoes", notificacoesRouter);
app.use("/users", usersRouter);
app.use("/sincronizacao", sincronizacaoRouter);
app.use("/sync-erp", syncErpRouter);
app.use("/sync-hcm", syncHcmRouter);
app.use("/rh", rhRouter);
// Montado ANTES de "/sync-kyria" de propósito: como "/sync-kyria" é prefixo de
// "/sync-kyria/mapping", o Express dá a primeira chance ao mount registrado primeiro — se fosse
// ao contrário, toda requisição pra /sync-kyria/mapping/* passaria (sem bater rota nenhuma) por
// dentro do syncKyriaRouter antes de cair aqui, um fallthrough correto mas frágil de manter.
app.use("/sync-kyria/mapping", syncKyriaMappingRouter);
app.use("/sync-kyria/dados", syncKyriaDadosRouter);
app.use("/sync-kyria/departamentos-times", syncKyriaDepartamentosRouter);
app.use("/sync-kyria", syncKyriaRouter);
app.use("/sync-seniorx", syncSeniorXRouter);
app.use("/alocacao", alocacaoRouter);
app.use("/eficiencia", eficienciaRouter);
app.use("/plano-evolucao", planoEvolucaoRouter);
// ÚNICA rota pública do CaxHub (sem login): o cliente responde a Avaliação de Clientes do Plano de Evolução por link com token.
app.use("/publico/avaliacao-cliente", planoAvaliacaoPublicaRouter);
app.use("/solicitacoes-excedente", solicitacoesExcedenteRouter);
app.use("/solicitacoes-apontamento", solicitacoesApontamentoRouter);
app.use("/solicitacoes-ajuste", solicitacoesAjusteRouter);
app.use("/solicitacoes-config-proposta", solicitacoesConfigPropostaRouter);
app.use("/solicitacoes-viagem", solicitacoesViagemRouter);
app.use("/jornadas", jornadasRouter);
app.use("/calendario", calendarioRouter);
app.use("/ferias", feriasRouter);
app.use("/proposta-visualizacao", propostaVisualizacaoRouter);
app.use("/auditoria", auditoriaRouter);
app.use("/painel-tv", painelTvRouter);
app.use("/5s", gestao5sRouter);
app.use("/metas-comercial", metasComercialRouter);
app.use("/descontos", descontosRouter);
app.use("/bonificacao", bonificacaoRouter);
// O do PDI antes: é o acesso de qualquer usuário ao próprio PDI (o /treinamento é só da gestão).
app.use("/treinamento/pdi", treinamentoPdiRouter);
app.use("/treinamento", treinamentoRouter);
app.use("/analises-kyria", analisesKyriaRouter);

const port = process.env.PORT ? Number(process.env.PORT) : 3001;

// Fase 3 do plano de filtros na importação: carrega o snapshot de filtros ativos ANTES de
// aceitar qualquer requisição/agendar qualquer cron — senão a primeira sincronização
// disparada logo após o boot rodaria sem filtro nenhum até o carregamento terminar. Hoje é
// instantâneo (só pedidos-sync pode ter filtro salvo, ver JOBS_COM_FILTRO em registry.ts);
// se falhar, loga bem alto e sobe do mesmo jeito sem filtro nenhum — sem filtro é o estado
// seguro (espelho completo), travar o boot por causa disso seria pior que o problema.
async function iniciar() {
  try {
    await carregarFiltrosAtivos(TODOS_OS_SYNC_JOBS);
  } catch (error) {
    console.error("[boot] falhou ao carregar filtros ativos — subindo sem filtro nenhum:", error instanceof Error ? error.message : error);
  }

  // Mesmo cuidado do carregamento de filtros acima: carregar ANTES de aceitar requisição ou
  // agendar cron, senão a primeira sincronização rodaria com o modo de varredura errado até
  // o carregamento terminar. Falha aqui sobe sem varredura nenhuma (default "desligada" do
  // Map vazio) — estado seguro, nunca marca nada sozinho.
  try {
    await carregarModosVarreduraAtivos();
  } catch (error) {
    console.error("[boot] falhou ao carregar modos de varredura — subindo com varredura desligada em tudo:", error instanceof Error ? error.message : error);
  }

  try {
    await carregarTamanhosLoteAtivos();
  } catch (error) {
    console.error(
      "[boot] falhou ao carregar tamanhos de lote configurados — subindo com o default (1000) em tudo:",
      error instanceof Error ? error.message : error
    );
  }

  // Envio ao Senior que estava em voo quando o processo anterior morreu fica preso em "enviando"
  // pra sempre (a varredura só lê "pendente"). Recuperar ANTES de aceitar requisição e de agendar
  // o cron; falha aqui sobe do mesmo jeito, só deixa a pendência presa como antes.
  try {
    await recuperarEnviosInterrompidos();
    await recuperarEnviosDespesaInterrompidos();
    await recuperarEnviosSituacaoInterrompidos();
  } catch (error) {
    console.error("[boot] falhou ao recuperar envios interrompidos ao Senior:", error instanceof Error ? error.message : error);
  }

  app.listen(port, () => {
    console.log(`CaxHub backend rodando na porta ${port}`);
    // Mesma ordem de dependência do registry (sync/registry.ts) — ver lá o porquê de
    // Portador e Transação virem antes dos Títulos.
    scheduleEmpresaSync();
    scheduleFilialSync();
    scheduleClienteSync();
    scheduleTipoTituloSync();
    schedulePortadorSync();
    scheduleTransacaoSync();
    scheduleTituloReceberSync();
    scheduleMovimentoTituloReceberSync();
    scheduleRepresentanteSync();
    scheduleFornecedorSync();
    scheduleCentroCustoSync();
    scheduleMovimentoContaSync();
    scheduleTituloPagarSync();
    scheduleMovimentoTituloPagarSync();
    scheduleRateioTituloPagarSync();
    scheduleNaturezaFinanceiraSync();
    scheduleMoedaSync();
    scheduleContaCorrenteSync();
    schedulePropostaSync();
    schedulePropostaItemSync();
    scheduleConsultorSync();
    scheduleContratoConsultorSync();
    scheduleDepartamentoGestorSync();
    scheduleDepartamentoTimeSync();
    scheduleFasePropostaSync();
    scheduleAtividadeConsultorSync();
    scheduleRatSync();
    scheduleRatItemSync();
    schedulePedidoSync();
    scheduleFormaPagamentoSync();
    scheduleCondicaoPagamentoSync();
    schedulePlanoContabilSync();
    scheduleLancamentoContabilSync();
    scheduleRateioLancamentoSync();
    scheduleHistoricoPadraoSync();
    scheduleModeloPlanoSync();
    scheduleProjetoSync();
    scheduleContratoCompraSync();
    scheduleContratoCompraServicoSync();
    scheduleContratoCompraReajusteSync();
    scheduleCustoHoraJob();
    scheduleOrcamentoContabilSync();
    scheduleRotaViagemSync();
    schedulePercursoViagemSync();
    scheduleRotaPercursoSync();
    scheduleRegistroDespesaViagemSync();
    // Catálogo de Produtos/Derivações/Serviços (24/08/2026) — Produto antes de Derivação
    // (FK real DerivacaoProduto -> Produto, ver registry.ts); Serviço é independente.
    scheduleProdutoSync();
    scheduleDerivacaoProdutoSync();
    scheduleServicoSync();
    // Família da NF de venda — cabeçalho antes dos itens (FK real), rateio por último.
    scheduleNotaFiscalVendaSync();
    scheduleItemServicoNfVendaSync();
    scheduleItemProdutoNfVendaSync();
    scheduleRateioNfVendaSync();
    scheduleMetaAnualSync();
    scheduleContratoVendaSync();
    scheduleContratoVendaServicoSync();
    scheduleContratoVendaReajusteSync();
    schedulePedidoItemServicoSync();
    schedulePedidoItemProdutoSync();
    schedulePedidoRateioSync();
    // Senior HCM (módulo RH): 27 tabelas encadeadas num cron só, só se o canal do HCM estiver configurado.
    agendarSyncHcm();
    scheduleOutboxSeniorSync();
    scheduleOutboxSeniorDespesaSync();
    scheduleOutboxSeniorPropostaSync();
    // Não é sync com o Senior: fecha sessão de execução que passou do teto de horas ou do
    // fim do expediente (5 em 5 min), e a que ficou sem resposta depois de a aba fechar
    // (15 em 15s — cadência bem mais curta, ver o comentário no arquivo).
    agendarParadaAutomatica();
    agendarParadaPorFechamento();
    // Plano de ação do Painel de Eficiência: avisa pelo sino a ação que passou do prazo (de hora em hora, dias úteis).
    agendarAcoesVencidas();
    agendarPrazosDeContestacao();
    // Treinamento: avisa pelo sino as certificações da Universidade Corporativa a 60/30/0 dias do vencimento (agrupado, de hora em hora em dias úteis).
    agendarAvisosDeVencimento();
    agendarParadaSessoesPdi();
    // Gestão de Descontos: fecha a competência que acabou (reparte a nota do consultor entre as parcelas), todo dia 03:10, idempotente.
    agendarFechamentoDescontos();
    // Kyria — segunda origem de dados, ao lado do Senior (ver src/kyria/).
    scheduleKyriaTeamsSync();
    scheduleKyriaMembersSync();
    scheduleKyriaCustomersSync();
    scheduleKyriaTicketStatusesSync();
    scheduleKyriaLabelGroupsSync();
    scheduleKyriaLabelsSync();
    scheduleKyriaTicketsSync();
    scheduleKyriaTicketHoursSync();
    scheduleKyriaCustomerHoursSync();
    scheduleKyriaTimeEntriesSync();
    scheduleKyriaTicketLabelsSync();
    scheduleKyriaTicketFieldsSync();
    scheduleKyriaTicketFieldValuesSync();
    scheduleKyriaTicketHistorySync();

    // Senior X (Recrutamento e Seleção) — só agenda o job cujo login está no .env (ver src/seniorx/).
    agendarSeniorx({
      usuarioConfigurado: seniorxUsuarioConfigurado(),
      chaveConfigurada: seniorxChaveConfigurada(),
      agendadores: {
        [SENIORX_VAGAS_JOB]: scheduleSeniorxVagasSync,
        [SENIORX_REQUISICOES_JOB]: scheduleSeniorxRequisicoesSync,
        [SENIORX_INDICADORES_JOB]: scheduleSeniorxIndicadoresSync,
        [SENIORX_PDI_JOB]: scheduleSeniorxPdiSync,
      },
    });
    scheduleFilaSemanalSync();
    agendarRegistroDeLeituras();
  });
}

iniciar();
