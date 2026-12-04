// Rótulos de recorte compartilhados: a mesma expressão agrupa a tela e identifica as linhas do detalhe de origem, então o grupo clicado
// (o rótulo mostrado) sempre encontra os mesmos registros. `a` é o alias que tem as colunas do cadastro.

export const rotuloCcu = (a = "c") => `COALESCE(NULLIF(btrim(cc.nomccu), ''), NULLIF(btrim(${a}.codccu), ''), 'Sem centro de custo')`;
export const joinCcu = (a = "c") => `LEFT JOIN hcm_centros_custo cc ON cc.numemp = ${a}.numemp AND cc.codccu = ${a}.codccu`;
export const rotuloCargo = (a = "c") => `COALESCE(NULLIF(btrim(ca.titred), ''), NULLIF(btrim(${a}.codcar), ''), 'Sem cargo')`;
export const joinCargo = (a = "c") => `LEFT JOIN hcm_cargos ca ON ca.estcar = ${a}.estcar AND ca.codcar = ${a}.codcar`;
export const ROTULO_POSTO = "COALESCE(NULLIF(btrim(po.desred), ''), NULLIF(btrim(c.postra), ''), 'Sem posto')";
export const JOIN_POSTO = "LEFT JOIN hcm_postos po ON po.estpos = c.estpos AND po.postra = c.postra";
