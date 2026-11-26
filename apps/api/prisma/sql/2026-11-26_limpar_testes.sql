-- LIMPA OS DADOS DE TESTE antes da publicação nas lojas.
--
-- O que acontece:
--   • Some TODO o movimento: pedidos, pagamentos, entregas, anúncios, saques,
--     carteiras zeradas, avaliações, chat, notificações, pontos de fidelidade.
--   • Somem as contas que NÃO estão na lista "manter" (com loja, produtos,
--     entregador, endereços e favoritos delas).
--   • Ficam: contas ADMIN + e-mails listados abaixo, categorias, configurações
--     da plataforma (taxas, preço de anúncio) e cupons da plataforma.
--
-- Roda tudo numa transação: se der qualquer erro, nada é apagado.
-- ANTES: rode o 2026-11-26_inventario_antes_da_limpeza.sql e confira a lista.

BEGIN;

-- ─── 1) Quem fica ───────────────────────────────────────────────────────────
-- Contas ADMIN ficam sempre. Para manter mais alguém (ex.: uma loja real já
-- cadastrada), coloque o e-mail na lista, em minúsculas.
CREATE TEMP TABLE manter_usuarios ON COMMIT DROP AS
SELECT id FROM users
WHERE role = 'ADMIN'
   OR lower(email) IN (
     -- Nenhuma além do admin: todas as outras 77 contas eram de teste (26/11).
     'nenhuma@exemplo.invalid'
   );

CREATE TEMP TABLE apagar_lojas ON COMMIT DROP AS
SELECT id FROM stores WHERE user_id NOT IN (SELECT id FROM manter_usuarios);

CREATE TEMP TABLE apagar_entregadores ON COMMIT DROP AS
SELECT id FROM couriers WHERE user_id NOT IN (SELECT id FROM manter_usuarios);

-- ─── 2) Movimento de teste (de todo mundo) ─────────────────────────────────
DELETE FROM chat_messages;
DELETE FROM order_status_history;
DELETE FROM coupon_uses;
DELETE FROM reviews;
DELETE FROM courier_reviews;
DELETE FROM deliveries;
DELETE FROM order_items;
DELETE FROM loyalty_transactions;
DELETE FROM orders;
DELETE FROM ads;
DELETE FROM payments;
DELETE FROM transactions;
DELETE FROM withdrawals;
DELETE FROM notifications;
DELETE FROM password_resets;

UPDATE wallets SET balance = 0;
UPDATE loyalty_accounts SET points = 0, lifetime_points = 0;
UPDATE coupons SET used_count = 0;

-- O que sobra volta ao estado de "nunca vendeu / nunca entregou".
UPDATE stores SET rating = NULL, review_count = 0;
UPDATE couriers SET rating = 5.0, is_online = false, current_lat = NULL, current_lng = NULL;
UPDATE users SET referral_rewarded = false;

-- ─── 3) Contas de teste, e tudo que é delas ────────────────────────────────
DELETE FROM coupons  WHERE store_id IN (SELECT id FROM apagar_lojas);
DELETE FROM products WHERE store_id IN (SELECT id FROM apagar_lojas);   -- variações vão junto
DELETE FROM wallets  WHERE (owner_type = 'STORE'   AND owner_id IN (SELECT id FROM apagar_lojas))
                        OR (owner_type = 'COURIER' AND owner_id IN (SELECT id FROM apagar_entregadores));
DELETE FROM stores   WHERE id IN (SELECT id FROM apagar_lojas);         -- favoritos e categorias vão junto
DELETE FROM couriers WHERE id IN (SELECT id FROM apagar_entregadores);

-- Indicação apontando para quem saiu.
UPDATE users SET referred_by = NULL
WHERE referred_by IS NOT NULL
  AND referred_by NOT IN (SELECT referral_code FROM users
                          WHERE id IN (SELECT id FROM manter_usuarios) AND referral_code IS NOT NULL)
  AND referred_by NOT IN (SELECT id FROM manter_usuarios);

-- Endereços, pontos, favoritos e pedido da Bíblia vão junto com o usuário.
DELETE FROM users WHERE id NOT IN (SELECT id FROM manter_usuarios);

-- ─── 4) Conferência ────────────────────────────────────────────────────────
SELECT 'usuarios' AS tabela, count(*) FROM users
UNION ALL SELECT 'lojas', count(*) FROM stores
UNION ALL SELECT 'produtos', count(*) FROM products
UNION ALL SELECT 'entregadores', count(*) FROM couriers
UNION ALL SELECT 'pedidos', count(*) FROM orders
UNION ALL SELECT 'pagamentos', count(*) FROM payments
UNION ALL SELECT 'anuncios', count(*) FROM ads
UNION ALL SELECT 'categorias', count(*) FROM categories;

COMMIT;
