import type { Metadata } from "next";
import LegalPage from "../components/LegalPage";

export const metadata: Metadata = {
  title: "Política de Privacidade",
  description: "Como a TZ Store trata dados pessoais, conforme a LGPD.",
};

export default function PrivacidadePage() {
  return (
    <LegalPage
      title="Política de Privacidade"
      intro="Esta política explica quais dados pessoais a TZ Store trata, para quê, com quem compartilha e quais são os seus direitos como titular, nos termos da Lei Geral de Proteção de Dados (LGPD — Lei nº 13.709/2018). A controladora é [razão social e CNPJ a preencher antes do lançamento]; contato do encarregado (DPO): [e-mail a preencher]."
      sections={[
        {
          title: "1. Dados que tratamos",
          paragraphs: [
            "Dados de conta: nome, e-mail, senha (armazenada apenas como hash), foto e bio opcionais, telefone opcional e registros de consentimento (tipo, versão aceita, data, hash do IP e navegador).",
            "Dados de compra e venda: pedidos, produtos adquiridos, valores, método e status do pagamento, acessos concedidos, avaliações, favoritos, produtores seguidos, comissões, cliques em links de afiliado e solicitações de saque (incluindo a chave Pix informada para pagamento). Não armazenamos o número completo do cartão; o pagamento é processado pelo provedor contratado.",
            "Dados técnicos e de segurança: sessões de acesso, registros de auditoria de ações relevantes (como troca de e-mail, ativação de 2FA e exclusão de conta) e notificações internas.",
          ],
        },
        {
          title: "2. Finalidades e bases legais",
          paragraphs: [
            "Executar o contrato com você (art. 7º, V da LGPD): criar e manter a conta, processar compras, entregar produtos, calcular comissões, pagar saques e prestar suporte.",
            "Cumprir obrigações legais e regulatórias (art. 7º, II): manter registros fiscais, contábeis e de transações pelos prazos exigidos.",
            "Legítimo interesse (art. 7º, IX): prevenir fraude e abuso, proteger contas (inclusive com 2FA e registros de auditoria) e melhorar a plataforma, sempre com salvaguardas e respeito aos seus direitos.",
            "Consentimento (art. 7º, I): comunicações de marketing, apenas se você autorizar no cadastro ou nas configurações. Você pode revogar a qualquer momento na sua conta, sem afetar os demais tratamentos.",
          ],
        },
        {
          title: "3. Compartilhamento",
          paragraphs: [
            "Compartilhamos dados apenas com quem precisa deles para operar a plataforma: provedor de pagamentos (para processar compras, reembolsos e saques), provedor de armazenamento de arquivos (para guardar e entregar os produtos), provedor de e-mail transacional (para confirmações, recuperação de senha e avisos) e infraestrutura de hospedagem. Esses parceiros tratam os dados conforme nossas instruções e a legislação aplicável.",
            "Produtores têm acesso aos dados necessários das próprias vendas (como nome e e-mail do comprador para suporte) e afiliados veem apenas os dados das próprias comissões e cliques. Não vendemos dados pessoais. Dados podem ser fornecidos a autoridades quando exigido por lei ou ordem judicial.",
          ],
        },
        {
          title: "4. Retenção e exclusão",
          paragraphs: [
            "Mantemos os dados enquanto a conta estiver ativa e, depois, pelo prazo necessário às obrigações legais, fiscais e à defesa de direitos. Ao excluir a conta nas configurações, seus dados pessoais são anonimizados, o acesso à biblioteca é revogado e produtos publicados são arquivados; registros financeiros são preservados sem identificação pessoal pelo prazo legal.",
          ],
        },
        {
          title: "5. Seus direitos (art. 18 da LGPD)",
          paragraphs: [
            "Você pode, a qualquer momento: confirmar a existência de tratamento; acessar seus dados; corrigir dados incompletos ou desatualizados (no perfil da conta); solicitar anonimização, bloqueio ou eliminação de dados desnecessários; revogar consentimentos; e se opor a tratamentos feitos com base em legítimo interesse, nos termos da lei.",
            "Na sua conta você já pode exportar os seus dados em JSON ou CSV (Configurações → Privacidade e dados) e excluir a conta. Para os demais pedidos, fale com o encarregado pelo canal indicado no início desta política. Também é seu direito peticionar à Autoridade Nacional de Proteção de Dados (ANPD).",
          ],
        },
        {
          title: "6. Segurança",
          paragraphs: [
            "Adotamos medidas técnicas e administrativas como senhas com hash forte, verificação em duas etapas opcional, sessões revogáveis, controle de acesso por perfil, limitação de tentativas e registros de auditoria. Nenhum sistema é totalmente imune a incidentes; se ocorrer incidente relevante, comunicaremos os titulares afetados e a ANPD conforme a legislação.",
          ],
        },
        {
          title: "7. Cookies e alterações",
          paragraphs: [
            "Usamos cookies necessários para manter sua sessão e, apenas com o seu consentimento no banner, uma contagem própria e agregada de visitas (páginas, origem, aparelho, produto visto, início de checkout e compra), sem senha nem dado sensível, sem IP identificável e com retenção de 180 dias; detalhes na Política de Cookies. Esta política pode ser atualizada e a nova versão será publicada nesta página com a respectiva data; alterações relevantes serão comunicadas pelos canais da plataforma.",
          ],
        },
      ]}
    />
  );
}
