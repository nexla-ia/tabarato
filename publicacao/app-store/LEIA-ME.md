# Tá Barato na App Store — o que preencher

App no App Store Connect: **Tá Barato: Entrega na sua casa** · ID da Apple `6842967031` · Bundle ID `com.tabarato.consumer` · time `Y8YV8V5W5R` (TA BARATO LTDA).
Build: EAS, perfil `production`. Envio: `npx eas-cli submit -p ios --profile production --latest --non-interactive` (usa a chave de API em `apps/consumer/credentials/`, fora do Git).

## 1. Informações do app (Geral › Informações do app)

| Campo | Valor |
|---|---|
| Subtítulo (até 30) | `Compre das lojas da sua cidade` |
| Categoria principal | **Compras** |
| Categoria secundária | **Estilo de vida** |
| Direitos de conteúdo | Não contém conteúdo de terceiros |

## 2. Página do produto (Distribuição › versão 1.0)

**Capturas de tela — iPhone 6,9"** (1290×2796, nesta ordem): `capturas/01-inicio.png` … `08-entregador.png`. Não precisa de iPad (`supportsTablet: false`).

**Texto promocional** (até 170, dá para trocar sem nova revisão):
> Ofertas das lojas de Vilhena num app só. Pague com PIX ou cartão e receba em casa — ou retire na loja.

**Descrição:** a mesma da Google Play (`../google-play/LEIA-ME.md`, seção 1).

**Palavras-chave** (até 100, separadas por vírgula):
`entrega,delivery,ofertas,compras,lojas,vilhena,pix,promoção,eletrônicos,moda,farmácia,rondônia`

| Campo | Valor |
|---|---|
| URL de suporte | `https://tabaratoapp.com.br` |
| URL de marketing | `https://tabaratoapp.com.br` |
| Copyright | `2026 TA BARATO LTDA` |

## 3. Preços e disponibilidade
Preço **Grátis (0)**. Disponibilidade: **só Brasil** (o app só tem lojas em Vilhena-RO; fora do Brasil não faz sentido e evita as exigências da UE e da China).

## 4. Privacidade do app
URL da política: `https://tabaratoapp.com.br/privacidade`. Rastreamento (tracking): **Não** — o app não usa IDFA nem compartilha dados com redes de anúncio.

Dados coletados (todos **vinculados ao usuário**, nenhum usado para rastreamento):

| Tipo (nome na Apple) | Para quê |
|---|---|
| Informações de contato › Nome, E-mail, Telefone, Endereço físico | Funcionalidade do app |
| Localização › Precisa e Aproximada | Funcionalidade do app |
| Informações financeiras › Informações de pagamento | Funcionalidade do app (cartão processado pelo Asaas) |
| Compras › Histórico de compras | Funcionalidade do app |
| Conteúdo do usuário › Fotos, Outro conteúdo (chat do pedido) | Funcionalidade do app |
| Identificadores › ID do usuário, ID do dispositivo (token de push) | Funcionalidade do app |
| Dados confidenciais › não | — |

CPF entra como "Outros dados" › Funcionalidade do app (exigido no pagamento).

## 5. Classificação etária
Tudo **Não/Nenhum**, exceto:
- Compartilhamento de localização com outros usuários: **Sim** (cliente vê o entregador no mapa durante a entrega).
- Mensagens / comunicação entre usuários: **Sim** (chat do pedido entre cliente e loja).
- Compras: compra de produtos físicos — **não** é compra dentro do app.

## 6. Revisão de apps (dados para o revisor)
A Apple tem um só par usuário/senha nos campos; as outras contas vão nas notas. **As senhas não ficam neste arquivo** (o repositório é público) — estão com o time.

- Usuário: `demo.cliente@tabaratoapp.com.br` · Senha: (a da conta demo do cliente)
- Contato: nome, telefone e e-mail de quem responde a Apple.

**Notas (em inglês, colar e completar as senhas):**
> Tá Barato is a regional marketplace for physical goods: it only shows stores that deliver where the user is (currently Vilhena, Rondônia, Brazil). The demo accounts skip the region check and show a demo store called "Loja Demonstração", so the app can be reviewed from anywhere. Payments are disabled for demo accounts: at checkout the app shows a message instead of charging, so no real payment is created.
>
> • Customer (fields above): browse products, add to cart, open checkout, manage addresses and profile.
> • Store owner: demo.lojista@tabaratoapp.com.br / PASSWORD — store dashboard, products (add/edit with photos), orders and settings.
> • Courier: demo.entregador@tabaratoapp.com.br / PASSWORD — tap "Ficar online" to share location while available and during deliveries.
>
> Location "Always": only couriers are asked for it, and only while they are online, so customers can follow the delivery on the map with the app in the background. Customers and store owners only use "While Using".
> All goods sold are physical products delivered by local stores, so In-App Purchase does not apply (guideline 3.1.3(e)). Account deletion: Profile › Excluir conta. Sign in with Apple is offered next to Google Sign-In.
