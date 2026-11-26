-- SÓ LEITURA — mostra o que existe antes de limpar os testes.
-- Rode no SQL Editor do Supabase (cada SELECT mostra uma tabela de resultado).

-- 1) Contas
SELECT role, email, name, created_at::date AS criada_em, deleted_at IS NOT NULL AS excluida
FROM users
ORDER BY role, created_at;

-- 2) Lojas, com o dono e o volume de cada uma
SELECT s.name AS loja, s.status, u.email AS dono, s.asaas_onboarded AS asaas,
       (SELECT count(*) FROM products p WHERE p.store_id = s.id) AS produtos,
       (SELECT count(*) FROM orders o WHERE o.store_id = s.id) AS pedidos,
       s.created_at::date AS criada_em
FROM stores s
JOIN users u ON u.id = s.user_id
ORDER BY s.created_at;

-- 3) Entregadores
SELECT u.email, u.name, c.status, c.created_at::date AS criado_em
FROM couriers c
JOIN users u ON u.id = c.user_id
ORDER BY c.created_at;

-- 4) Quantidade em cada tabela
SELECT 'usuarios' AS tabela, count(*) FROM users
UNION ALL SELECT 'lojas', count(*) FROM stores
UNION ALL SELECT 'produtos', count(*) FROM products
UNION ALL SELECT 'entregadores', count(*) FROM couriers
UNION ALL SELECT 'pedidos', count(*) FROM orders
UNION ALL SELECT 'pagamentos', count(*) FROM payments
UNION ALL SELECT 'entregas', count(*) FROM deliveries
UNION ALL SELECT 'anuncios', count(*) FROM ads
UNION ALL SELECT 'saques', count(*) FROM withdrawals
UNION ALL SELECT 'movimentos_carteira', count(*) FROM transactions
UNION ALL SELECT 'avaliacoes', count(*) FROM reviews
UNION ALL SELECT 'cupons', count(*) FROM coupons
UNION ALL SELECT 'notificacoes', count(*) FROM notifications
UNION ALL SELECT 'mensagens_chat', count(*) FROM chat_messages;
