import type { Metadata } from 'next'
import Link from 'next/link'
import { LegalPage, Callout, LegalTable } from '@/components/LegalPage'
import { EMPRESA, TERMOS_LOJISTA_VERSAO, brl, buscarPrecos, pendente } from '@/lib/legal'
import { ASAAS_SUPORTE, SeloAsaas } from '@/components/SeloAsaas'

export const metadata: Metadata = {
  title: 'Termos do Lojista — Tá Barato',
  description: 'Regras de venda, repasse, saque e sanções para as lojas cadastradas no Tá Barato.',
}

/**
 * Anexo dos Termos de Uso, só para quem vende.
 *
 * Existe separado porque a loja é a parte com mais obrigações e é a única que
 * aceita uma comissão — enfiar isso em sete bullets dentro do documento do
 * consumidor era o que havia antes, e não dava conta nem do repasse nem do saque.
 *
 * ⚠️ RASCUNHO — descreve fielmente o comportamento do sistema em 06/10/2026, mas
 * NÃO passou por revisão jurídica. As cláusulas marcadas com "pendente de
 * definição" são exatamente as que dependem de decisão do advogado.
 */
export default async function TermosLojistaPage() {
  const razao = pendente(EMPRESA.razaoSocial, 'razão social')
  const email = pendente(EMPRESA.emailContato, 'e-mail de contato')
  const { precos, taxas, aoVivo } = await buscarPrecos()
  const pct = (v: number) => `${v.toFixed(2).replace('.', ',')}%`

  return (
    <LegalPage
      title="Termos do Lojista"
      versao={TERMOS_LOJISTA_VERSAO}
      outro={{ href: '/termos', label: 'Voltar aos Termos de Uso' }}
    >
      <p>
        Este documento é um <strong>anexo dos <Link href="/termos">Termos de Uso</Link></strong> e
        vale para quem cadastra uma loja no <strong>Tá Barato</strong>, plataforma operada por{' '}
        {razao}. Ao criar a loja, e ao continuar vendendo depois de um aviso de alteração, você
        concorda com o que está escrito aqui.
      </p>
      <p>
        Onde este anexo e os Termos de Uso divergirem sobre a relação entre a loja e a plataforma,
        prevalece este anexo. Tudo que diz respeito ao consumidor continua regido pelos Termos de
        Uso e pelo Código de Defesa do Consumidor.
      </p>

      <h2>1. O papel de cada um</h2>
      <p>
        <strong>Quem vende é a loja.</strong> Ela escolhe o que anunciar, escreve a descrição,
        define o preço, controla o estoque e prepara o pedido. A plataforma oferece a vitrine e
        organiza a entrega, e integra ao app os serviços de pagamento prestados pelo{' '}
        <strong>Asaas</strong> (seção 6).
      </p>
      <Callout>
        <p>
          Perante o consumidor, <strong>a loja é a fornecedora</strong>. Garantia, vício do produto,
          informação correta, troca e devolução são responsabilidade dela. A plataforma não
          fabrica, não estoca e não inspeciona previamente os produtos anunciados.
        </p>
      </Callout>

      <h2>2. Cadastro e aprovação</h2>
      <ul>
        <li>
          O cadastro exige <strong>CNPJ ativo</strong> (inclusive MEI), documento da empresa (Cartão
          CNPJ ou CCMEI), endereço e telefone.
        </li>
        <li>
          A loja nasce <strong>pendente</strong> e não aparece no marketplace até ser aprovada. A
          análise confere se o CNPJ é da pessoa que está cadastrando — a medida existe para impedir
          loja falsa aberta com CNPJ de terceiro.
        </li>
        <li>
          Os dados precisam ser verdadeiros e atualizados. Mudou endereço, telefone ou titularidade,
          atualize no painel.
        </li>
        <li>Uma conta de lojista corresponde a uma loja.</li>
      </ul>

      <h2>3. Anúncios</h2>
      <ul>
        <li>
          O anúncio deve descrever o produto com precisão: nome, descrição, foto real, preço,
          variações e <strong>estoque disponível de verdade</strong>. Anunciar o que não se tem gera
          cancelamento e afeta a avaliação da loja.
        </li>
        <li>
          É proibido anunciar produto ilícito, falsificado, furtado, sem a certificação exigida por
          lei (Anvisa, Inmetro, Anatel, quando aplicável) ou vedado pelos Termos de Uso.
        </li>
        <li>
          A foto e o texto precisam ser seus ou de uso autorizado. Anúncio que viole marca, direito
          autoral ou imagem de terceiro é removido.
        </li>
        <li>
          O preço anunciado é o preço cobrado. Não é permitido anunciar um valor e condicionar a
          venda a outro, nem cobrar diferença por fora.
        </li>
      </ul>
      <p>
        <strong>Moderação.</strong> A plataforma pode bloquear um anúncio específico que viole estas
        regras, sem que isso afete os demais produtos nem a conta. O bloqueio{' '}
        <strong>sempre vem com o motivo</strong>, visível no painel da loja, e pode ser contestado
        pelo {email}. Corrigido o problema, o produto pode ser reenviado para análise.
      </p>

      <h2>4. Pedidos</h2>
      <ul>
        <li>
          Chegando o pedido, a loja confirma e prepara dentro do tempo de preparo que ela mesma
          declarou. Esse tempo alimenta a estimativa mostrada ao cliente.
        </li>
        <li>
          Na <strong>entrega</strong>, um entregador da plataforma coleta na loja e leva ao cliente.
          A loja não precisa ter entregador próprio.
        </li>
        <li>
          Na <strong>retirada</strong>, o cliente busca no balcão. A loja conclui o pedido digitando
          o <strong>código de retirada</strong> que o cliente mostra. Esse código é do cliente — a
          loja não tem acesso a ele antes, e não deve concluir o pedido sem conferi-lo.
        </li>
        <li>
          Pedidos acima de <strong>{brl(precos.maxDeliveryValue)}</strong> em produtos só podem ser
          retirados na loja. A entrega por entregador fica indisponível nessa faixa.
        </li>
        <li>
          A loja pode pausar o recebimento de pedidos e definir horário de funcionamento. Ficar com
          a loja aberta sem conseguir atender gera cancelamento e prejudica a avaliação.
        </li>
      </ul>

      <h2>5. Comissão e o que a loja absorve</h2>
      <p>
        Sobre o valor dos produtos incide a <strong>comissão de{' '}
        {precos.platformCommissionPct}%</strong>. O que a loja recebe por pedido concluído é:
      </p>
      <LegalTable
        head={['Componente', 'Efeito no repasse da loja']}
        rows={[
          ['Valor dos produtos', 'Base do cálculo'],
          ['− Cupom de desconto da loja', 'Descontado (a oferta é dela)'],
          ['− Promoção "Leve X, pague Y"', 'Descontado (a oferta é dela)'],
          [`− Comissão de ${precos.platformCommissionPct}%`, 'Descontada'],
          ['− Taxa de entrega, só em cupom de frete grátis', 'Descontada (a loja absorve o frete que ofereceu)'],
          ['− Taxa do Asaas pelo pagamento (cartão ou PIX)', 'Descontada (ver tabela abaixo)'],
          ['+ Juros pago pelo cliente no parcelado', 'Somado (fica com a loja)'],
          ['Desconto de pontos de fidelidade', 'NÃO desconta — quem banca é a plataforma'],
        ]}
      />
      <Callout>
        <p>
          A taxa de entrega paga pelo cliente <strong>não passa pela loja</strong> e não entra no
          cálculo acima, salvo no caso de cupom de frete grátis oferecido pela própria loja. A
          remuneração do entregador é paga pela plataforma.
        </p>
      </Callout>
      <h3>Taxa do Asaas pelo pagamento</h3>
      <p>
        A taxa cobrada pelo <strong>Asaas</strong>, instituição de pagamento que processa a venda, é{' '}
        <strong>da loja</strong> e sai da parte dela — não da comissão. O Tá Barato não cobra taxa
        financeira própria: a comissão acima é a remuneração pela plataforma. Os valores vigentes
        são:
      </p>
      <LegalTable
        head={['Forma de pagamento', 'Taxa do Asaas descontada da loja']}
        rows={[
          ['Cartão de crédito à vista', `${pct(taxas.cardPct1x)} + ${brl(taxas.cardFixed)}`],
          ['Cartão de crédito de 2 a 6 parcelas', `${pct(taxas.cardPct2to6)} + ${brl(taxas.cardFixed)}`],
          ['Cartão de crédito de 7 a 12 parcelas', `${pct(taxas.cardPct7to12)} + ${brl(taxas.cardFixed)}`],
          ['PIX', taxas.pix > 0 ? brl(taxas.pix) : 'Sem taxa para a loja'],
        ]}
      />
      <p>
        O percentual incide sobre a parte do pedido que é da loja: os produtos, o juros do
        parcelado e, quando a própria loja entrega, o frete dela. A taxa sobre o frete do
        entregador da plataforma é paga pela plataforma. Num carrinho com mais de uma loja, cada
        loja paga a taxa sobre o próprio pedido.
      </p>
      <p>
        <strong>Parcelamento.</strong> O cliente pode parcelar em até {taxas.maxInstallments}x.
        {taxas.freeInstallments >= taxas.maxInstallments
          ? ' Todas as parcelas são sem juros.'
          : ` Até ${taxas.freeInstallments}x é sem juros; acima disso o cliente paga juros de ${pct(taxas.interestMonthlyPct)} ao mês, e esse juros é somado ao repasse da loja para cobrir a taxa maior do parcelado.`}
        {' '}Em venda parcelada, o Asaas libera o dinheiro mês a mês, conforme as parcelas vencem.
      </p>
      {!aoVivo && (
        <Callout>
          <p>
            Não conseguimos consultar as taxas vigentes agora. Os valores citados nesta página são
            os da última atualização conhecida — os vigentes aparecem sempre no painel da loja.
          </p>
        </Callout>
      )}
      <p>
        A comissão e as taxas podem ser alteradas. Alteração que aumente a comissão é avisada com
        antecedência no painel, e a loja pode encerrar a operação antes de a mudança valer, sem
        penalidade e sem perder o saldo já acumulado.
      </p>

      <h2>6. Serviços financeiros (Asaas)</h2>
      <div style={{ margin: '4px 0 12px' }}>
        <SeloAsaas largura={150} />
      </div>
      <p>
        Os serviços financeiros e de pagamentos disponibilizados por meio da presente plataforma,
        incluindo abertura e manutenção de conta de pagamento, processamento de transações, emissão
        de boletos, transferências, pagamentos e demais movimentações de valores, são prestados pelo{' '}
        <strong>ASAAS GESTÃO FINANCEIRA INSTITUIÇÃO DE PAGAMENTOS S.A.</strong>, instituição de
        pagamento autorizada a funcionar pelo Banco Central do Brasil.
      </p>
      <p>
        A {razao} atua exclusivamente como integradora tecnológica e distribuidora da experiência do
        produto, não sendo instituição financeira ou de pagamento, nem realizando intermediação
        financeira em nome próprio.
      </p>
      <p>
        O lojista declara ciência de que o relacionamento financeiro/de pagamentos e a
        responsabilidade regulatória pelos serviços acima descritos são do ASAAS GESTÃO FINANCEIRA
        S.A., nos termos da regulamentação vigente.
      </p>
      <h3>Conta de pagamento da loja</h3>
      <p>
        Para receber, cada loja tem a sua própria <strong>conta de pagamento no Asaas</strong>, em
        nome do titular da loja (CNPJ ou CPF informado no cadastro). A conta é aberta pelo painel do
        Tá Barato, em <strong>Recebimentos</strong>, com os dados da loja.
      </p>
      <ul>
        <li>
          A verificação de identidade — documentos e prova de vida (selfie) — é feita pelo Asaas, em
          página do próprio Asaas aberta a partir do painel. Aprovar ou recusar a conta é decisão do
          Asaas, responsável pela prevenção à fraude e à lavagem de dinheiro.
        </li>
        <li>A loja só recebe pedidos depois que o Asaas aprova a conta dela.</li>
      </ul>
      <h3>Mandato eletrônico</h3>
      <Callout>
        <p>
          Ao configurar os recebimentos, o titular da loja <strong>outorga ao Tá Barato, de forma
          expressa e eletrônica, mandato</strong> para, em nome dele e somente para a operação da loja
          na plataforma:
        </p>
        <ol>
          <li>solicitar ao Asaas a abertura da conta de pagamento da loja, com os dados do cadastro;</li>
          <li>consultar a situação da conta, os documentos pendentes, o saldo e o extrato;</li>
          <li>direcionar para essa conta, por divisão automática do pagamento (split), a parte da loja em cada venda;</li>
          <li>
            transferir o saldo, quando a loja pedir o saque no painel, <strong>somente para conta ou
            chave PIX de titularidade da própria loja</strong>.
          </li>
        </ol>
        <p>
          O mandato não autoriza o Tá Barato a movimentar o saldo da loja para si ou para terceiros.
          Vale enquanto a loja estiver ativa na plataforma e termina com o encerramento (seção 15).
          O aceite fica registrado com data e versão deste documento.
        </p>
      </Callout>
      <h3>Suporte</h3>
      <p>
        Dúvidas sobre a conta de pagamento, saldo, transferências ou verificação podem ser tratadas
        diretamente com o Asaas: <strong>{ASAAS_SUPORTE.telefone}</strong> (ligação, para pessoa
        jurídica, e mensagens) ou{' '}
        <a href={`mailto:${ASAAS_SUPORTE.email}`}>{ASAAS_SUPORTE.email}</a>. Dúvidas sobre pedidos e
        sobre a plataforma: {email}.
      </p>

      <h2>7. Repasse</h2>
      <p>
        O pagamento do cliente é processado pelo Asaas e <strong>dividido automaticamente</strong> no
        momento em que é confirmado: a parte da loja vai direto para a conta de pagamento dela no
        Asaas, e a comissão e a taxa de entrega ficam com a plataforma. O dinheiro da loja não passa
        pela conta do Tá Barato.
      </p>
      <ul>
        <li>
          <strong>Quando fica disponível:</strong> no PIX, assim que o pagamento é confirmado; no
          cartão, no prazo de recebimento do Asaas — e, no parcelado, mês a mês.
        </li>
        <li>
          <strong>Pedido cancelado:</strong> se o cliente for estornado, a parte da loja naquele
          pedido volta junto no estorno.
        </li>
        <li>
          <strong>Exceção:</strong> se, por falha técnica, uma venda não puder ser dividida na hora,
          a parte da loja é creditada na carteira dela no Tá Barato quando o pedido for concluído, e
          sacada do mesmo jeito.
        </li>
        <li>
          Cada valor aparece no extrato da carteira identificado pelo número do pedido, e o extrato
          pode ser consultado a qualquer momento no painel.
        </li>
      </ul>

      <h2>8. Saque</h2>
      <ul>
        <li>
          O saque é pedido pela loja, quando ela quiser, pelo valor que quiser até o saldo
          disponível. <strong>O Tá Barato não cobra taxa de saque.</strong>
        </li>
        <li>
          O PIX é enviado para a <strong>chave cadastrada no painel</strong>, que precisa estar em
          nome do titular da loja — <strong>CNPJ da loja ou CPF do responsável</strong>. Saque para
          conta de terceiro é recusado.
        </li>
        <li>
          Pedido o saque, o valor sai do saldo na hora e o PIX é enviado em seguida, normalmente em
          instantes. Enquanto o envio não é confirmado, o saque aparece como em processamento.
        </li>
        <li>
          <strong>Se o envio falhar, o valor volta para o saldo</strong> e o saque aparece como não
          concluído, com o motivo.
        </li>
      </ul>

      <h2>9. Cancelamento e estorno</h2>
      <ul>
        <li>
          O cliente pode cancelar enquanto o pedido não entrou em preparo. Depois disso, o
          cancelamento depende da loja.
        </li>
        <li>
          A loja pode cancelar, informando o motivo, até o entregador coletar o pedido. Cancelamento
          frequente por falta de estoque é tratado como descumprimento destas regras.
        </li>
        <li>
          Todo cancelamento devolve o dinheiro ao cliente. A parte da loja naquele pedido volta junto
          no estorno — a loja não paga nada além do que recebeu pelo pedido cancelado.
        </li>
        <li>
          O estoque e os benefícios usados no pedido (cupom e pontos) voltam automaticamente.
        </li>
      </ul>

      <h2>10. Contestação de pagamento</h2>
      <Callout>
        <p>
          <strong>Cláusula pendente de definição jurídica.</strong> Quando um pagamento em cartão é
          contestado pelo portador depois que o pedido já foi concluído e a loja já foi creditada, a
          operadora pode reverter o valor junto à plataforma. A regra sobre quem suporta essa perda,
          e em que condições, ainda será definida e passará a constar aqui antes de ser aplicada.
          Até lá, nenhum valor é debitado da loja por esse motivo.
        </p>
      </Callout>
      <p>
        Em qualquer contestação, a loja se compromete a fornecer, quando solicitada, as informações
        do pedido que ajudem a comprovar a entrega — comprovação de preparo, conferência do código e
        registro do atendimento.
      </p>

      <h2>11. Avaliações</h2>
      <p>
        Clientes avaliam a loja depois de receber o pedido, com nota, comentário e fotos. As
        avaliações são públicas, ficam visíveis no painel da loja e entram na nota média exibida no
        marketplace.
      </p>
      <p>
        A loja não pode condicionar atendimento, desconto ou brinde a uma avaliação positiva, nem
        pedir a remoção de avaliação verdadeira. Avaliação com ofensa, dado pessoal de terceiro ou
        conteúdo claramente falso pode ser removida mediante denúncia.
      </p>

      <h2>12. Dados dos clientes</h2>
      <p>
        Para atender o pedido, a loja recebe nome, telefone e endereço do cliente. Esses dados são
        confiados para aquela finalidade e nada além dela.
      </p>
      <ul>
        <li>
          Não podem ser usados para marketing próprio, lista de transmissão, cadastro paralelo ou
          qualquer contato fora do pedido.
        </li>
        <li>Não podem ser repassados, vendidos ou cedidos a terceiros.</li>
        <li>
          Devem ser descartados quando não forem mais necessários para a venda e para as obrigações
          legais da loja.
        </li>
      </ul>
      <p>
        A loja responde pelo uso que faz desses dados, inclusive perante a LGPD. Incidente que
        envolva dados de clientes recebidos pela plataforma deve ser comunicado pelo {email}.
      </p>

      <h2>13. Comunicação</h2>
      <p>
        A conversa com o cliente acontece no chat do pedido. Direcionar o cliente para fechar por
        fora — PIX direto para a loja, venda por aplicativo de mensagem, dinheiro na entrega — é
        <strong> infração grave</strong>: tira o cliente de qualquer proteção, e sujeita a loja às
        sanções desta seção.
      </p>

      <h2>14. Sanções</h2>
      <p>
        Conforme a gravidade e a reincidência, a plataforma pode advertir, remover anúncio,
        restringir funcionalidade, suspender temporariamente ou encerrar a loja.
      </p>
      <Callout>
        <p>
          <strong>Toda sanção vem com o motivo</strong>, visível no painel, e com o caminho para
          contestar pelo {email}. <strong>Saldo já devido à loja não é retido pela sanção</strong> —
          loja suspensa continua podendo sacar o que já ganhou.
        </p>
      </Callout>

      <h2>15. Encerramento</h2>
      <p>
        A loja pode encerrar a operação quando quiser, solicitando pelo {email}. Pedidos já pagos
        e em andamento precisam ser concluídos ou cancelados com estorno antes do encerramento, e o
        saldo remanescente deve ser sacado para a chave PIX cadastrada. O encerramento da conta de
        pagamento segue as regras do Asaas.
      </p>

      <h2>16. Alterações deste anexo</h2>
      <p>
        Este documento pode ser alterado para refletir mudanças no serviço ou na lei. A versão
        vigente fica sempre nesta página, com data e número de versão no topo. Mudanças relevantes
        são avisadas no painel da loja, e{' '}
        <strong>pode ser exigido um novo aceite para continuar vendendo</strong> — registramos qual
        versão foi aceita e quando.
      </p>

      <h2>17. Lei aplicável e foro</h2>
      <p>
        Aplica-se a lei brasileira. Para as questões entre a loja e a plataforma — relação entre
        empresas, não de consumo — fica eleito o foro de {EMPRESA.cidadeForo} — {EMPRESA.ufForo}.
      </p>
      <p>
        Sobre o tratamento de dados, veja a <Link href="/privacidade">Política de Privacidade</Link>.
      </p>
    </LegalPage>
  )
}
