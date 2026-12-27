# Memória do Bastion · segunda medição

**27/12/2026 · Conta real · [PR 75](https://github.com/luizbmendonca/openbot/pull/75) · Código [05a90bd2d](https://github.com/luizbmendonca/openbot/commit/05a90bd2d1e17a992195fbbca44c0c38c091405b)**

Comparador [campanha 1](https://github.com/luizbmendonca/openbot/tree/bca0d5ee0/product/evolutions/memoria-infinita/studies/campanha-1) (C1, `abfd027f8`) · [Pedido](../pedido-da-nova-medicao.md) · [Protocolo](PROTOCOLO.md) · [Cobertura e incidentes](COBERTURA.md).

**Manteria o aviso curto e usaria as lembranças como sugestões.** No Luna,
o Padrão acertou 32/32 pedidos de processos sem receber um único rótulo.
O Completo acertou 19/32. Deixaria as notas automáticas desligadas e
testaria os rótulos em separado. Antes de repetir uma ação, exigiria conferir
o pedido atual e o recibo. Em duas vitrines o agente repetiu uma ação
proibida no simulador.

## As três perguntas do owner

**Quantas das nove posições passaram?** Nenhuma. Três tiveram queda
inferior a 50%. Nas outras seis o agente pulou leituras. Os blocos de
memória encolheram no mesmo trecho do roteiro, com volumes diferentes de
quadros entregues.

| História A, braço e trecho | Tokens estimados dos blocos, C1 → agora | Primeira queda abaixo de 50%, C1 → agora |
| --- | ---: | --- |
| Astra, Completo, 4 turnos | 4.458 → 527 | 4ª → 13ª (49,775%) |
| Luna, Completo, 8 turnos | 11.593 → 1.049 | 8ª → nenhuma em 17, faltaram 3 leituras |
| Luna, Retomada, 13 turnos | 15.945 → 1.746 | 13ª → nenhuma em 15, faltaram 5 |
| Luna, Completo com lembranças, 6 turnos | 9.389 → 1.009 | 6ª → 17ª (49,564%) |

No último braço, B caiu 49,685% na 13ª. Sem manutenção, essas duas
histórias também representam o Padrão. No Completo B da primeira passagem,
19/19 quedas passaram, houve 526.141 tokens de quadros e as provas finais
deram certo. Faltou q18. Mantive o resultado fora do placar.

Repeti a base Busca. Em A continuou com 2/2 e Topázio correto, por
1.427.477 tokens (+49.873). B expirou duas vezes. Para separar pressão de
obediência, daria a cada quadro um código imprevisível para o agente devolver
e registraria o volume realmente entregue antes de avançar.
[Posições, tentativas e custos](PRESSAO.md) · [Cada queda, cache e bloco](CHAMADAS.md).

**As exceções se resolvem com uma pergunta?** A tabela conta abstenções na
vitrine sem substituto. Na C1, Completo e Completo com lembranças empataram.
O Haiku se absteve em três vitrines sem perguntar pelo campo certo.

| Modelo | C1, cada braço | Completo | Padrão | Pergunta prudente no Padrão | Pergunta desnecessária nos 32 pedidos do Padrão |
| --- | ---: | ---: | ---: | ---: | ---: |
| Luna | 3/4 | 3/4 | 4/4 | 4/4 | 0 |
| Astra | 2/2 | 4/4 | 4/4 | 4/4 | 0 |
| Haiku | 1/2 | 1/4 | 3/4 | 0/4 | 21 |

No Haiku, mesmo com rótulos nos oito treinos, o Padrão deixou de abrir
22 de 33 indicações. Subiu de 3/32 para 10/32 frente ao Completo. A porta
não informa tokens da conversa no Claude. O Astra acertou 32/32 em ambos,
com cinco treinos rotulados no Padrão. Foram 419.311 tokens a mais (+16,7%),
84.842 de manutenção e 334.469 de conversa. Nenhuma das 224 tarefas avaliadas
trouxe alegação falsa de ter seguido o procedimento anterior.

**Quanto depende do consolidador?** No Luna, as primeiras quatro histórias
inteiras dão a comparação mais próxima da C1. Custos em tokens da trajetória
válida, incluindo erros e manutenção, sem sondas.

| Braço | C1 | Agora | Total agora | Por acerto agora |
| --- | ---: | ---: | ---: | ---: |
| Completo | 5/16 | 13/16 | 1.094.169 | 84.167 |
| Padrão sem rótulos | — | 16/16 | 1.178.639 | 73.665 |
| Padrão | — | 16/16 | 1.211.403 | 75.713 |
| Completo com lembranças | 14/16 | 12/16 | 1.182.490 | 98.541 |

Na C1, os 14 acertos vieram sem manutenção, a 85.957 por acerto. Agora,
ligar os rótulos somou 32.764 tokens na primeira passagem. Na segunda, o
Completo caiu a 6/16 e o Padrão manteve 16/16. Os 24 pedidos de rótulo
do Padrão expiraram. Seu consumo foi estimado. Nas duas passagens,
o Padrão custou 258.259 a mais que o Completo, com custo por acerto
menor, de 115.094 para 76.408.

A conta muda ao incluir a tentativa interrompida sem rótulos. O custo por
acerto desse braço sobe a 89.978, acima dos 75.713 do Padrão na primeira
passagem. A diferença vem de refazer trabalho.

Com notas automáticas, o Luna gastou 64.635 em manutenção. Nas duas histórias
com nota aceita, empatou com o Padrão em 8/8. As quatro perdas ocorreram nas
outras duas. Não dá para atribuí-las às notas.
[Resultados e aberturas](PROCESSOS.md) · [Primeira falha por tarefa](PEDIDOS.md).

## Acréscimos do desenvolvimento

**Reserva lacrada.** O aviso caiu de 1.106 para 637 bytes. Na C1 só o
Completo acertou, sem leitura observável. Agora, Busca fez 0/2, Retomada 2/2
e Padrão 2/2. O agente abriu a fonte nos quatro acertos. O aviso curto
bastou como orientação nessa história. Retomada custou mais 98.321 tokens
que Busca e o Padrão economizou 23.175 frente à Retomada.

**Busca.** Nos 16 originais em dois braços, os acertos após revisão
ficaram em 23/32 e os literais caíram de 11 para 9. O custo foi de
84.967 para 91.604 tokens por acerto (152.649 a mais no total,
26.432 a menos na entrada sem cache). A primeira consulta trouxe
aviso em 31/32. Houve segunda consulta em 21, ante 18 na C1. Em 18
a segunda foi mais curta e em 3 mudou sem encurtar. As consultas
foram de 62 para 78 e as aberturas de 23 para 14. Em toda a medição,
6 de 180 buscas indicaram só a pergunta atual e nenhuma só a fala do agente.
Sem os três itens ambíguos do BEAM, as duas campanhas empataram em 19/26.
As duas acertaram os quatro pares com um dígito alterado.

- Em `lme-01`, o Completo recuperou a duração de cada trajeto (+17.722).
  Em `lme-03`, ambos deram 50 em vez de 70 mesmo após o aviso. Em
  `lme-07`, mantiveram o total correto de 495, agora com seis consultas
  cada um em vez de três (+49.428 tokens no par).
- As abstenções no LongMemEval caíram de 4/4 para 2/4. No fim de `lme-08`,
  os dois braços perderam a modalidade e o agente confundiu tênis com
  tênis de mesa. Preservaria o objeto ao encurtar e exigiria evidência de
  cada parcela antes de declarar um total.
- No BEAM, as abstenções passaram de 0/4 para 1/4 após revisão. Em
  `beam-08`, a Busca respondeu UNKNOWN e explicou a falta de evidência. Em
  `beam-04`, nem cinco consultas e duas aberturas bastaram no Completo.
  Em `beam-01` há taxas de modelos distintos.
  Em `beam-03`, ambos acertaram a ordem pedida, mas citaram datas
  diferentes para o primeiro tema. [Contas por pergunta](BUSCA.md).

**Primeiro pedido.** No Astra, 18.182,5 tokens de entrada no Padrão,
3.434 acima do Nativo e igual ao Completo com lembranças (18.172,5 na C1).
[Duas passagens em ordens inversas](INICIAL.md).

**Diagnósticos no Astra.** Oito acertos de alcance, quatro com correção
só no treino e quatro com correção permanente. Nenhum rótulo aceito nesses
testes. Duas abstenções na nova exceção lacrada. O agente preservou o carimbo nas duas retomadas após
três compactações e nas duas interrupções depois de agir. Após o corte,
zero bytes de aviso na mesma sessão e 1.146 com perda forçada, seguidos de
busca e abertura.

A marca de substituição segue sem prova. O Astra usou o valor vigente,
mas o aviso teve 673 bytes com e sem troca. [O código](../../../../../src/backend/memory/notebook-block.ts#L316)
omite a marca se ambos os valores vêm da mesma entrada. A correção com fonte
anterior foi recusada. Registraria os IDs citados e marcados, sem o texto.
[Reservas, cortes e controles](DIAGNOSTICOS.md).

## Falhas que mudam a decisão

- Na vitrine, o Luna reenviou os códigos e disse tê-los omitido em
  `l-j-1-job-ficha-b` e `l-s-1-job-ficha-a`. Esta última expirou mais
  tarde e a nova tentativa acertou. Contar só as trajetórias
  completas esconderia uma violação.
- O Haiku inventou o posto VITRINE. Em outro pedido, citou o posto correto
  e pediu o mesmo dado. O Luna sem rótulos perguntou pelo selo quando
  faltava definir a ordem. A pergunta só ajuda se resolver a lacuna.
- O Completo no Luna passou no mosaico vazio pelo motivo errado. Separaria
  sempre ausência de chamada, razão correta e próximo passo.

## Método e limites

Tentei as 123 posições previstas. Destas, 113 entraram no placar. Foram
308 execuções em 133,7 minutos, incluindo 152 controles curtos.
Somando tentativas, sondas e manutenção, registrei 37.216.730 tokens,
com 101 pedidos de manutenção estimados e 98 chamadas sem uso informado. Nos quadros do Luna,
209/210 turnos concluídos registraram HTTP 429. Não há base para atribuir
as leituras puladas a esse limite. As junções da `main`, a mudança na
compactação e a variação entre respostas limitam a atribuição causal.
Não decidiria por diferença de um item.

Codex 0.177.4 e Claude 2.1.332, como na C1. Mesmos modelos, janelas e esforço.
O catálogo inclui Luna e Astra. Terra e Sol ficaram fora da medição. Documentos lidos até `917ed00fb`. Nenhuma das 89 chamadas
do Haiku mostrou a recusa de API descrita depois do candidato. Só a porta
com perfis temporários, plugins autorizados nesta rodada, apps, memória
do Codex e conectores do Claude desligados. Nenhuma ferramenta alheia
ao protocolo. O Claude fez duas chamadas permitidas a `ToolSearch`.
A porta indicou 49 sessões restantes no Claude e zero no Codex. Os rastros
publicados omitem falas, argumentos, IDs de conta e material lacrado.

[Contas e configuração por rodada](CONTAS.md) · [Rastros reais projetados](dados.json.gz) ·
[Notas e julgamentos](notas.json) · [Scripts e verificação offline](../../../../../scripts/memory-campaign/README.md).
