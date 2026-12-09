-- Formas de pagamento por loja (só PIX / cartão até N vezes) e aceite dos Termos
-- de Uso no cadastro do cliente/entregador.
-- Rodar no Supabase ANTES do deploy da API.

ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS accepts_card     boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS max_installments integer;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS terms_accepted_at timestamp(3),
  ADD COLUMN IF NOT EXISTS terms_version     text;

-- Verificação da subconta Asaas da loja (documentos). O repasse direto (split) só vale
-- com a subconta APPROVED; antes disso a parte da loja entra na Carteira.
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS asaas_account_status    text,
  ADD COLUMN IF NOT EXISTS asaas_status_checked_at timestamp(3);
