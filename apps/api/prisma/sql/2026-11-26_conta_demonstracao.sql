-- Conta e loja de demonstração (revisão da Google Play / App Store).
-- Rodar ANTES do deploy que traz o DemoInterceptor (a API lê is_demo).
--
-- users.is_demo  → vê a loja de demonstração de qualquer lugar e não movimenta
--                  dinheiro (pedido, anúncio, saque, Asaas, excluir conta).
-- stores.is_demo → some das listas para quem não é demo e não recebe pedido.

ALTER TABLE users  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
