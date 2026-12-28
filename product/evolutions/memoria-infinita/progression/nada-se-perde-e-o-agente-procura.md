# Nada se perde e o agente procura

## Resultado

A pessoa pergunta por qualquer coisa antiga da conversa, inclusive o que uma ferramenta devolveu,
e o agente encontra e responde literal, com a data e a origem, mesmo depois de a compactação ter
apagado aquilo do contexto do modelo.

## Comportamentos incluídos

- O Bastion guarda no computador, sem teto, cada mensagem, resposta, chamada de ferramenta e
  resultado de ferramenta da conversa de cada agente. O que hoje é cortado em 2.000 mensagens ou
  4 milhões de caracteres deixa de ser cortado.
- O histórico que já existe é levado para o registro novo na primeira abertura, sem perda. A
  conversa na tela continua igual.
- O agente ganha três ferramentas de memória, em Codex, Claude, Copilot e nos agentes ACP: buscar
  no histórico, abrir um trecho com os vizinhos e ver a linha do tempo de um período. Ele decide
  quando usar e pode reformular a busca.
- A busca acha o texto sem depender de acentos nem de maiúsculas, e aceita período e tipo (o que a
  pessoa disse, o que o agente respondeu, o que uma ferramenta devolveu).
- A resposta que vem da memória diz quando aquilo aconteceu e de onde veio. Quando a busca não acha,
  o agente tenta outra, mais curta ou com outras palavras, antes de dizer que não achou. Antes de
  somar ou concluir, confere que achou tudo.
- A conversa mostra quando o agente consultou a memória.
- O agente sabe a data e a hora locais em cada turno.
- Cada agente procura só na própria conversa. Auxiliares de pesquisa delegada e etapas de workflow
  não recebem as ferramentas de memória.
- Compactação, troca de sessão e troca de provedor ficam marcadas no registro, com a hora.
- Apagar um agente apaga o registro dele. A exportação de diagnóstico continua sem dados privados.
- Se o registro falhar, o turno segue como hoje e o Bastion avisa. A memória nunca impede uma
  resposta.

## Como o owner exercita

Pede ao agente para ler um documento ou uma página que traga um número difícil de adivinhar, como
um protocolo. Continua trabalhando até a conversa compactar. Pergunta "qual era o protocolo daquele
documento?". O agente consulta a memória e responde o número exato, com a data e a origem. Pergunta
"o que eu te pedi anteontem?" e recebe a linha do tempo. Reinicia o app e repete com outro detalhe.
Pergunta "que dia é hoje?" e o agente acerta. Troca de Codex para Claude e a busca continua
funcionando sobre a mesma conversa.

## Base acumulada

A `main` de 19/12/2026: conversa de agente nos quatro provedores, compactação do provedor,
transcrição literal na troca de provedor e ferramentas próprias do Bastion.

## Fora desta fase

- Aviso de retomada, caderno, "lembre disso", compromissos com data e consolidador (fase 02).
- Lembranças de processos (fase 03).
- Ver, corrigir e apagar itens da memória pela tela (fase 04).
- Episódios, custo plano e investigador auxiliar (fase 05).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" itens 1 e 2 e "Regras que não
mudam" 1 e 8 · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Registro", "Busca pelo
agente", "Relógio" e "Como cada provedor entra".

Acompanha esta fase, como trabalho de desenvolvimento e não como comportamento do produto, a porta
de teste que o Codex usa nas campanhas. Ver "Porta de teste" na direção técnica e
[studies/plano-de-teste.md](../studies/plano-de-teste.md).
