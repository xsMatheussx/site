import type { Metadata } from "next";
import LegalPage from "../components/LegalPage";

export const metadata: Metadata = {
  title: "Termos de Uso",
  description: "Regras de uso da TZ Store para compradores, produtores e afiliados.",
};

export default function TermosPage() {
  return (
    <LegalPage
      title="Termos de Uso"
      intro="Estes termos regulam o uso da TZ Store, plataforma de compra e venda de produtos digitais que conecta compradores, produtores e afiliados. Ao criar uma conta, você declara que leu e aceita estes termos e a Política de Privacidade; a versão aceita fica registrada na sua conta."
      sections={[
        {
          title: "1. A plataforma e as partes",
          paragraphs: [
            "A TZ Store é operada por [razão social, CNPJ e endereço a preencher antes do lançamento] (“TZ Store”, “nós”). A plataforma oferece a infraestrutura de vitrine, checkout, entrega digital, biblioteca do comprador, programa de afiliados e painéis de gestão.",
            "Produtores são os responsáveis pelos produtos que publicam, por sua descrição, preço, conteúdo e suporte. Afiliados divulgam produtos por links rastreados e recebem comissão sobre vendas aprovadas. Compradores adquirem o acesso ao produto digital nas condições da oferta escolhida.",
          ],
        },
        {
          title: "2. Cadastro e conta",
          paragraphs: [
            "Para comprar, vender ou atuar como afiliado é preciso criar uma conta com dados verdadeiros e manter a senha em sigilo. Você é responsável pelas atividades realizadas com suas credenciais e pode ativar a verificação em duas etapas (2FA) nas configurações de segurança.",
            "Contas podem ser suspensas ou encerradas em caso de fraude, abuso, violação destes termos ou determinação legal. Na exclusão da conta, dados pessoais são anonimizados e registros financeiros são preservados pelo prazo exigido em lei, conforme a Política de Privacidade.",
          ],
        },
        {
          title: "3. Produtos digitais e entrega",
          paragraphs: [
            "Produtos digitais (arquivos, cursos, conteúdos e comunidades) são entregues eletronicamente após a confirmação do pagamento, por meio da biblioteca da conta ou de link de acesso. Algumas ofertas podem ter prazo de acesso definido; expirado o prazo, o acesso é encerrado e pode ser renovado com nova compra.",
            "É proibido publicar produto ilícito, que viole direitos de terceiros ou que prometa resultados enganosos. A TZ Store pode remover produtos e arquivar ofertas que violem estas regras, sem prejuízo das medidas cabíveis.",
          ],
        },
        {
          title: "4. Pagamentos, comissões e saques",
          paragraphs: [
            "Os pagamentos são processados por provedor de pagamento contratado, nos métodos exibidos no checkout (como Pix e cartão). A TZ Store não armazena dados completos de cartão.",
            "A TZ Store cobra taxa de plataforma sobre cada venda, descontada do produtor (nunca somada ao preço do comprador): Pix 4,9% + R$ 1,99 e cartão/boleto 8,9% + R$ 1,99 por venda, salvo condições comerciais diferentes apresentadas no painel antes da venda. A comissão do afiliado, quando houver, é calculada sobre o valor líquido após a taxa da plataforma. Em reembolso ou chargeback, taxa e comissão são revertidas na mesma proporção. Comissões e saldos de produtor ficam disponíveis para saque após o período de garantia aplicável.",
            "Para comprar é obrigatório informar CPF ou CNPJ válido. Para sacar, produtor e afiliado precisam completar os dados de recebimento: CPF ou CNPJ, nome completo ou razão social, data de nascimento (pessoa física), endereço e chave Pix. Solicitações de saque são analisadas e pagas para a chave Pix informada pelo titular.",
            "O valor mínimo de compra é R$ 5,00. Nenhuma taxa além das previstas nestes termos e nas condições comerciais vigentes é cobrada.",
          ],
        },
        {
          title: "5. Reembolsos e chargebacks",
          paragraphs: [
            "O comprador pode solicitar reembolso nos prazos e condições previstos na legislação aplicável e na oferta do produto. Aprovado o reembolso, o acesso ao produto é revogado e comissões relacionadas são canceladas.",
            "Em caso de chargeback (contestação junto ao emissor do cartão), o acesso também pode ser revogado e os valores correspondentes deduzidos dos saldos do produtor e do afiliado envolvidos, que poderão apresentar documentos para defesa da venda.",
          ],
        },
        {
          title: "6. Propriedade intelectual",
          paragraphs: [
            "O conteúdo dos produtos pertence aos respectivos produtores ou licenciantes. A compra concede ao comprador uma licença de uso pessoal e intransferível do produto, sem direito de redistribuir, revender ou compartilhar o acesso.",
            "A marca, o layout e o software da TZ Store pertencem à operadora da plataforma e não podem ser copiados ou explorados sem autorização.",
          ],
        },
        {
          title: "7. Responsabilidades",
          paragraphs: [
            "A TZ Store emprega esforços razoáveis para manter a plataforma disponível e segura, mas não garante funcionamento ininterrupto. Na medida permitida em lei, não respondemos por danos indiretos decorrentes de indisponibilidade, de conteúdo publicado por produtores ou de uso indevido da conta pelo titular.",
            "Nada nestes termos limita direitos garantidos ao consumidor pela legislação brasileira.",
          ],
        },
        {
          title: "8. Alterações e foro",
          paragraphs: [
            "Estes termos podem ser atualizados; a nova versão é publicada nesta página com a respectiva data e, quando a alteração for relevante, comunicada pelos canais da plataforma. O uso continuado após a vigência da nova versão significa aceitação.",
            "Aplica-se a legislação brasileira. Fica eleito o foro do domicílio do consumidor para questões de consumo e, nos demais casos, o foro da sede da operadora [a preencher antes do lançamento]. Dúvidas: [e-mail de suporte a preencher].",
          ],
        },
      ]}
    />
  );
}
