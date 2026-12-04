import { TIPOS_ABSENTEISMO } from "./absenteismo";
import { TIPOS_FOLHA } from "./folha";
import { TIPOS_PONTO } from "./ponto";
import { TIPOS_RESCISOES } from "./rescisoes";
import { TIPOS_TURNOVER } from "./turnover";

// A DRE não tem linha própria: cada célula abre o detalhe da tela de onde a linha vem, com as colunas dela.
export const TIPOS_DRE = { ...TIPOS_FOLHA, ...TIPOS_ABSENTEISMO, ...TIPOS_PONTO, ...TIPOS_TURNOVER, ...TIPOS_RESCISOES };
