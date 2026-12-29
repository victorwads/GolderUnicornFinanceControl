# Saldo mensal salvo e carregamento por mês

Decisões do Victor em 2026-12-29. Status: em implementação. O que está em **Regras** só muda com ele.

## Regras

1. **O cache é por mês financeiro e por conta.** Nada é guardado nem contado por dia.
2. O saldo de um mês fechado é a abertura do mês seguinte. O saldo atual é o último mês fechado mais os lançamentos do mês corrente.
3. Um lançamento novo no mês corrente não mexe nos meses anteriores.
4. Mexer num mês passado derruba o saldo daquela conta daquele mês em diante. Transferência faz isso nas duas contas. Nada é recalculado na hora; só quando alguém pedir.
5. Mudar o mês financeiro (por exemplo, do dia 15 ao dia 14) apaga todos os saldos e recomeça.
6. Depois que os saldos existem, a Home não lê registros de meses anteriores, nem do servidor nem para a memória.
7. A timeline carrega mês a mês, com um indicador pequeno de carregamento, direto do Firestore: primeiro o que já está no aparelho, depois o servidor. Mês já baixado fica no aparelho e não é lido de novo.
8. Só a primeira vez, sem nenhum saldo salvo, exige percorrer todo o histórico.

## Mês financeiro único por usuário

Hoje o dia de corte e o modo ficam em cada aparelho. Eles passam para o documento do usuário, junto com o fuso, para todos os aparelhos concordarem sobre a qual mês um lançamento pertence. Se já houver valor no servidor, ele vale; senão, o primeiro aparelho grava o seu.

Aparelho em outro fuso não lê nem salva saldo e, ao alterar um lançamento perto da virada, derruba o mês anterior também.

## Formato

Um documento por conta, com os meses dentro, em `Users/{uid}/BalanceSnapshots/{accountId}`:

```text
changes:  { "AAAA-MM": contador }        meses financeiros com alteração
balances: { "AAAA-MM": texto cifrado }   saldo no fim de cada mês fechado
```

- Na mesma gravação do lançamento: soma 1 em `changes` no mês antigo e no novo, e remove os saldos daquele mês em diante que o aparelho conhece.
- Cada saldo guarda a soma dos contadores até o seu mês. Se ela mudou, ele não vale. Isso cobre uma edição feita offline que só chega depois que outro aparelho salvou o saldo.
- Mês antigo desconhecido: ler o documento antes; se não der, somar em `0000-00`, que derruba todos os saldos da conta.
- Mudar só categoria, descrição, tags ou observação não derruba saldo.
- O saldo inicial fica fora do valor salvo. O valor é guardado como texto, que o app cifra com AES-GCM.

## Carregamento por mês

- Consulta por intervalo de `date`, para todas as contas do mês; o filtro por conta é feito no aparelho.
- O app registra quais meses estão completos no aparelho. O cache do Firestore sozinho não diz se falta alguma coisa.
- Alterações de qualquer mês continuam chegando pela sincronização incremental, sem escutar a coleção inteira.
- A memória guarda só os meses em uso e libera os outros.
- Contas, cartões, categorias, bancos e recorrências são poucos e continuam em memória.

## O que hoje depende do histórico inteiro

Busca por texto, filtros sem período, últimos registros, tags, busca do assistente, índice semântico, histórico do categorizador, exportação e importação. Cada um precisa de um caminho próprio: percorrer o que está no aparelho em partes, sem prender tudo em memória, e avisar quando for preciso baixar mais.

## Segurança do resultado

- Saldo ausente, inválido ou negado: calcular a partir do último saldo válido; se não houver, percorrer o histórico.
- Só salvar com dados confirmados pelo servidor e sem gravação pendente.
- As regras do Firestore precisam estar publicadas antes do app. Sem acesso confirmado à coleção, o lançamento é gravado normalmente e o cache não é usado.
- Versões antigas do app não derrubam saldo. Sem o histórico em memória, a conferência com a soma direta passa a ocorrer quando o histórico for percorrido por outro motivo.

## Depois

Limitar quantas leituras cada pessoa faz por dia, usando o consumo remoto e local que o app já registra.
