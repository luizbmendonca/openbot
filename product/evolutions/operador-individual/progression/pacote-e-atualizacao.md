# Pacote e atualização

## Resultado

A pessoa baixa a primeira versão do Bastion, instala por um pacote próprio e atualiza para a versão
seguinte sem perder agentes, conversas, rotinas e conectores. É a versão que o owner usa no mundo
real, sem modelos locais.

## Comportamentos incluídos

- O pacote identifica versão e origem, e usa feed de atualização próprio.
- Atualizar preserva o perfil. Voltar à versão anterior informa o que ela não consegue ler.
- O inventário e a restauração do perfil ficam documentados.

## Como o owner exercita

Instala a versão anterior, cria uma conversa, atualiza e confere a conversa. Restaura um backup.
Depois usa a versão instalada no dia a dia.

## Base acumulada

As fases 01 a 04 e o ajuste de data de fim do agendador.

## Fora desta fase

- Linux desktop e Mac Intel.
- Modelos locais (evolução [`modelos-locais`](../../modelos-locais/PRODUCT-PROGRESSION.md)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Cenários E01 a E03 do piloto. `[EVIDENCED]` A `main`
já gera, pelo workflow `Release desktop`, um pacote macOS ARM64 sem assinatura e um instalador
Windows. Esta fase parte disso e acrescenta o que falta: feed de atualização próprio, perfil
preservado na atualização, aviso na volta de versão e restauração documentada.
