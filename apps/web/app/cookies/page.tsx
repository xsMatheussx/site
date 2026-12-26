import type { Metadata } from "next";
import LegalPage from "../components/LegalPage";

export const metadata: Metadata = {
  title: "Política de Cookies",
  description: "Quais cookies a TZ Store usa e para quê.",
};

export default function CookiesPage() {
  return (
    <LegalPage
      title="Política de Cookies"
      intro="Cookies são pequenos arquivos gravados no seu navegador. A TZ Store usa cookies necessários para a plataforma funcionar e, somente com o seu aceite no banner, uma contagem própria de visitas para melhorar a loja. Não usamos cookies de publicidade nem de rastreamento de terceiros."
      sections={[
        {
          title: "1. Cookie de sessão (necessário)",
          paragraphs: [
            "Os cookies “tz_access” (curta duração, cerca de 15 minutos) e “tz_refresh” (até 30 dias) mantêm você conectado com segurança: eles guardam, de forma protegida (httpOnly, sem leitura pelo JavaScript da página), os tokens da sua sessão. O cookie “tz_csrf” guarda um código aleatório que protege ações da conta contra requisições forjadas. Sem eles, o login não se mantém e áreas restritas (biblioteca, painéis de produtor, afiliado e admin) não funcionam.",
            "Também guardamos no navegador (armazenamento local, não cookie) apenas uma marca de que a sessão está ativa e preferências de interface, como a inicial do seu nome no painel — nenhum token de acesso fica no armazenamento local. Esses dados ficam no seu aparelho e são removidos ao sair da conta.",
          ],
        },
        {
          title: "2. Contagem de visitas (só com o seu aceite)",
          paragraphs: [
            "Se você aceitar no banner, guardamos no navegador um código aleatório de visitante e registramos, de forma agregada: páginas visitadas, produto visto, início de checkout e compra concluída, origem da visita (parâmetros UTM e domínio de onde você veio) e tipo de aparelho (celular, tablet ou computador). Isso serve para saber o que funciona na loja e melhorar a experiência.",
            "Não coletamos senha, e-mail, CPF/CNPJ nem o endereço IP de forma identificável (o IP é transformado em código irreversível que muda todo dia). Não vendemos nem compartilhamos esses dados, e eles são apagados automaticamente após o período de retenção (180 dias). Recusar não prejudica em nada o uso da plataforma.",
          ],
        },
        {
          title: "3. O que não usamos",
          paragraphs: [
            "Não utilizamos cookies de marketing ou redes sociais, nem pixels de rastreamento de terceiros, nem técnicas invasivas de identificação do aparelho (fingerprinting).",
          ],
        },
        {
          title: "4. Como gerenciar",
          paragraphs: [
            "Você pode mudar de ideia apagando os dados do site no navegador: o banner aparece de novo e você escolhe outra vez. Também pode apagar ou bloquear cookies nas configurações do navegador. Bloquear o cookie de sessão impede o login persistente e pode fazer você ser desconectado a cada acesso. Para encerrar a sessão neste aparelho, use “Sair” no painel; nas configurações de segurança da conta você também pode revogar todas as sessões ativas.",
          ],
        },
      ]}
    />
  );
}
