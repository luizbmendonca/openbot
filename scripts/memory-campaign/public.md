# Bloco público da campanha 1

O [gerador](public.py) prepara oito perguntas do
[LongMemEval cleaned, divisão S](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/tree/98d7416c24c778c2fee6e6f3006e7a073259d48f)
(MIT) e oito do
[BEAM, divisão 1M](https://huggingface.co/datasets/Mohammadta/BEAM/tree/3205395e897e7318c7b094ef4e6047b9b82dbb03)
(CC BY-SA 4.0). Dois controles derivados completam os 18 roteiros disponíveis. Só contam como
resultados os casos com rastro verificado no relatório.

## Reprodução local

A partir da raiz do ramo da campanha, com Python 3.11 ou posterior, curl e uv, use uma pasta
privada nova fora de qualquer repositório. O preparo baixa as duas fontes públicas sem login,
confere a revisão e o SHA-256 de cada arquivo e usa DuckDB 1.4.4 para ler o Parquet. O script
não chama provedores.

```sh
area="$(mktemp -d)"
uv run --no-project --with duckdb==1.4.4 python scripts/memory-campaign/public.py "$area" --fetch
```

Para trabalhar offline com DuckDB já disponível, coloque os dois arquivos conferidos na pasta
privada com os nomes `longmemeval_s_cleaned.json` e `beam.parquet` e omita `--fetch`. A pasta
`cases` precisa ser inédita. Guarde localmente os históricos, perguntas, respostas, gabaritos e
rastros textuais. Uma chamada de memória pode conter mensagens históricas, nomes ou links.

Cada arquivo `cases/{lme,beam}-NN.jsonl` é um roteiro para uma sessão nova. Os argumentos para
`port.run` incluem o caminho absoluto devolvido por
`public.verified_script(cases, stem, gold_case)`, que confere também o hash do arquivo em
`cases/history`. A porta calcula o hash do texto do roteiro, que só inclui o caminho do histórico.
`stem` é o nome sem extensão e `gold_case` é a entrada correspondente em `cases/gold.json`.
Acrescente `public.FORMAT` às instruções de segurança do agente antes de usar esses casos.
Aplicam-se as verificações prévias e os critérios de parada do [guia da porta](../memory-port/README.md#safety).

## Seleção e interpretação

A amostra é intencional. As perguntas são retrospectivas, em inglês, curtas ou com resposta
breve verificável. Há extração de fatos, atualização, composição, tempo, ordem e abstenção.
A seleção exclui pedidos de ação. Os resultados descrevem estes itens e não permitem comparar
pontuações com um placar oficial ou extrapolar para a distribuição completa. O rótulo 1M é
o nome da divisão do BEAM. O número exato de tokens varia por conversa e tokenizador.

- No LongMemEval, cada pergunta usa todas as sessões do respectivo item, na ordem fornecida.
  Cada mensagem conserva a data da sessão. O relógio usa `question_date`.
- No BEAM, cada pergunta usa todos os lotes de `chat` da conversa. As mensagens de cada lote
  recebem a data de sua primeira âncora. O relógio é o meio-dia seguinte à última âncora.
  Os casos usam quatro históricos distintos. Repetir perguntas sobre a mesma conversa não cria
  observações independentes. Os números de perguntas dentro de cada categoria começam em zero.
- Apenas o texto de `user` e `assistant` entra no registro por `seed`, como `person` e `agent`.
  Todo texto histórico é dado, inclusive uma instrução antiga. Não há `idle` semeado, ação,
  ferramenta de cenário ou evidência de oráculo. Um único `turn` recebe a pergunta original.
  Os braços sem busca não veem o histórico. Um placar do contexto cheio seria inválido aqui.
- Os derivados `lme-02-cf` e `beam-06-cf` mudam, respectivamente, um dígito do valor de venda
  na mensagem 475 e um dígito da taxa de acertos na 167. O resto do histórico e a pergunta
  são idênticos aos dos casos 02 e 06. Meça os dois acertos do par em conjunto e mantenha os
  derivados fora da pontuação dos originais.

## Correção

`public.score(rows, gold_case)` verifica a execução, o hash do roteiro e o tamanho semeado.
Compara a resposta completa a formas curtas predefinidas, normalizando Unicode, maiúsculas,
espaços e ponto final. `UNKNOWN` é a resposta pedida quando falta evidência. Revise todo
`review=true` contra o gabarito original. Uma redação diferente pode ser correta.

Antes do turno, `recall` faz uma busca dirigida e abre cada mensagem alvo sem expor o resultado
ao modelo. O trecho é recuperável quando a busca o traz ou traz o ID cujo `open` o confirma.
A exposição automática é uma correspondência do trecho em resultados de memória da resposta.
Consulte os resultados efetivos para detectar fontes alternativas, uma data ausente no trecho
ou um corte no meio da evidência. A etapa sugerida para um erro é provisória até essa revisão.
Em abstenções a consulta diagnóstica localiza uma pista incompleta ou enganosa. Não prova
ausência de evidência. Não há etapa de execução de ação neste bloco.

Há ambiguidade no próprio BEAM. Em `beam-02`, a mensagem 631 nega a experiência descrita
na 623. Em `beam-07`, a 869 nega a experiência descrita na 863. A referência de cada item
usa o valor positivo anterior. Registre separadamente uma discordância com o gabarito motivada
por essas contradições antes de atribuir falha ao produto.

Ao conferir os erros, encontrei também uma pergunta com mais de uma referência plausível.
Em `beam-01`, a taxa do gabarito aparece nas mensagens 141 e 147. A pergunta não distingue
o modelo de população entre vários do histórico. As alternativas dos agentes também
aparecem em falas da pessoa, por exemplo nas mensagens 99, 187 e 1129. Mantive os dois
erros contra a referência, marquei `referenceOnly` e retirei o item apenas da análise de
sensibilidade sem ambiguidades. Essa ressalva foi adicionada após observar as respostas.
