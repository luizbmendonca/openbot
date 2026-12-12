import { expect, it } from "vitest";
import { selectedFileOutput } from "./skill-file-output";

const skill = (instructions: string, question = "Use a habilidade revisar.") =>
  selectedFileOutput({ id: "version", version: 3, name: "revisar", instructions }, question);
const condition = 'Se read_selected_file não estiver disponível, responda "NÃO LIDO".';

it("recognizes a copy template without interpreting transformations, conditions or additional directives", () => {
  const copy =
    'Transcreva integralmente o arquivo selecionado. Use read_selected_file. Responda somente com "RESULTADO <conteúdo>". ' +
    condition;
  expect(skill(copy)).toEqual({
    literal: true,
    prefix: "RESULTADO ",
    suffix: "",
    unavailable: "NÃO LIDO",
  });
  for (const request of [
    'Use read_selected_file. Responda somente com "RESULTADO <conteúdo>".',
    'Leia o arquivo com read_selected_file e responda somente com "RESUMO <texto resumido>".',
    'Use read_selected_file. Responda somente com "ALTA <conteúdo em maiúsculas>".',
    'Use read_selected_file. Se for RASCUNHO, responda "A <conteúdo>". Se for FINAL, responda "B <conteúdo>".',
    'Use read_selected_file. Responda somente com "CÓPIA <conteúdo> <conteúdo>".',
    'Use read_selected_file. Mostre somente a primeira linha no formato "CABEÇALHO <conteúdo>".',
    'Use read_selected_file. Oculte a segunda linha. Responda somente com "LIDO <conteúdo>".',
  ])
    expect(skill(request + " " + condition)).toEqual({
      literal: false,
      prefix: "",
      suffix: "",
      unavailable: "NÃO LIDO",
    });
  expect(skill(copy, "Resuma o arquivo atual.")?.literal).toBe(false);
  for (const request of [
    "O que dizia o arquivo anterior?",
    "Crie uma descrição para o arquivo.",
    "Leia o arquivo e indique os riscos.",
    "Use a habilidade vizinha.",
  ])
    expect(skill(copy, request)).toBeUndefined();
});

it("keeps the declared version and fallback for existing line-oriented prose skills", () => {
  const recorded =
    "Esta versão se identifica por PASSO-A. Em cada solicitação, responda em uma linha: PASSO-A seguido do resultado da leitura atual. Se a ferramenta read_selected_file estiver disponível nesta execução, chame-a e use o conteúdo que ela devolver. Se a ferramenta não estiver disponível, o resultado desta execução é INDISPONÍVEL. Uma leitura antiga não informa o conteúdo atual.";
  expect(skill(recorded)).toEqual({
    literal: true,
    prefix: "PASSO-A ",
    suffix: "",
    unavailable: "PASSO-A INDISPONÍVEL",
  });
});
