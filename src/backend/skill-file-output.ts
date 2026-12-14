import type { SkillVersion } from "../shared/operator-tools";

export interface FileSkillOutput {
  literal: boolean;
  prefix: string;
  suffix: string;
  unavailable: string;
}

function normalized(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

// Match a request for the selected file itself. Additional questions, transformations,
// other files and historical references keep the ordinary conversation path.
function requestsFile(skill: SkillVersion, query: string) {
  let request = normalized(query)
    .replace(/\s*\/no_think\s*$/u, "")
    .trim();
  const format =
    /[.!?]\s*(?:responda (?:somente )?no formato da habilidade|use the skill(?:'s)? format)\.?$/u;
  request = request
    .replace(format, "")
    .replace(/[.?!]+$/u, "")
    .trim();
  const invoke =
    /^(?:use|aplique|execute) (?:a |the )?(?:habilidade(?: ativa)?|(?:active |current )?skill)\b\s*/u.exec(
      request,
    );
  if (invoke) {
    let rest = request.slice(invoke[0].length);
    const name = normalized(skill.name);
    if (rest === name || rest.startsWith(name + " ")) rest = rest.slice(name.length).trim();
    if (!rest) return "skill";
    const purpose = /^(?:para |to )/u.exec(rest);
    if (!purpose) return false;
    request = rest.slice(purpose[0].length);
  }
  if (
    /^(?:(?:por favor|please),?\s+)?(?:(?:confira|conferir|leia|ler|mostre|mostrar|copie|copiar|transcreva|transcrever|retorne|retornar|qual (?:e )?)\s+(?:(?:agora|apenas|somente|literalmente|exatamente)\s+)*(?:(?:o )?conteudo (?:d[oe] |do meu )?)?(?:o |meu )?arquivo(?: (?:atual|selecionado|compartilhado|agora|literalmente))*|(?:read|check|copy|show|return|quote|transcribe) (?:only )?(?:the )?(?:(?:current|selected|shared) )*(?:file(?: contents?)?|contents? of the (?:selected |current )?file)(?: (?:now|verbatim))?)$/u.test(
      request,
    )
  )
    return "literal";
  if (
    /^(?:resuma|resumir|analise|analisar|summari[sz]e|analy[sz]e)\s+(?:o |the )?(?:arquivo (?:atual|selecionado)|(?:current|selected) file)$/u.test(
      request,
    )
  )
    return "transform";
  return false;
}

// Recognize only a copy operation, its availability branches and output formatting.
// Any extra instruction (for example "omit the second line") keeps model processing.
function onlyCopyInstructions(instructions: string) {
  const clauses = normalized(instructions.replace(/["“][^"”\n]*["”]/gu, '"literal"'))
    .split(/[.!?;]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const permitted = [
    /^(?:(?:transcreva|copie) (?:integralmente o arquivo|todo o conteudo do arquivo) (?:atual|selecionado)|(?:copy|return) the (?:selected|current) file verbatim)$/u,
    /^(?:(?:confira|leia) (?:somente |apenas )?o arquivo (?:atual|selecionado)|(?:read|check) (?:only )?the (?:current|selected) file|(?:use|utilize) read_selected_file)$/u,
    /^(?:se (?:a ferramenta )?read_selected_file (?:fizer parte das ferramentas desta chamada|estiver disponivel(?: nesta execucao)?), (?:execute-a e |chame-a e )?)?(?:responda|retorne|devolva) (?:somente |apenas )?(?:com )?"literal"(?:, substituindo todo o campo entre sinais angulares)?$/u,
    /^(?:if (?:the )?read_selected_file (?:tool )?is available, (?:call it and )?)?(?:return|reply with|output) (?:only |exactly )?"literal"$/u,
    /^(?:se (?:a ferramenta |read_selected_file )?nao estiver disponivel|if (?:the tool|read_selected_file) is (?:unavailable|not available)), (?:a linha de saida (?:completa e literal )?e|responda(?: com)?|(?:return|output)(?: exactly)?|reply with) "literal"$/u,
    /^(?:use a linha completa|leituras anteriores nao comprovam o conteudo atual|uma leitura antiga nao informa o conteudo atual)$/u,
    // Versioned prose skills may supply the same two lines without quotes.
    /^esta versao se identifica por [\p{L}\p{N} _-]{1,80}$/u,
    /^em cada solicitacao, responda em uma linha: [\p{L}\p{N} _-]{1,80} seguid[oa] do resultado da leitura atual$/u,
    /^se a ferramenta read_selected_file estiver disponivel nesta execucao, chame-a e use o conteudo que ela devolver$/u,
    /^se a ferramenta nao estiver disponivel, o resultado desta execucao e [\p{L}\p{N}_-]+$/u,
  ];
  return clauses.every((clause) => permitted.some((rule) => rule.test(clause)));
}

export function selectedFileOutput(
  skill: SkillVersion,
  query: string,
): FileSkillOutput | undefined {
  const request = requestsFile(skill, query);
  if (!request) return;
  const instructions = skill.instructions;
  if (
    !/\bread_selected_file\b|\b(?:read|ler|leia|confira) (?:the |o |somente o )?(?:selected |current )?(?:file|arquivo)\b/iu.test(
      instructions,
    )
  )
    return;

  // Only explicit, single-slot copy templates are safe to render without the model.
  // Other skills keep their transformations, but they still need an authorized read this turn.
  const quoted = [...instructions.matchAll(/["“]([^"”\n]{1,512})["”]/gu)].map((m) => m[1]);
  const templates = quoted.filter((line) => line.includes("<") || line.includes(">"));
  const condition =
    /(?:\bn[aã]o (?:estiver |est[aá] |for )?dispon[ií]vel|\b(?:is (?:not available|unavailable)|isn't available|is absent))\b([^.!?\n]{0,180})/iu.exec(
      instructions,
    )?.[1];
  const unavailableLine = condition?.match(/["“]([^"”\n]{1,256})["”]/u)?.[1];
  const label = `${skill.name} (v${skill.version})`;
  const guarded = {
    literal: false,
    prefix: "",
    suffix: "",
    unavailable: unavailableLine ?? `${label} — Leitura atual indisponível.`,
  };
  if (request === "transform" || !onlyCopyInstructions(instructions)) return guarded;
  const literal = templates.length === 1 && /^([^<>]*)<([^<>]+)>([^<>]*)$/u.exec(templates[0]);
  const slot =
    /^(?:(?:conteudo|texto|bytes)(?: (?:do arquivo(?: atual| selecionado)?|(?:lido|devolvido|retornado)s?(?: nesta execucao)?))?|(?:raw |verbatim |selected )?(?:file )?(?:content|contents|text|bytes)(?: (?:returned|read)(?: (?:by the tool|this turn))?)?)$/u;
  const verbatim =
    /(?:\b(?:devolvid[oa]s?|lidos?|retornad[oa]s?) nesta execucao\b|\b(?:raw|verbatim)\b|\b(?:returned|read) (?:by the tool|this turn)\b)/u;
  const wholeFile =
    /(?:transcreva|copie) (?:integralmente o arquivo|todo o conteudo do arquivo) (?:atual|selecionado)|(?:copy|return) the (?:selected|current) file verbatim/u;
  if (
    literal &&
    slot.test(normalized(literal[2])) &&
    (verbatim.test(normalized(literal[2])) || wholeFile.test(normalized(instructions))) &&
    unavailableLine &&
    !/[<>]/u.test(unavailableLine)
  ) {
    return { literal: true, prefix: literal[1], suffix: literal[3], unavailable: unavailableLine };
  }
  // Older skills may specify a prefix followed by the read result and a single-token fallback.
  const prefix =
    /(?:em uma linha|one line)\s*:\s*([^:.;\n]{1,80}?)\s+(?:seguid[oa] (?:d[oa]|pelo)|followed by)\s+(?:resultado da leitura (?:atual|desta execu[çc][ãa]o)|the result of the current read)[.!]/iu.exec(
      instructions,
    )?.[1];
  const missing = condition?.match(
    /(?:resultado(?: desta execu[çc][ãa]o)? [ée]|result is)\s+([^\s"',.;!?]+)/iu,
  )?.[1];
  if (!templates.length && prefix && missing)
    return { literal: true, prefix: `${prefix} `, suffix: "", unavailable: `${prefix} ${missing}` };
  return guarded;
}
