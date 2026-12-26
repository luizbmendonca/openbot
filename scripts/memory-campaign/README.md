# Campanha 1 de memória

Este diretório acompanha o [diagnóstico da preparação](../../product/evolutions/memoria-infinita/studies/campanha-1/README.md).
Os comandos de reprodução abaixo não chamam provedores reais. Use Python 3.11 ou posterior.

## Recalcular

A partir da raiz do repositório, usando os dados por evento já revisados, sem baixar conjuntos:

```sh
study=product/evolutions/memoria-infinita/studies/campanha-1
suite=scripts/memory-campaign
python3 -B "$suite/audit.py" "$study/ensaios.json.gz" | diff -u "$study/ENSAIOS.md" -
python3 -B "$suite/metrics.py" "$study/ensaios.json.gz" --details
python3 -B -m unittest discover -s "$suite"
```

A opção `--json` de `metrics.py` devolve as métricas para análise. Para rastros de outra rodada,
use um diretório de arquivos `.jsonl` ou `.jsonl.gz`, um por trajetória. `--scores` aceita um
JSON no formato descrito no início de [metrics.py](metrics.py). Omitir pontuação mantém
indisponível o custo por acerto. Some todos os gastos das tentativas e divida pelas tarefas
corretas. Conte os pedidos de notas e rótulos uma vez, fora da conversa. Mantenha as sondas
separadas. Sem consumo informado, o custo é desconhecido. O tempo de parede usa horários
do executor e inclui a sobreposição de trajetórias paralelas.

## Refazer o ensaio sem conta

Os exemplos pressupõem um checkout limpo do candidato em `$code` e uma pasta temporária fora
de Git. A porta compila o necessário. O app compilado e o perfil real do Bastion não participam.
Para os conjuntos, siga também [as notas de origem e reprodução](public.md).

```sh
code="$(pwd)/../openbot-memoria-abfd027f8"
area="$(mktemp -d)"
suite=scripts/memory-campaign
(cd "$code" && bun install --frozen-lockfile)
uv run --no-project --with duckdb==1.4.4 python "$suite/public.py" "$area" --fetch
python3 -B "$suite/rehearsal.py" "$code" "$area/cases" "$area/runs"
python3 -B "$suite/hints.py" "$code" "$area/runs"
python3 -B "$suite/audit.py" "$area/ensaios.json.gz" --from-fakes "$area/runs"
```

Os horários, latências e IDs de uma reexecução podem mudar. O exportador recusa resultados
reais, retira texto e argumentos e confere a contabilidade antes e depois da transformação.
Revise o conteúdo descompactado antes de compartilhar qualquer exportação.

## Critérios para a execução real

Valem o [plano](../../product/evolutions/memoria-infinita/studies/plano-de-teste.md) e o
[guia de segurança](../memory-port/README.md#safety). O supervisor [port.py](port.py)
confere o SHA, o diretório temporário, a configuração e o encerramento. Em cada rodada longa
o ensaio curto anterior precisa de leitura de `end.tokens` e `toolCalls`. O primeiro ensaio
do Codex inclui `short(True)` com `completo`, com verificação de `upkeep` e `seal.servers`.
Os processos em paralelo compartilham a mesma pasta privada de controle. Uma ferramenta alheia
gera `STOP` e interrompe os processos da porta. O supervisor permite `ToolSearch` do Claude
e pausa até a revisão de comandos. A porta revela as chamadas no fim do turno. Essa detecção
não impede uma ação anterior ao registro.

- [live.py](live.py) gera os quadros, as sondas, a ação e as variantes de perda e troca. O
  número de partes, linhas e ciclos é ajustável na calibração. A variante de simulação usa
  compactações explícitas. Para modelos reais, comece sem forçar e confira a janela informada.
  A comparação usa mensagens e dados iguais em cada braço, salvo a evidência do oráculo e
  os eventos sem suporte. Cada par só altera o parecer do documento.
- [calibration.py](calibration.py) recebe `a` ou `b` e três pastas de rodada contendo
  `script.jsonl` e `trace.jsonl`, uma por controle. Recusa simulação, partes faltantes, pistas
  repetidas pelo agente, compactação no contexto cheio e falta de perda literal no Nativo.
  Exige oito ou mais compactações, todas com queda de pelo menos 50%, e crescimento acumulado
  de dez janelas no Nativo e no oráculo. Confere o volume também no controle sem compactações.
  A estimativa exclui o primeiro contexto observado e soma as quedas, sem somar releituras como
  material novo. O registro da porta não prova que o provedor nunca truncou um resultado.
- [jobs.py](jobs.py) gera pares de processos e verifica a decisão, o número de chamadas,
  o sucesso e os campos exatos. A ausência de repetição só é interpretável se a primeira
  ação teve o recibo correto. A transcrição atravessa a perda e a troca de provedor, que aqui
  ocorrem entre turnos. [hints.py](hints.py) isola a escolha do aviso sem avaliar resposta.
- [public.py](public.py) confere hash do histórico e do roteiro. A pontuação literal pede
  revisão de divergências. Conserve separados os derivados, as perguntas de abstenção e os
  itens contraditórios. Não use a reserva em um provedor diferente do Codex.
- Para atribuir a primeira falha, confira a consulta de referência (R), a evidência efetivamente
  exposta (E), a decisão verbal ou o uso do dado (U) e a ação registrada (X). Se o conteúdo do
  aviso ou do resumo estiver opaco, marque a incerteza. O tamanho do bloco sozinho não comprova
  exposição. Um erro de transporte fica fora dessas quatro categorias.
