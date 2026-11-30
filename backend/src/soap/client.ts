import axios from "axios";
import { XMLParser } from "fast-xml-parser";
import { conexaoSenior, garantirEscritaNoSenior, SistemaSenior } from "../config/sistemaSenior";

const SENIOR_NAMESPACE = "http://services.senior.com.br";

const parser = new XMLParser({ ignoreAttributes: false });

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// ---------------------------------------------------------------------------
// Erros do Senior — TRÊS camadas, e cada uma fala por um canal diferente.
// Medido contra o serviço real em 04/08/2026:
//
//   1. SOAP Fault      HTTP 4xx/5xx, com o motivo em <faultstring>. Ex.: chamar uma porta
//                      inexistente devolve 400 e "A porta "x" não foi encontrada na lista
//                      de serviços". O axios LANÇA nesse caso, então a resposta nunca
//                      chega ao parser — e era aqui que o CaxHub perdia tudo, guardando só
//                      "Request failed with status code 400". Ver a pendência 132.
//   2. erroExecucao    HTTP 200 com o campo preenchido. Ex.: SQL inválido devolve
//                      "Ocorreu um erro ao executar o serviço "Consulta Genérica": ...".
//   3. statusProcesso  HTTP 200, campo != 1 — recusa de negócio de registrarAtividades,
//                      com o texto em `mensagemProcesso` (o geral) e no `msg` do item (o
//                      específico). O nome do campo é `mensagemProcesso`, confirmado no
//                      XSD publicado: `mensagemRetorno` não existe em nenhuma operação.
//
// A precedência é essa mesma ordem: fault > erroExecucao > statusProcesso.
// ---------------------------------------------------------------------------

/** Texto do <faultstring> de um SOAP Fault, quando a resposta de erro trouxer um. */
function faultstringDaResposta(corpo: unknown): string | null {
  if (typeof corpo !== "string" || corpo === "") return null;
  try {
    const fault = parser.parse(corpo)?.["S:Envelope"]?.["S:Body"]?.["S:Fault"];
    const texto = fault?.faultstring;
    if (typeof texto === "string" && texto.trim() !== "") return texto.trim();
  } catch {
    // Corpo que não é XML — cai no recorte cru abaixo, melhor que perder a informação.
  }
  return null;
}

// Traduz a falha de uma chamada SOAP na mensagem mais informativa disponível. Sem isto,
// todo erro de transporte vira "Request failed with status code 400" e o motivo que o
// Senior mandou junto é jogado fora.
export function mensagemDeFalhaSoap(erro: unknown, operacao: string): string {
  if (axios.isAxiosError(erro) && erro.response) {
    const fault = faultstringDaResposta(erro.response.data);
    if (fault) return `Senior recusou "${operacao}" (HTTP ${erro.response.status}): ${fault}`;
    const cru = typeof erro.response.data === "string" ? erro.response.data.slice(0, 500) : "";
    return `Senior recusou "${operacao}" (HTTP ${erro.response.status})${cru ? `: ${cru}` : " — sem corpo na resposta"}`;
  }
  return erro instanceof Error ? erro.message : String(erro);
}

export interface RunSqlOptions {
  limit?: number;
  offSet?: number;
  /** Sistema Senior que recebe a consulta; omitido = ERP (comportamento de sempre). */
  sistema?: SistemaSenior;
  /** Prazo da chamada em ms; omitido = 20 s. Quem tem alguém esperando na tela (login) pede menos. */
  timeoutMs?: number;
}

/**
 * Executa uma consulta SQL através do serviço "Consulta Genérica" do Senior
 * ERP (operação `getData` do WSDL sapiens_Synccom_br_CaxHub). O serviço usa
 * FOR JSON do SQL Server internamente, então toda coluna do SELECT precisa
 * de um alias (ex.: `SELECT 1 AS exemplo`), senão o serviço retorna erro.
 *
 * A resposta vem com o JSON em base64 dentro de `pmJsonResponse`.
 */
export async function runSqlViaSoap(query: string, options: RunSqlOptions = {}): Promise<unknown[]> {
  const { url: soapUrl, usuario: soapUser, senha: soapPassword } = conexaoSenior(options.sistema ?? "erp");

  const endpoint = soapUrl.replace(/\?wsdl$/i, "");

  const parametersXml = [
    `<query><![CDATA[${query}]]></query>`,
    options.limit !== undefined ? `<limit>${options.limit}</limit>` : "",
    options.offSet !== undefined ? `<offSet>${options.offSet}</offSet>` : "",
  ].join("");

  const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="${SENIOR_NAMESPACE}">
  <soapenv:Header/>
  <soapenv:Body>
    <ser:getData>
      <user>${escapeXml(soapUser)}</user>
      <password>${escapeXml(soapPassword)}</password>
      <encryption>0</encryption>
      <parameters>${parametersXml}</parameters>
    </ser:getData>
  </soapenv:Body>
</soapenv:Envelope>`;

  const response = await axios
    .post(endpoint, envelope, {
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        SOAPAction: '""',
      },
      timeout: options.timeoutMs ?? 20000,
    })
    .catch((erro) => {
      throw new Error(mensagemDeFalhaSoap(erro, "getData"));
    });

  const parsed = parser.parse(response.data);
  const result = parsed?.["S:Envelope"]?.["S:Body"]?.["ns2:getDataResponse"]?.result;

  if (!result) {
    throw new Error("Resposta SOAP em formato inesperado — ajustar parsing em soap/client.ts");
  }

  if (typeof result.erroExecucao === "string") {
    throw new Error(`Erro no serviço Senior: ${result.erroExecucao}`);
  }

  if (typeof result.pmJsonResponse !== "string") {
    return [];
  }

  // O conteúdo dentro do base64 vem em Windows-1252, não UTF-8 — decodificar como utf-8
  // corrompe acentos (ex.: "Aliança" virava "Alian�a").
  //
  // E NÃO é Latin-1, embora se pareça: os dois só coincidem de 0xA0 pra cima. Na faixa
  // 0x80–0x9F o Windows-1252 tem pontuação (travessão, aspas curvas, bullet, reticências)
  // onde o Latin-1 tem caracteres de controle. Decodificar como "latin1" — como se fazia
  // aqui até 30/07/2026 — transformava todo travessão num controle invisível, que aparecia
  // como quadradinho na tela; 543 registros ficaram assim antes de alguém notar (ver a
  // migration 20260730_reparo_encoding_windows1252). `TextDecoder` resolve sem dependência
  // nova: o Node 18+ já vem com ICU completo.
  const json = new TextDecoder("windows-1252").decode(Buffer.from(result.pmJsonResponse, "base64"));
  return JSON.parse(json);
}

// ---------------------------------------------------------------------------
// Canal de ESCRITA — operação `registrarAtividades` do mesmo serviço.
//
// Grava RAT e Itens de RAT no Senior a partir dos apontamentos confirmados no CaxHub.
// Publicada em 29/07/2026; até então o serviço só expunha `getData` (leitura) e o envio
// era um stub que sempre falhava (ver sync/outboxSenior.ts).
// ---------------------------------------------------------------------------

// Data no formato que o serviço espera: dd/mm/yyyy.
// Formata em UTC de propósito: `RatItem.datati` é @db.Date, gravado como meia-noite UTC,
// e formatar em horário local jogaria a data um dia pra trás em fuso negativo (o Brasil).
export function formatarDataSenior(data: Date): string {
  const dia = String(data.getUTCDate()).padStart(2, "0");
  const mes = String(data.getUTCMonth() + 1).padStart(2, "0");
  return `${dia}/${mes}/${data.getUTCFullYear()}`;
}

// Hora no formato que o serviço espera: hh:mm.
// A entrada é MINUTOS DESDE A MEIA-NOITE (é assim que horini/horfim vivem no banco,
// confirmado contra amostra real do Senior: 480 = 08:00), nunca HHMM — tratar como HHMM
// produziria "4:80" a partir de 480.
export function formatarHoraSenior(minutosDesdeMeiaNoite: number): string {
  const horas = Math.trunc(minutosDesdeMeiaNoite / 60);
  const minutos = minutosDesdeMeiaNoite % 60;
  return `${String(horas).padStart(2, "0")}:${String(minutos).padStart(2, "0")}`;
}

// Constantes do contrato, num lugar só: o job de envio (sync/outboxSenior.ts) e o script
// de verificação manual (prisma/verificarEnvioApontamento.ts) precisam concordar, senão o
// script valida um payload diferente do que a aplicação manda de verdade.

/** Identificador externo mandado ao Senior: o ID local puro, nos dois níveis. */
export const ideExtRat = (ratId: number) => String(ratId);
export const ideExtItem = (ratItemId: number) => String(ratItemId);

/** Sistema de origem, com a grafia exata que o serviço espera. */
export const SIS_ORI = process.env.SENIOR_SIS_ORI ?? "CaxHub";

// Domínio de tipEve no Senior: I = Incluir, E = Excluir, A = Alterar.
// Apontamento usa "I" na confirmação e "A" na manutenção de sessão já registrada (só admin, RAT
// Digitada — PATCH /apontamentos/:id/sessao; o Senior casa a linha pelo `ideExt` do item + `numRat`,
// ver enviarEdicaoApontamento em sync/outboxSenior.ts). "E" continua sem uso: excluir apontamento
// registrado segue bloqueado (ver routes/apontamentos.ts).
export const TIP_EVE_INCLUIR = "I";
export const TIP_EVE = process.env.SENIOR_TIP_EVE ?? TIP_EVE_INCLUIR;

export interface ItemAtividadeSenior {
  /** Identificador externo do item — é a alça pra casar a resposta e pra reconciliar. */
  ideExt: string;
  seqite: number;
  datAti: string;
  horIni: string;
  horFim: string;
  desAti: string;
  /**
   * Vincula o apontamento à alocação (AtividadeConsultor.seqati) que ele executa — campo
   * novo no contrato do Senior, publicado em 17/08/2026 (confirmado contra o `?xsd` real
   * antes de usar: `CaxHubregistrarAtividadesInitens` ganhou `seqAti` ao lado de `seqite`).
   * Opcional pra não quebrar reprocessamento de pendência antiga da fila (enfileirada antes
   * deste campo existir) — mas `confirmarSessao` (routes/apontamentos.ts) passa a garantir
   * que toda sessão nova nasce com ele preenchido. Sem isso, o Senior não tinha como linkar
   * o apontamento a uma alocação específica e gravava USU_SeqAti=0 na IAT, quebrando "horas
   * realizadas" do nosso lado (domain/tetoAtividade.ts casa RatItem.seqati com
   * AtividadeConsultor.seqati — sem bater, a hora trabalhada não entra na conta).
   */
  seqAti?: number;
}

export interface RegistrarAtividadesPayload {
  codEmp: number;
  codFor: number;
  codPro: number;
  /** Identificador externo da RAT. Reenviar o mesmo valor ANEXA à mesma RAT no Senior. */
  ideExt: string;
  sisOri: string;
  tipEve: string;
  itens: ItemAtividadeSenior[];
  /**
   * RAT de destino explícita: anexar os itens NESTA RAT (Digitada) do Senior. Pedido ao
   * desenvolvedor Senior em 25/09/2026 (publicado em homologação e produção no mesmo dia) —
   * sem ele é o Senior quem escolhe a RAT aberta, e quem confirma a sessão não consegue
   * separar o trabalho por filial do cliente (RATs da proposta 7935, uma por filial).
   */
  numRat?: number;
  /** "S" = abrir RAT nova, nunca anexar numa aberta. Mesma origem de `numRat`. */
  gerRat?: "S";
}


export interface ItemRegistrado {
  ideExt: string | null;
  seqIte: number | null;
  seqRat: number | null;
  status: number | null;
  msg: string | null;
}

// Camada 3: recusa de negócio. `statusProcesso` 1 é sucesso — qualquer outro valor é
// recusa, e o texto vem em `mensagemProcesso` (geral) e no `msg` do item (específico).
// Os dois entram juntos porque nem sempre os dois vêm preenchidos, e qual deles traz o
// motivo varia com a recusa.
export function mensagemDeRecusa(
  resposta: Pick<RegistrarAtividadesResposta, "statusProcesso" | "mensagemProcesso">,
  msgDoItem: string | null | undefined
): string | null {
  if (resposta.statusProcesso === 1) return null;
  const detalhes = [resposta.mensagemProcesso, msgDoItem].filter(Boolean).join(" — ");
  return `Senior recusou o registro (statusProcesso=${resposta.statusProcesso}): ${detalhes || "sem mensagem"}`;
}

export interface RegistrarAtividadesResposta {
  /** 1 = sucesso (confirmado com o publicador do serviço). */
  statusProcesso: number | null;
  mensagemProcesso: string | null;
  erroExecucao: string | null;
  resultados: { ideExt: string | null; numRat: number | null; itens: ItemRegistrado[] }[];
}

// O parser XML devolve um objeto só quando há um elemento e array quando há vários —
// normalizar evita ter que testar isso em cada ponto de leitura da resposta.
function comoArray<T>(valor: T | T[] | undefined | null): T[] {
  if (valor == null) return [];
  return Array.isArray(valor) ? valor : [valor];
}

function numeroOuNulo(valor: unknown): number | null {
  if (valor == null || valor === "") return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

function textoOuNulo(valor: unknown): string | null {
  return typeof valor === "string" && valor !== "" ? valor : null;
}

// `ideExt` vai como o ID local puro ("27530"), e o parser de XML converte isso em NÚMERO
// na volta. Normalizar pra string aqui é o que mantém o casamento da resposta funcionando
// — sem isso o valor viraria null e a leitura cairia no "pega o primeiro resultado", que
// só não quebra porque hoje se envia um item por vez.
function ideExtOuNulo(valor: unknown): string | null {
  if (typeof valor === "string") return valor === "" ? null : valor;
  if (typeof valor === "number") return String(valor);
  return null;
}

/** Monta o XML que seria enviado, sem enviar — usado pelo script de verificação manual. */
export function montarEnvelopeRegistrarAtividades(payload: RegistrarAtividadesPayload, user: string, password: string): string {
  const itensXml = payload.itens
    .map(
      (i) =>
        `<itens>` +
        `<datAti>${escapeXml(i.datAti)}</datAti>` +
        `<desAti>${escapeXml(i.desAti)}</desAti>` +
        `<horFim>${escapeXml(i.horFim)}</horFim>` +
        `<horIni>${escapeXml(i.horIni)}</horIni>` +
        `<ideExt>${escapeXml(i.ideExt)}</ideExt>` +
        (i.seqAti != null ? `<seqAti>${i.seqAti}</seqAti>` : "") +
        `<seqite>${i.seqite}</seqite>` +
        `</itens>`
    )
    .join("");

  const parametersXml =
    `<codEmp>${payload.codEmp}</codEmp>` +
    `<codFor>${payload.codFor}</codFor>` +
    `<codPro>${payload.codPro}</codPro>` +
    // Ordem alfabética, igual ao XSD (conferido em homologação e produção, 25/09/2026).
    (payload.gerRat ? `<gerRat>${payload.gerRat}</gerRat>` : "") +
    `<ideExt>${escapeXml(payload.ideExt)}</ideExt>` +
    itensXml +
    (payload.numRat != null ? `<numRat>${payload.numRat}</numRat>` : "") +
    `<sisOri>${escapeXml(payload.sisOri)}</sisOri>` +
    `<tipEve>${escapeXml(payload.tipEve)}</tipEve>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="${SENIOR_NAMESPACE}">
  <soapenv:Header/>
  <soapenv:Body>
    <ser:registrarAtividades>
      <user>${escapeXml(user)}</user>
      <password>${escapeXml(password)}</password>
      <encryption>0</encryption>
      <parameters>${parametersXml}</parameters>
    </ser:registrarAtividades>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/**
 * Registra apontamentos (RAT + itens) no Senior.
 *
 * Não interpreta sucesso/fracasso — devolve a resposta normalizada e deixa a decisão pro
 * chamador (sync/outboxSenior.ts), que é quem sabe o que fazer com cada item. Só lança
 * quando a chamada em si falha (rede, XML inesperado, erroExecucao preenchido).
 */
export async function registrarAtividadesViaSoap(payload: RegistrarAtividadesPayload): Promise<RegistrarAtividadesResposta> {
  garantirEscritaNoSenior("registrarAtividades");
  const soapUrl = process.env.SOAP_URL;
  const soapUser = process.env.SOAP_USER;
  const soapPassword = process.env.SOAP_PASSWORD;

  if (!soapUrl || !soapUser || !soapPassword) {
    throw new Error("SOAP_URL, SOAP_USER e SOAP_PASSWORD precisam estar definidos no .env");
  }

  const endpoint = soapUrl.replace(/\?wsdl$/i, "");
  const envelope = montarEnvelopeRegistrarAtividades(payload, soapUser, soapPassword);

  const response = await axios
    .post(endpoint, envelope, {
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""' },
      timeout: 20000,
    })
    .catch((erro) => {
      throw new Error(mensagemDeFalhaSoap(erro, "registrarAtividades"));
    });

  const parsed = parser.parse(response.data);
  const result = parsed?.["S:Envelope"]?.["S:Body"]?.["ns2:registrarAtividadesResponse"]?.result;

  if (!result) {
    throw new Error("Resposta SOAP de registrarAtividades em formato inesperado — ajustar parsing em soap/client.ts");
  }

  const erroExecucao = textoOuNulo(result.erroExecucao);
  if (erroExecucao) {
    throw new Error(`Erro no serviço Senior (registrarAtividades): ${erroExecucao}`);
  }

  return {
    // camada 3 fica pro chamador (ver mensagemDeRecusa) — ele é quem tem o item da
    // resposta em mãos, e o motivo específico costuma vir no `msg` dele.
    statusProcesso: numeroOuNulo(result.statusProcesso),
    mensagemProcesso: textoOuNulo(result.mensagemProcesso),
    erroExecucao,
    resultados: comoArray<Record<string, unknown>>(result.result).map((r) => ({
      ideExt: ideExtOuNulo(r.ideExt),
      numRat: numeroOuNulo(r.numRat),
      itens: comoArray<Record<string, unknown>>(r.itens as never).map((i) => ({
        ideExt: ideExtOuNulo(i.ideExt),
        seqIte: numeroOuNulo(i.seqIte),
        seqRat: numeroOuNulo(i.seqRat),
        status: numeroOuNulo(i.status),
        msg: textoOuNulo(i.msg),
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Canal de ESCRITA — operação `alocarAtividades`, do mesmo serviço.
//
// Grava/altera/exclui a alocação de um consultor num item de proposta (espelho local:
// AtividadeConsultor / USU_TE077ATI). Publicada em 10/08/2026 — confirmada baixando o WSDL
// e o `?xsd` reais (mesmo método usado pra descobrir `registrarAtividades`). Contrato
// (`CaxHubalocarAtividadesIn/Out`): mesma forma de duas camadas de erro (erroExecucao,
// statusProcesso/mensagemProcesso) e mesmo domínio de tipEve (I/E/A) — só que aqui os TRÊS
// valores fazem sentido de verdade: alocação tem exclusão de fato no Senior, diferente de
// apontamento (registrarAtividades nunca usa "E", o serviço não tem como desfazer aquele).
//
// `qtdHor`/`hrsExc` são string no XSD, sem formato declarado — o mesmo "HH:MM" de
// horIni/horFim (ver formatarHoraSenior), confirmado pelo Vitor (14/09/2026) junto com o
// publicador do serviço.
//
// `desAti` (Descrição da atividade) foi publicado junto com `hrsExc` (14/09/2026) — irmão do
// `desAti` que `registrarAtividades` já manda, mas com outra fonte: lá vem do que o consultor
// escreveu (RatItem.desati); aqui vem do nome da atividade no Cronograma
// (EstruturaAtividade.nome, via AtividadeConsultor.estruturaAtividadeId). Só existe alocação em
// modo "estrutura" — em modo "item" (aloca direto no item da proposta, sem Cronograma) não há
// nome de atividade pra mandar, então o campo fica ausente (ver montarPayloadAlocacao em
// sync/outboxSenior.ts). Sem truncamento: o limite real do campo lá ainda não foi confirmado.
// ---------------------------------------------------------------------------

/** Identificador externo mandado ao Senior pra alocação: o id local de AtividadeConsultor. */
export const ideExtAlocacao = (atividadeConsultorId: number) => String(atividadeConsultorId);

export const TIP_EVE_ALTERAR = "A";
export const TIP_EVE_EXCLUIR = "E";

export interface ItemAlocacaoSenior {
  ideExt: string;
  seqite: number;
  /** Ausente ao CRIAR (o Senior gera e devolve); presente ao alterar/excluir. */
  seqAti?: number;
  /** Ausente ao EXCLUIR (nada a informar) — presente ao criar/alterar. */
  qtdHor?: string;
  /** Horas excedentes autorizadas (AtividadeConsultor.horasExcedentes) — só quando > 0. */
  hrsExc?: string;
  /** Nome da atividade no Cronograma (EstruturaAtividade.nome) — ausente ao EXCLUIR e ausente
   * quando a alocação é modo "item" (sem nó de Cronograma vinculado). */
  desAti?: string;
}

export interface AlocarAtividadesPayload {
  codEmp: number;
  codFor: number;
  codPro: number;
  /** Mesmo espírito do ideExt de registrarAtividades — aqui vale o mesmo id do item, já
   * que uma alocação não tem um "cabeçalho" separado como a RAT tem (não testado em lote). */
  ideExt: string;
  sisOri: string;
  tipEve: string;
  itens: ItemAlocacaoSenior[];
}

export interface ItemAlocacaoRegistrado {
  ideExt: string | null;
  seqAti: number | null;
  seqIte: number | null;
  status: number | null;
  msg: string | null;
}

export interface AlocarAtividadesResposta {
  statusProcesso: number | null;
  mensagemProcesso: string | null;
  erroExecucao: string | null;
  resultados: { ideExt: string | null; itens: ItemAlocacaoRegistrado[] }[];
}

/** Monta o XML que seria enviado, sem enviar — mesmo uso do irmão de registrarAtividades. */
export function montarEnvelopeAlocarAtividades(payload: AlocarAtividadesPayload, user: string, password: string): string {
  const itensXml = payload.itens
    .map(
      (i) =>
        `<itens>` +
        (i.desAti != null ? `<desAti>${escapeXml(i.desAti)}</desAti>` : "") +
        (i.hrsExc != null ? `<hrsExc>${escapeXml(i.hrsExc)}</hrsExc>` : "") +
        `<ideExt>${escapeXml(i.ideExt)}</ideExt>` +
        (i.qtdHor != null ? `<qtdHor>${escapeXml(i.qtdHor)}</qtdHor>` : "") +
        (i.seqAti != null ? `<seqAti>${i.seqAti}</seqAti>` : "") +
        `<seqite>${i.seqite}</seqite>` +
        `</itens>`
    )
    .join("");

  const parametersXml =
    `<codEmp>${payload.codEmp}</codEmp>` +
    `<codFor>${payload.codFor}</codFor>` +
    `<codPro>${payload.codPro}</codPro>` +
    `<ideExt>${escapeXml(payload.ideExt)}</ideExt>` +
    itensXml +
    `<sisOri>${escapeXml(payload.sisOri)}</sisOri>` +
    `<tipEve>${escapeXml(payload.tipEve)}</tipEve>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="${SENIOR_NAMESPACE}">
  <soapenv:Header/>
  <soapenv:Body>
    <ser:alocarAtividades>
      <user>${escapeXml(user)}</user>
      <password>${escapeXml(password)}</password>
      <encryption>0</encryption>
      <parameters>${parametersXml}</parameters>
    </ser:alocarAtividades>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/**
 * Cria/altera/exclui a alocação de um consultor num item, via `alocarAtividades`.
 *
 * Mesmo contrato de responsabilidade que `registrarAtividadesViaSoap`: não decide
 * sucesso/fracasso de negócio, só normaliza a resposta — quem decide é o chamador
 * (sync/outboxSenior.ts).
 */
export async function alocarAtividadesViaSoap(payload: AlocarAtividadesPayload): Promise<AlocarAtividadesResposta> {
  garantirEscritaNoSenior("alocarAtividades");
  const soapUrl = process.env.SOAP_URL;
  const soapUser = process.env.SOAP_USER;
  const soapPassword = process.env.SOAP_PASSWORD;

  if (!soapUrl || !soapUser || !soapPassword) {
    throw new Error("SOAP_URL, SOAP_USER e SOAP_PASSWORD precisam estar definidos no .env");
  }

  const endpoint = soapUrl.replace(/\?wsdl$/i, "");
  const envelope = montarEnvelopeAlocarAtividades(payload, soapUser, soapPassword);

  const response = await axios
    .post(endpoint, envelope, {
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""' },
      timeout: 20000,
    })
    .catch((erro) => {
      throw new Error(mensagemDeFalhaSoap(erro, "alocarAtividades"));
    });

  const parsed = parser.parse(response.data);
  const result = parsed?.["S:Envelope"]?.["S:Body"]?.["ns2:alocarAtividadesResponse"]?.result;

  if (!result) {
    throw new Error("Resposta SOAP de alocarAtividades em formato inesperado — ajustar parsing em soap/client.ts");
  }

  const erroExecucao = textoOuNulo(result.erroExecucao);
  if (erroExecucao) {
    throw new Error(`Erro no serviço Senior (alocarAtividades): ${erroExecucao}`);
  }

  return {
    statusProcesso: numeroOuNulo(result.statusProcesso),
    mensagemProcesso: textoOuNulo(result.mensagemProcesso),
    erroExecucao,
    resultados: comoArray<Record<string, unknown>>(result.result).map((r) => ({
      ideExt: ideExtOuNulo(r.ideExt),
      itens: comoArray<Record<string, unknown>>(r.itens as never).map((i) => ({
        ideExt: ideExtOuNulo(i.ideExt),
        seqAti: numeroOuNulo(i.seqAti),
        seqIte: numeroOuNulo(i.seqIte),
        status: numeroOuNulo(i.status),
        msg: textoOuNulo(i.msg),
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Canal de ESCRITA — operação `ManterItemDespesa`, do mesmo serviço. Publicada em 07/09/2026
// (confirmada baixando o `?wsdl`/`?xsd` reais, mesmo método usado pra descobrir as 3 anteriores).
//
// Grava despesa de viagem (RegistroDespesaViagem / USU_TE777RDV) lançada pelo CaxHub. Contrato
// mais simples que os outros dois: não tem `codFor`/`codPro` (a despesa já pertence a um
// `numRat` existente, sem a ambiguidade de "a qual RAT isso anexa" que `registrarAtividades`
// tem) e a resposta é FLAT — `result[]` traz uma linha por despesa direto, sem aninhar um
// `itens[]` por dentro de um resultado por header como as outras duas.
//
// `tipEve` aqui é campo do ITEM (não do envelope como nos outros dois) — domínio ainda não
// confirmado contra o serviço, mas o operador escreve I/A/E nos outros dois; CaxHub só usa "I"
// por ora (despesa lançada aqui nunca é editada, só criada ou apagada antes do envio).
// ---------------------------------------------------------------------------

/** Identificador externo mandado ao Senior pra despesa: o id local de RegistroDespesaViagem. */
export const ideExtDespesa = (despesaId: number) => String(despesaId);

export interface ItemDespesaSenior {
  ideExt: string;
  /** dd/mm/yyyy — mesmo formato de datAti, ver formatarDataSenior. */
  datRdv: string;
  desRdv: string;
  tipDes: number;
  /** Ausente pra despesa avulsa (só a aba Deslocamento preenche). */
  modDes?: string;
  qtdRdv: number;
  vlrUni: number;
  fatRdv: string;
  /** Ausente pra despesa avulsa — só Deslocamento aponta uma rota (RegistroDespesaViagem.rotid). */
  idRota?: number;
  /** Ausente ao incluir — o Senior gera e devolve em `seqRdv` na resposta. */
  seqRdv?: number;
  tipEve: string;
}

export interface ManterItemDespesaPayload {
  codEmp: number;
  numRat: number;
  sisOri: string;
  despesas: ItemDespesaSenior[];
}

export interface ItemDespesaRegistrado {
  ideExt: string | null;
  seqRdv: number | null;
  status: number | null;
  msg: string | null;
  // Valor unitário e quantidade que o Senior confirmou pra esta despesa — podem vir diferentes
  // do que mandamos (arredondamento/ajuste do lado de lá). O chamador (outboxSeniorDespesa.ts)
  // grava os dois de volta em RegistroDespesaViagem (vlrunt/qtdrdv) depois da confirmação, e
  // recalcula vlrtot em cima deles, pra local nunca divergir do que o ERP tem registrado.
  vlrUni: number | null;
  qtdRdv: number | null;
  // Horas de deslocamento (minutos), calculadas pelo Senior — campo publicado por lá em
  // 09/09/2026, ainda não confirmado contra uma resposta real (mesmo cuidado do nome do
  // elemento de resposta acima): `horDes` segue o mesmo padrão de casing de vlrUni/qtdRdv, mas
  // vale reconferir no primeiro Result de verdade que trouxer o campo.
  horDes: number | null;
}

export interface ManterItemDespesaResposta {
  statusProcesso: number | null;
  mensagemProcesso: string | null;
  erroExecucao: string | null;
  /** Flat — cada entrada já é uma despesa, sem nível de header como em registrarAtividades. */
  resultados: ItemDespesaRegistrado[];
}

/** Monta o XML que seria enviado, sem enviar — mesmo uso dos irmãos de registrarAtividades/alocarAtividades. */
export function montarEnvelopeManterItemDespesa(payload: ManterItemDespesaPayload, user: string, password: string): string {
  const despesasXml = payload.despesas
    .map(
      (d) =>
        `<despesas>` +
        `<datRdv>${escapeXml(d.datRdv)}</datRdv>` +
        `<desRdv>${escapeXml(d.desRdv)}</desRdv>` +
        `<fatRdv>${escapeXml(d.fatRdv)}</fatRdv>` +
        (d.idRota != null ? `<idRota>${d.idRota}</idRota>` : "") +
        `<ideExt>${escapeXml(d.ideExt)}</ideExt>` +
        (d.modDes != null ? `<modDes>${escapeXml(d.modDes)}</modDes>` : "") +
        `<qtdRdv>${d.qtdRdv}</qtdRdv>` +
        (d.seqRdv != null ? `<seqRdv>${d.seqRdv}</seqRdv>` : "") +
        `<tipDes>${d.tipDes}</tipDes>` +
        `<tipEve>${escapeXml(d.tipEve)}</tipEve>` +
        `<vlrUni>${d.vlrUni}</vlrUni>` +
        `</despesas>`
    )
    .join("");

  const parametersXml =
    `<codEmp>${payload.codEmp}</codEmp>` +
    despesasXml +
    `<numRat>${payload.numRat}</numRat>` +
    `<sisOri>${escapeXml(payload.sisOri)}</sisOri>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="${SENIOR_NAMESPACE}">
  <soapenv:Header/>
  <soapenv:Body>
    <ser:ManterItemDespesa>
      <user>${escapeXml(user)}</user>
      <password>${escapeXml(password)}</password>
      <encryption>0</encryption>
      <parameters>${parametersXml}</parameters>
    </ser:ManterItemDespesa>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/**
 * Grava despesa(s) de viagem no Senior via `ManterItemDespesa`.
 *
 * Mesmo contrato de responsabilidade dos irmãos: não decide sucesso/fracasso de negócio, só
 * normaliza a resposta — quem decide é o chamador (sync/outboxSeniorDespesa.ts).
 */
export async function manterItemDespesaViaSoap(payload: ManterItemDespesaPayload): Promise<ManterItemDespesaResposta> {
  garantirEscritaNoSenior("ManterItemDespesa");
  const soapUrl = process.env.SOAP_URL;
  const soapUser = process.env.SOAP_USER;
  const soapPassword = process.env.SOAP_PASSWORD;

  if (!soapUrl || !soapUser || !soapPassword) {
    throw new Error("SOAP_URL, SOAP_USER e SOAP_PASSWORD precisam estar definidos no .env");
  }

  const endpoint = soapUrl.replace(/\?wsdl$/i, "");
  const envelope = montarEnvelopeManterItemDespesa(payload, soapUser, soapPassword);

  const response = await axios
    .post(endpoint, envelope, {
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""' },
      timeout: 20000,
    })
    .catch((erro) => {
      throw new Error(mensagemDeFalhaSoap(erro, "ManterItemDespesa"));
    });

  const parsed = parser.parse(response.data);
  // Nome do elemento de resposta ("ns2:ManterItemDespesaResponse") segue o padrão das outras 3
  // operações — AINDA NÃO confirmado contra uma chamada real (ver prisma/verificarEnvioDespesa.ts).
  const result = parsed?.["S:Envelope"]?.["S:Body"]?.["ns2:ManterItemDespesaResponse"]?.result;

  if (!result) {
    throw new Error("Resposta SOAP de ManterItemDespesa em formato inesperado — ajustar parsing em soap/client.ts");
  }

  const erroExecucao = textoOuNulo(result.erroExecucao);
  if (erroExecucao) {
    throw new Error(`Erro no serviço Senior (ManterItemDespesa): ${erroExecucao}`);
  }

  return {
    statusProcesso: numeroOuNulo(result.statusProcesso),
    mensagemProcesso: textoOuNulo(result.mensagemProcesso),
    erroExecucao,
    resultados: comoArray<Record<string, unknown>>(result.result).map((r) => ({
      ideExt: ideExtOuNulo(r.ideExt),
      seqRdv: numeroOuNulo(r.seqRdv),
      status: numeroOuNulo(r.status),
      msg: textoOuNulo(r.msg),
      vlrUni: numeroOuNulo(r.vlrUni),
      qtdRdv: numeroOuNulo(r.qtdRdv),
      horDes: numeroOuNulo(r.horDes),
    })),
  };
}

// ---------------------------------------------------------------------------
// Canal de ESCRITA — operação `fecharRAT`, do mesmo serviço. Publicada em 13/09/2026.
//
// Fecha uma RAT (USU_TE777RAT) diretamente no Senior — muda a situação dela pra "Fechado"
// (USU_LSITRAT=1) do lado de lá. Contrato mais simples que os outros três: só `codEmp` +
// `numRat`, sem lista de itens/despesas (a operação atua sobre o documento inteiro, não sobre
// linhas dele).
//
// AINDA NÃO confirmado contra o `?wsdl`/`?xsd` reais (mesmo cuidado já registrado em
// `ManterItemDespesa` acima) — o que está garantido pelo publicador (Vitor) é só o semântico de
// `statusProcesso` (0=Erro, 1=Sucesso); nome do elemento de resposta (`ns2:fecharRATResponse`)
// e o formato exato de `mensagemProcesso`/`erroExecucao` seguem por hipótese o mesmo padrão das
// outras 3 operações — confirmar no primeiro envio real (ver prisma/verificarEnvioFechamento.ts)
// e ajustar aqui se vier diferente.
// ---------------------------------------------------------------------------

export interface FecharRatPayload {
  codEmp: number;
  numRat: number;
}

// Sem `resultados[]`: a operação responde pela RAT inteira, não item por item.
export interface FecharRatResposta {
  /** 1 = sucesso (confirmado com o publicador do serviço). */
  statusProcesso: number | null;
  mensagemProcesso: string | null;
  erroExecucao: string | null;
}

/** Monta o XML que seria enviado, sem enviar — mesmo uso dos irmãos acima. */
export function montarEnvelopeFecharRat(payload: FecharRatPayload, user: string, password: string): string {
  const parametersXml = `<codEmp>${payload.codEmp}</codEmp>` + `<numRat>${payload.numRat}</numRat>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="${SENIOR_NAMESPACE}">
  <soapenv:Header/>
  <soapenv:Body>
    <ser:fecharRAT>
      <user>${escapeXml(user)}</user>
      <password>${escapeXml(password)}</password>
      <encryption>0</encryption>
      <parameters>${parametersXml}</parameters>
    </ser:fecharRAT>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/**
 * Fecha uma RAT no Senior via `fecharRAT`.
 *
 * Mesmo contrato de responsabilidade dos irmãos: não decide sucesso/fracasso de negócio, só
 * normaliza a resposta — quem decide é o chamador (sync/outboxSenior.ts).
 */
export async function fecharRatViaSoap(payload: FecharRatPayload): Promise<FecharRatResposta> {
  garantirEscritaNoSenior("fecharRAT");
  const soapUrl = process.env.SOAP_URL;
  const soapUser = process.env.SOAP_USER;
  const soapPassword = process.env.SOAP_PASSWORD;

  if (!soapUrl || !soapUser || !soapPassword) {
    throw new Error("SOAP_URL, SOAP_USER e SOAP_PASSWORD precisam estar definidos no .env");
  }

  const endpoint = soapUrl.replace(/\?wsdl$/i, "");
  const envelope = montarEnvelopeFecharRat(payload, soapUser, soapPassword);

  const response = await axios
    .post(endpoint, envelope, {
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""' },
      timeout: 20000,
    })
    .catch((erro) => {
      throw new Error(mensagemDeFalhaSoap(erro, "fecharRAT"));
    });

  const parsed = parser.parse(response.data);
  // Nome do elemento de resposta — AINDA NÃO confirmado contra uma chamada real, ver comentário
  // do bloco acima.
  const result = parsed?.["S:Envelope"]?.["S:Body"]?.["ns2:fecharRATResponse"]?.result;

  if (!result) {
    throw new Error("Resposta SOAP de fecharRAT em formato inesperado — ajustar parsing em soap/client.ts");
  }

  const erroExecucao = textoOuNulo(result.erroExecucao);
  if (erroExecucao) {
    throw new Error(`Erro no serviço Senior (fecharRAT): ${erroExecucao}`);
  }

  return {
    statusProcesso: numeroOuNulo(result.statusProcesso),
    mensagemProcesso: textoOuNulo(result.mensagemProcesso),
    erroExecucao,
  };
}

// ---------------------------------------------------------------------------
// Canal de ESCRITA — operação `ManterSituacaoProposta` (tela Gestão Propostas, 09/11/2026). Altera USU_SitPro de USU_TE077PRO (domínio USU_SitPro):
// Finalizar leva a proposta para 8 (Executada); Em Execução, de 8 ou 4 para 7; Rejeitar/Cancelar/Declinar, de 4 para 5/6/9, com o motivo em obsSit (campo conferido no
// ?xsd real em 16/11/2026: codEmp, codPro, flowInstanceID, flowName, obsSit, sitPro).
//
// OPERAÇÃO PUBLICADA NO SENIOR (nome informado pelo Vitor em 09/11/2026) e CONFERIDA contra o `?wsdl`/`?xsd` reais no mesmo dia: mensagem de entrada
// `ManterSituacaoProposta` (user, password, encryption, parameters = CaxHubManterSituacaoPropostaIn: codEmp, codPro, sitPro e, opcionais e não usados
// aqui, flowInstanceID e flowName) e resposta `ManterSituacaoPropostaResponse` (result = CaxHubManterSituacaoPropostaOut: statusProcesso,
// mensagemProcesso, erroExecucao), o mesmo molde de `fecharRAT`. O significado de `statusProcesso` (0=Erro, 1=Sucesso) segue o das outras operações.
// AINDA NÃO FOI FEITO UM ENVIO REAL: conferir no primeiro (o prefixo `ns2` do elemento de resposta e o texto de `mensagemProcesso`). O worker
// (sync/outboxSeniorProposta.ts) envia sempre que a escrita no Senior está ligada (a variável SENIOR_PORTA_SITPRO foi aposentada em 10/11/2026).
// ---------------------------------------------------------------------------

export interface ManterSituacaoPropostaPayload {
  codEmp: number;
  codPro: number;
  /** Situação nova, domínio USU_SitPro (5 = Rejeitada, 6 = Cancelada, 7 = Em Execução, 8 = Executada, 9 = Declinada). */
  sitPro: number;
  /** Motivo da mudança (campo obsSit da operação, string no XSD). Só vai no XML quando preenchido. */
  obsSit?: string | null;
}

// Sem `resultados[]`: a operação atua sobre a proposta inteira, como fecharRAT atua sobre a RAT.
export interface ManterSituacaoPropostaResposta {
  /** 1 = sucesso (a confirmar com o publicador do serviço). */
  statusProcesso: number | null;
  mensagemProcesso: string | null;
  erroExecucao: string | null;
}

/** Monta o XML que seria enviado, sem enviar — mesmo uso dos irmãos acima. */
export function montarEnvelopeManterSituacaoProposta(payload: ManterSituacaoPropostaPayload, user: string, password: string): string {
  const obsSit = payload.obsSit?.trim();
  const parametersXml =
    `<codEmp>${payload.codEmp}</codEmp>` + `<codPro>${payload.codPro}</codPro>` + `<sitPro>${payload.sitPro}</sitPro>` + (obsSit ? `<obsSit>${escapeXml(obsSit)}</obsSit>` : "");

  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="${SENIOR_NAMESPACE}">
  <soapenv:Header/>
  <soapenv:Body>
    <ser:ManterSituacaoProposta>
      <user>${escapeXml(user)}</user>
      <password>${escapeXml(password)}</password>
      <encryption>0</encryption>
      <parameters>${parametersXml}</parameters>
    </ser:ManterSituacaoProposta>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/**
 * Altera a situação de uma proposta no Senior via `ManterSituacaoProposta`.
 *
 * Mesmo contrato de responsabilidade dos irmãos: não decide sucesso/fracasso de negócio, só normaliza a resposta — quem decide é o chamador
 * (sync/outboxSeniorProposta.ts).
 */
export async function manterSituacaoPropostaViaSoap(payload: ManterSituacaoPropostaPayload): Promise<ManterSituacaoPropostaResposta> {
  garantirEscritaNoSenior("ManterSituacaoProposta");
  const soapUrl = process.env.SOAP_URL;
  const soapUser = process.env.SOAP_USER;
  const soapPassword = process.env.SOAP_PASSWORD;

  if (!soapUrl || !soapUser || !soapPassword) {
    throw new Error("SOAP_URL, SOAP_USER e SOAP_PASSWORD precisam estar definidos no .env");
  }

  const endpoint = soapUrl.replace(/\?wsdl$/i, "");
  const envelope = montarEnvelopeManterSituacaoProposta(payload, soapUser, soapPassword);

  const response = await axios
    .post(endpoint, envelope, {
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""' },
      timeout: 20000,
    })
    .catch((erro) => {
      throw new Error(mensagemDeFalhaSoap(erro, "ManterSituacaoProposta"));
    });

  const parsed = parser.parse(response.data);
  // Nome do elemento de resposta — AINDA NÃO confirmado contra uma chamada real, ver comentário do bloco acima.
  const result = parsed?.["S:Envelope"]?.["S:Body"]?.["ns2:ManterSituacaoPropostaResponse"]?.result;

  if (!result) {
    throw new Error("Resposta SOAP de ManterSituacaoProposta em formato inesperado — ajustar parsing em soap/client.ts");
  }

  const erroExecucao = textoOuNulo(result.erroExecucao);
  if (erroExecucao) {
    throw new Error(`Erro no serviço Senior (ManterSituacaoProposta): ${erroExecucao}`);
  }

  return {
    statusProcesso: numeroOuNulo(result.statusProcesso),
    mensagemProcesso: textoOuNulo(result.mensagemProcesso),
    erroExecucao,
  };
}

const PAGE_SIZE = 10000;

/**
 * Para tabelas grandes, o serviço "Consulta Genérica" retorna uma resposta
 * vazia/truncada quando o resultado é grande demais (testado: quebra entre
 * 30.000 e 40.000 linhas). Esta função pagina automaticamente com
 * limit/offSet até não haver mais linhas.
 *
 * A query precisa ser determinística entre chamadas — por isso um ORDER BY
 * (idealmente pelas colunas de chave primária) é obrigatório.
 */
export async function runSqlViaSoapPaginated(
  query: string,
  orderByColumns: string[],
  pageSize: number = PAGE_SIZE,
  sistema: SistemaSenior = "erp"
): Promise<unknown[]> {
  const orderedQuery = `${query} ORDER BY ${orderByColumns.join(", ")}`;
  const allRows: unknown[] = [];
  let offSet = 0;

  while (true) {
    const page = await runSqlViaSoap(orderedQuery, { limit: pageSize, offSet, sistema });
    allRows.push(...page);
    if (page.length < pageSize) break;
    offSet += pageSize;
  }

  return allRows;
}
