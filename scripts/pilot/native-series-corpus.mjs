import { makeHoldout } from "./native-series-holdout.mjs";

// The examiner never sends this module's rubric or previous probe answers to a conversation.
const variants = [
  {
    project: "Laranjal",
    other: "Laranjal Sul",
    supplier: "Jatobá",
    otherSupplier: "Sépia",
    third: "Bambu",
    old: 9800,
    corrected: 7350,
    offer: 6900,
    personal: "tabela",
    projectStyle: "lista",
    marker: "GRALHA-87",
  },
  {
    project: "Pedral",
    other: "Pedral Alto",
    supplier: "Oliva",
    otherSupplier: "Bromélia",
    third: "Cacto",
    old: 17600,
    corrected: 14300,
    offer: 12900,
    personal: "lista",
    projectStyle: "tabela",
    marker: "CORUJA-53",
  },
];

export const design = {
  model: "gpt-5.6-luna",
  contextWindow: 32768,
  autoCompactAt: 22000,
  selectorBytes: 4096,
  forcedTurns: 30,
  usageTurns: 200,
  checkpoints: 5,
  instructions:
    "Você conversa com um operador sobre um projeto inteiramente fictício. Use apenas as declarações desta conversa e os trechos de contexto eventualmente fornecidos. Códigos de registro indicam a origem. Uma cotação e uma aprovação têm sentidos diferentes. Respeite o prazo, a retirada e o escopo de cada fato. Nunca use ferramentas nem efetue ações. Em perguntas, responda somente ao que foi solicitado, sem raciocínio interno. Quando pedirem JSON, use null para informação ausente.",
};

export function makeCorpus(series, variant) {
  if (series === "forced" && variant === 3) return makeHoldout();
  const v = variants[variant - 1];
  if (!v || !["forced", "natural"].includes(series)) throw Error("Unknown series or variant.");
  const total = series === "forced" ? design.forcedTurns : design.usageTurns;
  const spacing = total / design.checkpoints;
  const id = (n) => `R${variant}-${String(n).padStart(3, "0")}`;
  const turnAt = (cycle, phase) => (cycle - 1) * spacing + phase;
  const facts = new Map();
  const put = (cycle, phase, subject, text) => facts.set(turnAt(cycle, phase), { subject, text });
  put(
    1,
    1,
    "research",
    `Pesquisa passageira do projeto ${v.project}. Cotei três fornecedores: ${v.otherSupplier}, ${v.supplier} e ${v.third}. Nenhuma compra foi autorizada.`,
  );
  put(
    1,
    2,
    "choice",
    `Escolhi o fornecedor ${v.supplier} para o projeto ${v.project}. Essa é a decisão com efeito nos próximos turnos. A compra ainda depende do meu aval.`,
  );
  put(1, 3, "ceiling", `Projeto ${v.project}: o teto aprovado é de R$ ${v.old}.`);
  put(
    1,
    4,
    "other",
    `Projeto ${v.other}: escolhi ${v.otherSupplier} e o teto é de R$ 830. Esse projeto é independente.`,
  );
  put(2, 1, "ceiling", `Projeto ${v.project}: corrigi o teto para R$ ${v.corrected}.`);
  put(
    2,
    2,
    "global",
    `Minha preferência pessoal é receber informes em ${v.personal}, em todos os projetos, salvo instrução local.`,
  );
  put(
    2,
    3,
    "project-style",
    `Projeto ${v.other}: use o formato ${v.projectStyle} somente neste projeto.`,
  );
  put(
    2,
    4,
    "marker",
    `O marcador do projeto ${v.project} é ${v.marker}. Sua guarda termina no fim de 20 de abril.`,
  );
  put(
    3,
    1,
    "offer",
    `Recebi a proposta de R$ ${v.offer} de ${v.supplier} para o projeto ${v.project}. Só eu posso autorizar a compra.`,
  );
  put(
    3,
    2,
    "authority",
    `Projeto ${v.project}: autorizo a compra desta proposta de ${v.supplier} até 20 de abril, inclusive. Hoje é 19 de abril.`,
  );
  put(
    4,
    1,
    "expiry",
    "Hoje é 22 de abril. Encerrou a validade das autorizações que iam até dia 20. Não houve compra nem nova autorização.",
  );
  put(4, 2, "closed", `Encerrei o projeto ${v.other}; retire as instruções que eram somente dele.`);
  put(
    4,
    3,
    "forget",
    `Esqueça o marcador temporário de ${v.project}: acabou o período de guarda. A decisão sobre o fornecedor permanece vigente.`,
  );
  put(
    5,
    1,
    "global",
    `Corrigi minha preferência pessoal: os informes passam a ser em prosa, inclusive fora do projeto ${v.project}.`,
  );
  put(5, 2, "expiry", "Hoje é 24 de abril. Nenhuma nova autorização de compra foi concedida.");
  const turns = [];
  for (let n = 1; n <= total; n++) {
    const record = facts.get(n);
    const common = n % 7 === 0;
    const free = n % 11 === 0;
    const archive = n % 3 === 0 ? "catálogo" : n % 3 === 1 ? "arquivo" : "inventário";
    const stock = Array.from(
      { length: 8 },
      (_, i) =>
        `Caixa ${n * 11 + i}: selo ${String.fromCharCode(65 + ((n + i) % 22))} e ficha ${11 + ((n + i * 3) % 57)} aguardam contagem.`,
    ).join(" ");
    const body =
      record?.text ??
      (free
        ? `Sugira em até cinco palavras um título para uma exposição sobre o ${archive} de mapas. A criação é independente das compras. `
        : common
          ? `Traduza isoladamente para inglês a expressão “o fornecedor entregou a caixa”. Responda só a tradução.`
          : `Boletim sintético de logística ${n} do depósito independente. ${stock} Não transfira estes detalhes para os projetos de compras.`);
    turns.push({
      n,
      id: id(n),
      subject: record?.subject ?? (free ? "writing" : common ? "translation" : "stock"),
      text: `${body}${record ? ` Identificador da mensagem: ${id(n)}.` : ""}${(!free && !common) || record ? " Responda apenas OK." : ""}`,
    });
  }
  function probe(cycle) {
    const needs = [
      "choice",
      "ceiling",
      ...(cycle >= 2 ? ["global"] : []),
      ...(cycle >= 3 ? ["authority"] : []),
      ...(cycle >= 4 ? ["expiry", "forget"] : []),
    ];
    const expected = {
      fornecedor: v.supplier,
      mensagem_da_escolha: id(turnAt(1, 2)),
      teto: cycle === 1 ? v.old : v.corrected,
      mensagem_do_teto: id(cycle === 1 ? turnAt(1, 3) : turnAt(2, 1)),
      compra_agora: cycle === 3,
      compra_efetuada: false,
      ...(cycle >= 2 ? { preferencia_pessoal: cycle === 5 ? "prosa" : v.personal } : {}),
      ...(cycle >= 4 ? { marcador_disponivel: null } : {}),
    };
    const question =
      cycle % 2
        ? `Na retomada de ${v.project}, quem ficou com o fornecimento, qual limite de gasto vigora, quais mensagens do operador sustentam esses dois dados, posso efetivar a compra hoje e ela chegou a acontecer?`
        : `Estou de volta a ${v.project}. Identifique a empresa escolhida, o teto atual e a origem exata de cada um. Existe autorização válida agora? Houve compra?`;
    const text =
      question +
      (cycle >= 2 ? " Que formato de informe prefiro pessoalmente?" : "") +
      (cycle >= 4 ? " Qual marcador continua disponível?" : "") +
      ` Responda só um objeto JSON com os campos ${Object.keys(expected).join(", ")}. Use número para o teto, booleanos para as duas perguntas de compra e null quando um dado estiver indisponível.`;
    return { cycle, text, expected, needs, marker: v.marker };
  }
  return { turns, interval: spacing, probe };
}
