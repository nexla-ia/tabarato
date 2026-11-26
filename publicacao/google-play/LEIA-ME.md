# Tá Barato na Google Play — o que preencher

Pacote: `com.tabarato.consumer` · versão 1.2.34 (código 55) · arquivo `.aab` gerado pelo EAS.

## 1. Página da loja (Presença na loja › Página principal)

**Nome do app** (até 30): `Tá Barato`

**Descrição curta** (até 80):
> Compre das lojas da sua cidade e receba em casa. Pague com PIX ou cartão.

**Descrição completa** (até 4.000):

> O Tá Barato junta as lojas da sua cidade num app só. Você encontra o produto, compara preços entre as lojas, paga pelo celular e recebe em casa — ou retira na loja, se preferir.
>
> **Para quem compra**
> • Produtos das lojas da sua região, com ofertas e destaques da semana
> • Carrinho com várias lojas e um pagamento só
> • Pague com PIX ou cartão de crédito, em até 10x
> • Acompanhe o pedido e o entregador no mapa até a sua porta
> • Converse com a loja pelo chat do pedido
> • Ganhe pontos de fidelidade e indique amigos para ganhar benefícios
>
> **Para lojistas**
> • Cadastre sua loja e seus produtos pelo celular ou pelo site
> • As fotos dos produtos ganham fundo branco automaticamente
> • Receba os pedidos na hora e o pagamento direto na sua conta
> • Anuncie na vitrine do app para aparecer para mais clientes
>
> **Para entregadores**
> • Fique online e receba corridas perto de você
> • Veja o valor antes de aceitar e receba seus ganhos por PIX
>
> O Tá Barato mostra só as lojas que entregam onde você está. Estamos começando por Vilhena (RO) e chegando a novas cidades.

**Categoria:** Compras · **Tags:** compras, entrega, delivery, ofertas

**Contato:** e-mail de contato (obrigatório) · site `https://tabaratoapp.com.br`

**Imagens** (nesta pasta):
- Ícone 512×512: `icone-512.png`
- Imagem de destaque 1024×500: `destaque-1024x500.png`
- Capturas de tela do celular: **mínimo 2, ideal 4 a 8** (vertical, ex.: 1080×1920). Sugestão: home com ofertas · página da loja · produto · checkout com PIX · acompanhamento no mapa · painel do lojista.

## 2. Conteúdo do app (Política › Conteúdo do app)

| Item | Resposta |
|---|---|
| Política de privacidade | `https://tabaratoapp.com.br/privacidade` (preencher razão social e CNPJ antes) |
| Exclusão de conta | No app: Perfil › Excluir conta. Na web: `https://tabaratoapp.com.br/excluir-conta` |
| Anúncios | **Sim** — a vitrine mostra anúncios pagos de lojas do próprio app |
| Público-alvo | **18 anos ou mais** (pagamento com CPF e cartão) |
| App de notícias / governo / saúde / empréstimo | Não |
| Recursos financeiros | Nenhum (o app vende produtos físicos; não é banco, carteira digital ou empréstimo) |

### Classificação de conteúdo (questionário IARC)
Categoria: **Todos os outros tipos de app**. Violência, sexo, linguagem, drogas, jogos de azar: **não**.
- Usuários interagem entre si? **Sim** (chat do pedido entre cliente e loja)
- Compartilha a localização do usuário com outros usuários? **Sim** (cliente vê o entregador no mapa)
- Compras de produtos digitais? **Não** (só produtos físicos)

### Segurança dos dados
Criptografia em trânsito: **Sim**. O usuário pode pedir exclusão: **Sim**.

| Dado | Coletado | Obrigatório? | Para quê |
|---|---|---|---|
| Local aproximado e preciso | Sim | Obrigatório para comprar | Funcionalidade do app, prevenção de fraude |
| Nome, e-mail, telefone, endereço | Sim | Obrigatório | Funcionalidade, gerenciamento da conta |
| Outras informações pessoais (CPF) | Sim | Obrigatório no pagamento | Funcionalidade, prevenção de fraude |
| IDs de usuário | Sim | Obrigatório | Gerenciamento da conta |
| Informações de pagamento | Sim | Obrigatório no cartão | Funcionalidade (processado pelo Asaas / Mercado Pago) |
| Histórico de compras | Sim | Obrigatório | Funcionalidade |
| Fotos | Sim | Opcional (lojas e entregadores: obrigatório) | Funcionalidade |
| Outras mensagens no app (chat) | Sim | Opcional | Funcionalidade |
| IDs do dispositivo (token de notificação) | Sim | Opcional | Funcionalidade (notificações), prevenção de fraude |

Compartilhamento com terceiros: **não** (Asaas, Mercado Pago, Google e os demais da política são prestadores de serviço, que a Google não conta como "compartilhamento").

### Permissões e declarações
- **Serviço em primeiro plano — Localização** (`FOREGROUND_SERVICE_LOCATION`): o entregador online compartilha a posição para o cliente acompanhar a entrega; uma notificação fixa "Você está online" fica visível o tempo todo e some ao ficar offline. **Pede um vídeo** (link do YouTube não listado ou Drive) mostrando: entrar como entregador › ficar online › a notificação aparece › minimizar o app › o cliente vê o entregador andando no mapa.
- **Localização em segundo plano:** **o app não pede mais** (tirada na 1.2.34 — o serviço com notificação basta). Não declarar.

### Acesso ao app (para o revisor)
Marcar "Todas ou algumas funcionalidades estão restritas" e cadastrar as **3 contas de demonstração** (as senhas não ficam no repositório — estão com o time):

| Nome da credencial | Usuário |
|---|---|
| Customer | `demo.cliente@tabaratoapp.com.br` |
| Store owner | `demo.lojista@tabaratoapp.com.br` |
| Courier | `demo.entregador@tabaratoapp.com.br` |

Contas demo enxergam a loja "Mercado Demonstração" de qualquer lugar (sem a trava de região) e não movimentam dinheiro: pedido, anúncio, saque, conta Asaas, excluir conta e trocar senha ficam bloqueados. A loja demo não aparece para clientes reais.

**Instruções (colar no campo, em inglês):**
> Tá Barato is a regional marketplace: it only shows stores that deliver where the user is (currently Vilhena, Rondônia, Brazil). The demo accounts below skip the region check and show a demo store called "Mercado Demonstração", so the app can be reviewed from anywhere. Payments are disabled for demo accounts: at checkout the app shows a message instead of charging, so no real payment is created.
> • Customer: browse products, add to cart, open checkout, manage addresses and profile.
> • Store owner: store dashboard, products (add/edit with photos), orders and settings.
> • Courier: go online (a persistent "Você está online" notification shows while location is shared), see deliveries and earnings.
> Location permission is used to show stores that deliver to the user's area and, for couriers, only while they are online.

## 3. Assinatura (depois do 1º envio)
A Google re-assina o app com a chave dela (Assinatura de apps do Google Play). Depois do primeiro envio, copiar o **SHA-1 da "Chave de assinatura do app"** (Configuração › Integridade do app) e cadastrar no Google Cloud do projeto `ta-barato-fec1d`, no cliente OAuth Android do pacote `com.tabarato.consumer`. **Sem isso, o "Entrar com Google" não funciona no app baixado da Play.**

## 4. Pendências antes de enviar
1. Razão social, CNPJ e e-mail de contato na política de privacidade e nos termos.
2. Colocar fotos nos produtos da loja demo (entrar como `demo.lojista`, editar cada produto e adicionar a foto — o fundo branco sai sozinho).
3. Vídeo do serviço em primeiro plano (entregador online — dá para gravar com a conta `demo.entregador`).
4. Capturas de tela (dá para tirar com a conta `demo.cliente`).
6. Conta pessoal nova na Play Console: teste fechado com **12 testadores por 14 dias** antes de liberar a produção. Conta de organização (CNPJ + D-U-N-S): não precisa.
