-- Categorias eSocial ignoradas nos dashboards do HCM (03/12/2026). Aditiva: a coluna nova vem do R034FUN.CateSo na proxima carga dos
-- colaboradores e a tabela de ignoradas nasce vazia, entao nenhum numero muda ate alguem marcar uma categoria na tela.

-- AlterTable
ALTER TABLE "hcm_colaboradores" ADD COLUMN "cateso" INTEGER;

-- CreateTable
CREATE TABLE "rh_categorias_esocial_ignoradas" (
    "cateso" INTEGER NOT NULL,
    "criado_em" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "criado_por" INTEGER,

    CONSTRAINT "rh_categorias_esocial_ignoradas_pkey" PRIMARY KEY ("cateso")
);

-- AddForeignKey
ALTER TABLE "rh_categorias_esocial_ignoradas" ADD CONSTRAINT "rh_categorias_esocial_ignoradas_criado_por_fkey" FOREIGN KEY ("criado_por") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
