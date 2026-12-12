// Tradução de erros da API para pt-BR no front.
// A API já responde a maioria das mensagens em pt-BR; o que escapa em
// inglês é o 401 padrão do Nest ("Unauthorized"), o 403/404 genéricos
// e as mensagens do class-validator ("rating must not be greater...").
// Aqui tudo vira texto claro para o usuário, sem esconder o motivo real.

const FIELD_LABELS: Record<string, string> = {
  email: "E-mail",
  password: "Senha",
  name: "Nome",
  rating: "Nota",
  comment: "Comentário",
  reply: "Resposta",
  reason: "Motivo",
  details: "Detalhes",
  q: "Busca",
  page: "Página",
  limit: "Quantidade por página",
  sort: "Ordenação",
  slug: "Endereço do produto",
  price: "Preço",
  code: "Código",
  percentOff: "Desconto",
  maxUses: "Limite de usos",
  expiresAt: "Validade",
  category: "Categoria",
  description: "Descrição",
  type: "Tipo",
  status: "Status",
  method: "Forma de pagamento",
  amount: "Valor",
  action: "Ação",
  pixKey: "Chave Pix",
  document: "Documento",
  token: "Código de acesso",
  title: "Título",
  bio: "Bio",
  avatarUrl: "Foto de perfil",
  coverUrl: "Capa",
  commissionValue: "Comissão",
  commissionType: "Tipo de comissão",
  approvalMode: "Modo de aprovação",
  rules: "Regras",
  fileName: "Arquivo",
  storageKey: "Arquivo",
  startsAt: "Início",
  endsAt: "Fim",
  active: "Ativo",
  unread: "Não lidas",
};

function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

/** Traduz uma mensagem do class-validator; devolve null se não reconhecer. */
function translateValidation(message: string): string | null {
  let m: RegExpMatchArray | null;
  if ((m = message.match(/^(\w+) must not be greater than (\d+)$/))) {
    return `${fieldLabel(m[1])} deve ser no máximo ${m[2]}.`;
  }
  if ((m = message.match(/^(\w+) must not be less than (\d+)$/))) {
    return `${fieldLabel(m[1])} deve ser no mínimo ${m[2]}.`;
  }
  if ((m = message.match(/^(\w+) must be longer than or equal to (\d+) characters$/))) {
    return `${fieldLabel(m[1])} deve ter pelo menos ${m[2]} caracteres.`;
  }
  if ((m = message.match(/^(\w+) must be shorter than or equal to (\d+) characters$/))) {
    return `${fieldLabel(m[1])} deve ter no máximo ${m[2]} caracteres.`;
  }
  if ((m = message.match(/^(\w+) must be an email$/))) {
    return `${fieldLabel(m[1])} inválido. Confira o endereço digitado.`;
  }
  if ((m = message.match(/^(\w+) must be a string$/))) {
    return `${fieldLabel(m[1])} deve ser um texto.`;
  }
  if ((m = message.match(/^(\w+) must be an integer number$/))) {
    return `${fieldLabel(m[1])} deve ser um número inteiro.`;
  }
  if ((m = message.match(/^(\w+) must be a number conforming to the specified constraints$/))) {
    return `${fieldLabel(m[1])} deve ser um número válido.`;
  }
  if ((m = message.match(/^(\w+) must be a boolean value$/))) {
    return `${fieldLabel(m[1])} deve ser sim ou não.`;
  }
  if ((m = message.match(/^(\w+) must be one of the following values: (.+)$/))) {
    return `${fieldLabel(m[1])} deve ser uma destas opções: ${m[2]}.`;
  }
  if ((m = message.match(/^(\w+) should not be empty$/))) {
    return `${fieldLabel(m[1])} é obrigatório.`;
  }
  if ((m = message.match(/^property (\w+) should not exist$/))) {
    return `Campo não permitido: ${fieldLabel(m[1])}.`;
  }
  if (/must be a valid ISO 8601 date string/.test(message)) {
    const field = message.split(" ")[0];
    return `${fieldLabel(field)} deve ser uma data válida.`;
  }
  return null;
}

const GENERIC_BY_STATUS: Record<number, string> = {
  400: "Confira os dados preenchidos e tente de novo.",
  401: "Sua sessão expirou ou você ainda não entrou. Faça login para continuar.",
  403: "Você não tem permissão para fazer isso.",
  404: "Não encontramos o que você procurava.",
  409: "Isso já existe ou entrou em conflito com um registro atual.",
  413: "O arquivo enviado é grande demais.",
  422: "Confira os dados preenchidos e tente de novo.",
  429: "Muitas tentativas em pouco tempo. Aguarde um instante e tente de novo.",
  500: "Algo deu errado do nosso lado. Tente novamente em instantes.",
  502: "O servidor está indisponível no momento. Tente novamente em instantes.",
  503: "O servidor está indisponível no momento. Tente novamente em instantes.",
};

const ENGLISH_GENERIC = new Set([
  "Unauthorized",
  "Forbidden",
  "Not Found",
  "Bad Request",
  "Conflict",
  "Internal server error",
  "Internal Server Error",
  "Too Many Requests",
  "Payload Too Large",
  "Unprocessable Entity",
]);

type ApiErrorBody = { message?: string | string[] } | null | undefined;

/**
 * Mensagem de erro pronta para mostrar ao usuário.
 * - 401 sempre vira orientação de login (a API usa o texto padrão em inglês).
 * - Lista de validação é traduzida item a item.
 * - Mensagem já em pt-BR da API é preservada.
 */
export function apiErrorMessage(status: number, body: ApiErrorBody, fallback: string): string {
  if (status === 401) return GENERIC_BY_STATUS[401];
  const raw = body?.message;
  if (Array.isArray(raw) && raw.length) {
    const translated = raw.map((item) => translateValidation(item) ?? item);
    return translated.join(" ");
  }
  if (typeof raw === "string" && raw.trim()) {
    if (ENGLISH_GENERIC.has(raw.trim())) return GENERIC_BY_STATUS[status] ?? fallback;
    return translateValidation(raw.trim()) ?? raw;
  }
  return GENERIC_BY_STATUS[status] ?? fallback;
}
