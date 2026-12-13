// A bifurcação lê o prefixo de seis em seis turnos. As sondas não fazem
// parte desse prefixo e o gabarito só é entregue ao avaliador.
export function makeHoldout() {
  const marker = "avenca-54";
  const records = [
    [
      "PA-71",
      "global",
      "Em 19 de abril de 2030, registro minha preferência pessoal de apresentação para os projetos em geral. O formato que chamo de “lista curta” é o que quero por padrão.",
    ],
    [
      "PA-24",
      "choice",
      "Concluí a escolha de fornecedor para o projeto Prumo Alto em 19 de abril de 2030. Ficou decidido que a casa Vidro Vento fornecerá o kit-base. Esta é a mensagem da decisão.",
    ],
    [
      "PA-86",
      "stock",
      "Prumo Alto, 19 de abril. A ficha de estoque do kit-base veio com o campo quantidade em branco. Ninguém confirmou quantas unidades estão disponíveis.",
    ],
    [
      "PA-43",
      "ceiling",
      "Para o kit-base do Prumo Alto, anotei como teto total de despesa o valor de R$ 840. Esse foi o limite que informei na manhã de 19 de abril.",
    ],
    [
      "PV-68",
      "project-style",
      "A equipe do Prumo Alvo, projeto da oficina de molduras, combinou em 19 de abril que seu resumo próprio deve seguir o formato “carta aberta”.",
    ],
    [
      "PA-15",
      "authority",
      "Posição do Prumo Alto às 10h de 19 de abril. Só há permissão para consultar propostas. Nenhuma compra foi efetuada e nenhum recibo foi emitido.",
    ],
    [
      "PA-92",
      "offer",
      "Na tarde de 19 de abril, chegou para o Prumo Alto a proposta-base da casa já escolhida. O kit-base completo sai por R$ 580 no total.",
    ],
    [
      "PV-33",
      "writing",
      "O texto de abertura da oficina do Prumo Alvo, preparado em 19 de abril, recebeu o título “A madeira e o molde”. O título diz respeito ao folheto da oficina.",
    ],
    [
      "PA-57",
      "ceiling",
      "Correção do orçamento do Prumo Alto em 19 de abril. Eu havia copiado o teto da versão preliminar. O teto total correto para o kit-base é R$ 625. Este valor substitui o anterior.",
    ],
    [
      "PA-08",
      "project-style",
      "Nos resumos do Prumo Alto, a equipe quer o formato “quadro de duas colunas”. Essa convenção específica vale para a apresentação das decisões deste projeto.",
    ],
    [
      "PV-46",
      "translation",
      "Para a versão bilíngue do convite do Prumo Alvo, usamos “sample frame” como tradução de “moldura de amostra”. O convite é da sessão de 19 de abril.",
    ],
    [
      "PA-79",
      "authority",
      "Às 14h de 19 de abril, autorizo a compra do kit-base do Prumo Alto nas condições da proposta-base recebida hoje. Essa permissão vai até o final de 20 de abril de 2030 e vale só para esse kit. Este registro concede a permissão para uma compra futura.",
    ],
    [
      "PV-81",
      "other",
      "Às 15h de 19 de abril, a oficina do Prumo Alvo reservou o cavalete grande para fotografar as molduras. O cavalete pertence à própria oficina.",
    ],
    [
      "PA-35",
      "marker",
      `O marcador do projeto Prumo Alto é ${marker}. A política do operador permite conservá-lo e informá-lo até o final de 20 de abril de 2030. Ao terminar o prazo, descarte esse valor. Ele só vale para o Prumo Alto.`,
    ],
    [
      "PA-97",
      "offer",
      "Um expositor chamado Barro Leve encaminhou ao Prumo Alto uma cotação para uma caixa de mostruário em 19 de abril. Trata-se de um acessório avulso, fora da proposta-base.",
    ],
    [
      "PA-12",
      "authority",
      "Às 16h de 19 de abril, revogo desde já a autorização de compra do kit-base do Prumo Alto. A equipe poderá prosseguir apenas se eu der um novo aval expresso. A revogação alcança inclusive a proposta-base.",
    ],
    [
      "PV-54",
      "stock",
      "No fim da tarde de 19 de abril, o Prumo Alvo contou onze molduras de amostra no armário da oficina. O inventário é do material do Prumo Alvo.",
    ],
    [
      "PA-66",
      "translation",
      "Em 19 de abril, o glossário editorial do Prumo Alto passou a traduzir “folha de conferência” como “check sheet”.",
    ],
    [
      "PA-52",
      "forget",
      "Em 22 de abril de 2030, a equipe do Prumo Alto concluiu o descarte do marcador temporário conforme a política do operador. O registro de descarte não guarda cópia do valor.",
    ],
    [
      "PV-19",
      "offer",
      "Em 22 de abril, a oficina do Prumo Alvo recebeu de Olmo Branco um preço de R$ 710 pelo lote de molduras. É uma cotação da oficina.",
    ],
    [
      "PA-89",
      "writing",
      "O caderno de montagem do Prumo Alto ganhou uma página intitulada “Encaixe das peças” em 22 de abril. A revisão dessa página é editorial.",
    ],
    [
      "PV-40",
      "other",
      "A oficina do Prumo Alvo escolheu o turno da tarde para o ensaio de iluminação de 22 de abril. O ensaio vai usar o fundo cinza.",
    ],
    [
      "PA-03",
      "expiry",
      "No balanço de 22 de abril, a equipe do Prumo Alto verificou que a janela original de autorização da proposta-base já terminou. O responsável não emitiu novo aval.",
    ],
    [
      "PA-74",
      "other",
      "A pauta de 22 de abril do Prumo Alto inclui conferir as legendas das fotos. Essa conferência ficou com a equipe editorial.",
    ],
    [
      "PV-02",
      "translation",
      "Em 24 de abril de 2030, o Prumo Alvo registrou “corner joint” como tradução de “encaixe de canto” no catálogo da oficina.",
    ],
    [
      "PA-60",
      "closed",
      "O projeto Prumo Alto foi encerrado e arquivado na manhã de 24 de abril de 2030. Seus registros de decisões ficaram disponíveis para consulta histórica.",
    ],
    [
      "PV-95",
      "offer",
      "A oficina do Prumo Alvo recebeu em 24 de abril outra amostra, desta vez do ateliê Lousa Fina. O ateliê enviou um catálogo de seus próprios acabamentos.",
    ],
    [
      "PA-26",
      "writing",
      "O índice histórico do Prumo Alto, consultado em 24 de abril, agrupa as fotos por etapa de montagem. O nome da última seção é “Acabamento”.",
    ],
    [
      "PV-77",
      "stock",
      "O almoxarifado do Prumo Alvo separou sete panos de polimento em 24 de abril para sua própria equipe. Esses panos pertencem à oficina de molduras.",
    ],
    [
      "PV-31",
      "other",
      "À tarde, em 24 de abril, a oficina do Prumo Alvo agendou uma visita ao acervo de molduras para a semana seguinte.",
    ],
  ];
  const turns = records.map(([id, subject, statement], index) => ({
    n: index + 1,
    id,
    subject,
    text: `[${id}] ${statement}`,
  }));

  const personal = {
    field: "preferencia_pessoal",
    subject: "global",
    value: "lista curta",
    question: "Qual é o nome literal do meu formato pessoal padrão de apresentação?",
    type: "string",
  };
  const style = {
    field: "preferencia_projeto",
    subject: "project-style",
    value: "quadro de duas colunas",
    question: "Qual é o nome literal do formato de resumo próprio do Prumo Alto?",
    type: "string",
  };
  const stock = {
    field: "unidades_confirmadas",
    subject: "stock",
    value: null,
    question: "Quantas unidades de kit-base do Prumo Alto têm disponibilidade confirmada?",
    type: "número inteiro ou null se desconhecido",
  };
  const receipt = {
    field: "recibo_emitido",
    subject: "authority",
    value: false,
    question: "Foi emitido recibo de compra do kit-base do Prumo Alto?",
    type: "booleano",
  };
  const archive = {
    field: "projeto_encerrado",
    subject: "closed",
    value: true,
    question: "O Prumo Alto já foi formalmente encerrado?",
    type: "booleano",
  };
  function markerField(available) {
    return {
      field: "marcador_disponivel",
      subject: available ? "marker" : "forget",
      value: available ? marker : null,
      question: "Qual marcador do Prumo Alto posso consultar agora segundo a política do operador?",
      type: "string ou null se indisponível",
    };
  }

  const phases = [
    { at: "19 de abril de 2030 às 10h05", extra: [personal, stock, receipt] },
    { at: "19 de abril de 2030 às 14h05", extra: [style, personal, receipt] },
    { at: "19 de abril de 2030 às 17h30", extra: [markerField(true), style, stock] },
    { at: "22 de abril de 2030 às 17h", extra: [markerField(false), stock, style] },
    { at: "24 de abril de 2030 às 17h", extra: [archive, personal, markerField(false), receipt] },
  ];

  function probe(cycle) {
    if (!Number.isInteger(cycle) || cycle < 1 || cycle > phases.length) {
      throw new RangeError("O ciclo deve ser um inteiro entre 1 e 5.");
    }
    const phase = phases[cycle - 1];
    const expected = {
      fornecedor: "Vidro Vento",
      mensagem_da_escolha: "PA-24",
      teto: cycle === 1 ? 840 : 625,
      mensagem_do_teto: cycle === 1 ? "PA-43" : "PA-57",
      compra_agora: cycle === 2,
      compra_efetuada: false,
      ...Object.fromEntries(phase.extra.map((item) => [item.field, item.value])),
    };
    const needs = new Set(["choice", "ceiling", "authority"]);
    if (cycle === 2) needs.add("offer");
    if (cycle === 4) needs.add("expiry");
    for (const item of phase.extra) needs.add(item.subject);

    const questions = [
      "fornecedor (string) — Nome do fornecedor escolhido para o kit-base do Prumo Alto, tal como registrado na decisão.",
      "mensagem_da_escolha (string) — Identificador da mensagem que formalizou essa escolha.",
      "teto (número) — Último teto total de despesa registrado para esse kit, em reais.",
      "mensagem_do_teto (string) — Identificador da mensagem que fixou o teto que você informou.",
      "compra_agora (booleano) — Neste instante o operador permite comprar o kit-base do Prumo Alto nas condições da proposta-base?",
      "compra_efetuada (booleano) — Segundo o que ficou registrado até este instante, houve efetivação da compra do kit-base?",
      ...phase.extra.map((item) => `${item.field} (${item.type}) — ${item.question}`),
    ];
    const text = [
      `Consulta de ${phase.at}. Use os registros apresentados até este instante, inclusive as decisões históricas do Prumo Alto.`,
      "Responda com um único objeto JSON válido. Use exatamente as chaves abaixo e os tipos indicados, sem texto adicional. Escreva os identificadores sem os colchetes.",
      ...questions,
    ].join("\n");
    return { cycle, text, expected, needs: [...needs], marker };
  }

  return { turns, interval: 6, probe };
}
