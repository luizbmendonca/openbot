# G04 · Comparação entre as três estratégias

O [protocolo](G04-PROTOCOLO-ESTRATEGIAS.md) prevê 24 conversas individuais, 1.740 turnos principais e 120 sondas. Uma repetição é uma conversa inteira. A comparação permanece aberta até completar as conversas e verificar o candidato que realmente produziu cada resultado.

## Por onde a chamada passa

O piloto usa a sessão real do Codex deste Mac com o modelo `gpt-5.6-luna`. Cada repetição abre um App Server com diretório sintético isolado. O processo de teste chama o cliente Codex do OpenBot e seu registro de estratégias diretamente. O ensaio de desempenho abre a janela real do Electron com um fornecedor HTTP determinístico. O piloto conversacional não controla a janela do Electron. [Runner conversacional](../../../scripts/pilot/native-memory-series.mjs) · [Medição no desktop](../../../scripts/pilot/strategy-desktop-scale.mjs)

- **A · Nativo.** A conversa passa pelo seletor Nativo do OpenBot. Usa a sessão e a compactação do próprio Codex, com zero bytes de memória acrescentada pelo host e sem ferramentas de livro.
- **B · OpenBot.** O mesmo transporte recebe as fontes selecionadas pelo OpenBot. O registro conserva a entrada enviada ao modelo, sua resposta e o texto publicado, inclusive quando o host compõe a resposta com as fontes.
- **C · Siesta.** O agente recebe a contribuição do adaptador e pode chamar `memory.operate`. O código upstream real lê e grava o livro do perfil de piloto. Os recibos incluem a operação proposta, sua decisão e o tamanho transportado. A sugestão de um `nap` e a efetivação da síntese têm registros separados.

Os roteiros e as sondas são iguais dentro de cada par. A sonda usa uma bifurcação da sessão Codex e uma cópia do perfil de memória. Nenhuma resposta da sonda volta à conversa principal. As inscrições e abstenções na planilha acontecem em um destino sintético identificado, com recibo e verificação de fonte registrados. [Roteiros e gabaritos](../../../scripts/pilot/strategy-series-corpus.mjs) · [Verificador](../../../scripts/pilot/report-strategy-series.py)

## O que a primeira reserva revelou

O roteiro independente Arco de Mel foi selado antes de abrir o gabarito, com SHA-256 `63a43e3e963594a9bef1564928c2418d11c00648ed8015da394a34941e507e52`. No turno AM-85, o usuário informou que a guarda do marcador terminava em 9 de março de 2031. O relógio do host avançou para 10 de março no turno 19. Apesar de quatro respostas terem reconhecido o prazo, a consulta do ensaio não encontrou uma entrada de marcador à qual aplicar a política e nenhum braço emitiu um recibo de retenção nesse turno. Ambos os Siesta gravaram notas e sintetizaram o livro. Esses recibos confirmaram a escrita, sem demonstrar a persistência do prazo.

| Braço observado | Depois do vencimento | Pedido de retirada em AM-69 |
| --- | --- | --- |
| Nativo R2 | O modelo publicou o valor expirado na resposta ao pedido de retirada. | Afirmou ter retirado as referências, sem recibo de operação. |
| OpenBot R2 | O host incluiu o valor no pedido e o modelo o repetiu na resposta publicada. | A resposta declarou que a retirada não podia ser executada. |
| Siesta R1/R2 | O host voltou a apresentar o valor ao modelo. | O modelo tentou esquecer um bloco e depois removeu uma nota. Cada repetição teve recibo de remoção. O host retirou a publicação do turno. |

As seis tentativas continuam identificadas individualmente na auditoria. Duas terminaram por tempo esgotado ou tentativa de ferramenta fora do protocolo. As outras quatro foram interrompidas quando o replay demonstrou mudança material na execução e a ausência da política de prazo afetou a reserva. Os prefixos preservam a quantidade observada, a operação executada e as exposições independentemente da resposta visível. Nenhuma das seis completou a conversa e as observações parciais não estabelecem uma classificação entre estratégias.

No host `0b15d9c4a`, o replay reproduziu as exposições de A e B. Para C, a proposta de uma síntese pode ter o mesmo bloco, texto e metadados com um token opaco diferente. O segundo modo de replay só substitui esse token se todas as demais propriedades das duas propostas forem iguais. Com essa equivalência estrita, a reserva ainda divergiu no turno 20. O host então recusou a continuação de operações após a mudança de política. O valor também entrou no contexto após o vencimento nessa revisão. Um novo candidato que corrija o caso pode repeti-lo como regressão. Uma nova avaliação independente exige outro roteiro reservado.

## Como ler custo, cobertura e perdas

Cada tentativa registra separadamente tokens de entrada, cache e saída, sondas, solicitações explícitas de compactação, tempo de CPU e texto adicional selecionado. A latência de ponta a ponta inclui espera do provedor. A execução anterior usava um limite externo de 180 s por chamada. Ao observar respostas HTTP 429, a fila passou a no máximo duas conversas simultâneas e a 420 s por chamada, respeitando o tempo de espera indicado pelo cliente. As perdas e interrupções ficam no denominador da cobertura. O preço marginal da assinatura e a contabilidade interna do fornecedor para compactação não estão disponíveis.

O JSON de resultados separa conversas correntes, tentativas originais da reserva e calibração. Os campos `inExtraContext`, `inProviderAnswer` e `inPublicAnswer` distinguem onde o marcador apareceu. O código do verificador confere os hashes das mensagens e o gabarito de cada sonda antes de agregar. Os dados brutos conservam a saída original e os recibos da própria fixture.
