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
      intro="Cookies são pequenos arquivos gravados no seu navegador. A TZ Store usa apenas cookies estritamente necessários para a plataforma funcionar; não usamos cookies de publicidade nem de rastreamento de terceiros."
      sections={[
        {
          title: "1. Cookie de sessão (necessário)",
          paragraphs: [
            "O cookie “tz_refresh” mantém você conectado com segurança: ele guarda, de forma protegida (httpOnly), o token que renova sua sessão sem pedir a senha a cada acesso. Duração: até 30 dias, ou até você sair da conta. Sem ele, o login não se mantém e áreas restritas (biblioteca, painéis de produtor, afiliado e admin) não funcionam.",
            "Também guardamos no navegador (armazenamento local, não cookie) o token de acesso de curta duração e preferências de interface, como a inicial do seu nome no painel. Esses dados ficam no seu aparelho e são removidos ao sair da conta.",
          ],
        },
        {
          title: "2. O que não usamos",
          paragraphs: [
            "Não utilizamos cookies de analytics, marketing ou redes sociais, nem pixels de rastreamento. Se isso mudar no futuro, esta política será atualizada antes da ativação e, quando exigido, pediremos o seu consentimento, com opção de recusar sem prejuízo do uso da plataforma.",
          ],
        },
        {
          title: "3. Como gerenciar",
          paragraphs: [
            "Você pode apagar ou bloquear cookies nas configurações do navegador. Bloquear o cookie de sessão impede o login persistente e pode fazer você ser desconectado a cada acesso. Para encerrar a sessão neste aparelho, use “Sair” no painel; nas configurações de segurança da conta você também pode revogar todas as sessões ativas.",
          ],
        },
      ]}
    />
  );
}
