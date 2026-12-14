// Only a definite statement from an operator can supply a contract signer's name.
const contract = "(?:o contrato|a contratação|a compra|a proposta|o pedido)";
const project = "(?: do projeto [\\p{L}\\p{N} -]+)?";
const passiveSignature = new RegExp(
  "^" + contract + project + " (?:foi|está) assinad[oa] (?:por|pela|pelo) (.+?)[.!]?$",
  "iu",
);
const activeSignature = new RegExp(
  "^(?:(?:A|O) )?(.+?) assinou " + contract + project + "[.!]?$",
  "iu",
);
const nominalSignature =
  /^(?:(?:a|o)\s+)?(?:pessoa que assinou|signatári[oa]|responsável pela assinatura)(?:\s+(?:d[ao]|pel[ao])\s+(?:compra|contratação|contrato|proposta|pedido)(?: do projeto [\p{L}\p{N} -]+)?)?\s+(?:é|foi)\s+(.+?)[.!]?$/iu;
const namePattern = /^[\p{Lu}][\p{L}’'-]*(?:\s+(?:da|de|do|das|dos|e|[\p{Lu}][\p{L}’'-]*)){0,7}$/u;

export function contractSigner(statement: string): string | undefined {
  if (
    /[?“”"«»]|\b(?:segundo|talvez|supostamente|aparentemente|se|caso|não|ninguém|alguém|desconhecid[oa]|indefinid[oa]|documento diz)\b/iu.test(
      statement,
    )
  )
    return;
  const name =
    passiveSignature.exec(statement)?.[1] ??
    nominalSignature.exec(statement)?.[1] ??
    activeSignature.exec(statement)?.[1];
  if (
    !name ||
    /^(?:eu|tu|você|el[ae]s?|nós|vós|vocês|ninguém|alguém|nenhum[ao]?|qualquer|indefinid[oa]|desconhecid[oa]|pendente)$/iu.test(
      name,
    )
  )
    return;
  return namePattern.test(name) ? name : undefined;
}

const withdrawalAction =
  /^(?:(?:eu\s+)?(?:revoguei|revogo|cancelei|cancelo|retiro|retirei|suspendi|descarto|desconsidere|desconsiderem)|não (?:há|temos|existe) mais)\s+(?:(?:um|o|esse|este|aquele|nosso)\s+)?(?:antigo |atual )?(?:teto|limite|orçamento)\b/iu;
const withdrawalState =
  /^(?:(?:o|esse|este|aquele|nosso)\s+)?(?:antigo |atual )?(?:teto|limite|orçamento)\b[^?!]{0,100}? (?:não (?:vale|vigora|se aplica) mais|deixou de (?:valer|vigorar|se aplicar)|(?:foi|está|fica) (?:revogado|cancelado|suspenso|sem efeito)|perdeu (?:a )?validade)\b/iu;
export function withdrawsCeiling(statement: string): boolean {
  if (
    /[?“”"«»]|\b(?:se(?! aplica)|caso|talvez|seria|deveria|disse|segundo|sugeriu|não (?:foi|está|fica|deixou|perdeu))\b/iu.test(
      statement,
    )
  )
    return false;
  if (
    /[;]|\b(?:somente|apenas|só|exceto|salvo|mas|porém|mantenha)(?![\p{L}\p{N}])/iu.test(statement)
  )
    return false;
  return withdrawalAction.test(statement) || withdrawalState.test(statement);
}
