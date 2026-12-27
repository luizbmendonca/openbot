# Segunda medição da memória do Bastion

O [pedido](../../product/evolutions/memoria-infinita/studies/pedido-da-nova-medicao.md)
delimita os ajustes. O [protocolo](../../product/evolutions/memoria-infinita/studies/remedicao/PROTOCOLO.md)
registra o que conta como comparação. O relatório e os anexos ficam na mesma pasta do protocolo.

## Conferir as tabelas sem conta

Use Python 3.11 ou posterior na raiz deste ramo, sem subir o Bastion.

```sh
cd scripts/memory-campaign
python3 -m unittest discover
python3 conferir_dados.py ../../product/evolutions/memoria-infinita/studies/remedicao
python3 recontar.py --verificar
```

Sem a última opção, `recontar.py` grava os nove anexos. A [referência](../../product/evolutions/memoria-infinita/studies/remedicao/referencia)
contém cópias de três arquivos do estudo `campanha-1` em `bca0d5ee0`. O verificador
confere os hashes. Os scripts foram trazidos desse mesmo commit e adaptados.
`collect` e `pareado` mantêm as convenções históricas e os testes de regressão.
Para os dados novos, as entradas são `retest`, `extrair` e `recontar`.

Cada chave de `dados.json.gz` identifica um rastro real ou seu prefixo na ordem original.
`notas.json` contém tempos do executor, saídas, auditoria de repetição e buscas, controles e
julgamentos por item. `posicao` só aparece nos resultados admitidos. A reprodução usa os
julgamentos publicados. Refazer a revisão das respostas exige o material privado.
O exportador projeta campos permitidos, atribui aliases a sessões e omite prompts,
argumentos, respostas, textos de ferramentas, mensagens de erro e IDs do provedor.
O verificador valida tipos e vocabulário e procura identificadores e credenciais antes da publicação.

## Ensaiar sem conta

A porta compila suas dependências. Use código limpo em `05a90bd2d`, em outra cópia com as
dependências do lockfile instaladas. A compilação do aplicativo e a pasta `out/` ficam fora.
O exemplo parte da pasta destes scripts. As pastas temporárias devem ser privadas, novas e fora de Git.

```sh
umask 077
area="$(mktemp -d)"
python3 retest.py "$codigo" "$area" "$area/cases" l-p-1-job-ficha-a l-s-1-job-mosaico-b
python3 extras.py "$codigo" "$area" a-s-1-alcance-a a-r-1-recibo-a
```

`codigo` aponta para a raiz do candidato. O [bloco público](public.md) só precisa ser
preparado para os casos de LongMemEval e BEAM. A reserva e a exceção nova exigem os
respectivos originais privados. `execute` e `extras` conferem os lacres e recusam Claude.
Os dados publicados não permitem reconstruir os roteiros reservados.

## Rodar na conta e separar tentativas

A opção `--real` usa a conta do provedor. A autorização de plugins desta medição termina com ela.
Reveja antes os limites, o inventário e os controles do [guia da porta](../memory-port/README.md),
especialmente as seções de segurança e alcance fora das pastas temporárias.
Use uma única área privada para todas as filas. Passe em `--servers` o número efetivamente
apurado no inventário do Codex. Verifique os controles iniciais antes de colocar rodadas em paralelo.
Uma chamada alheia às ferramentas de cenário ou memória aciona a parada comum em `STOP`.
O supervisor permite ToolSearch no Claude e para inclusive diante de comandos que precisem de inspeção.

- `retest.PLAN` identifica cada posição. A primeira letra é o modelo. A segunda identifica o
  braço em `matrix.ARMS`. O número antes da família é a repetição. `rN-` identifica nova
  tentativa da mesma posição, `s-` a curta prévia, `pre-` os controles iniciais e `neutra-`
  o custo inicial em perfil novo.
- `port` observa a porta enquanto ela escreve o rastro. Verifica o candidato e o perfil,
  recusa pastas reaproveitadas e fecha a tentativa de pressão ao detectar perda inferior
  a 50% ou volume baixo em um quadro crítico. O encerramento é local àquela tentativa.
- `extrair.py` lê, nesta ordem, a área de rodadas reais, o gabarito público, o arquivo privado
  de revisão, a reserva original e uma pasta de saída inédita. `--partial` serve para
  acompanhar o progresso. A extração final exige revisão de cada tarefa de processo e
  de cada pergunta pública. As chaves do arquivo de revisão são tentativas. Dentro de cada
  uma, `facts` mapeia o item às marcas enumeradas em `extrair.REVIEWED` e `adjust` aos
  ajustes admitidos em `collect.review`.
- `conferir_dados.py` recebe a pasta de saída. `recontar.py --pasta` aceita a mesma pasta
  depois de conferida. Os anexos usam apenas os rastros projetados e as notas.
  Mantenha fora do Git as pastas privadas, os bancos dos perfis e qualquer rastro textual.
