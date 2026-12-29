# Cache mensal de saldo por conta

Pedido do Victor em 2026-12-29, revisado com as críticas dos agentes `sync` e `finance`. Status: em implementação.

## Regra

- O saldo de um mês fechado não muda, a não ser que alguém altere um lançamento. Por isso ele fica salvo e serve de abertura para o mês seguinte.
- Alterar um lançamento derruba os saldos daquela conta, do mês afetado em diante. Transferência faz isso nas duas contas.
- Nada é recalculado na gravação. O cálculo acontece quando uma tela pede o saldo, conta a conta, a partir do último saldo válido.
- O mês corrente não é salvo: é o último saldo fechado mais os lançamentos do mês.

## Formato

Um documento por conta, com os meses dentro, em `Users/{uid}/BalanceSnapshots/{accountId}`:

```text
changes:  { "AAAA-MM-DD": contador }     dias (UTC) com lançamento alterado
balances: { "AAAA-MM": texto cifrado }   saldos dos meses fechados
```

Um documento por mês exigiria até 120 exclusões para editar um lançamento de dez anos atrás. Assim é uma escrita por conta.

## Invalidação

- Vai no mesmo lote atômico da mudança. Usamos `writeBatch` porque transações do Firestore não funcionam sem internet.
- Soma 1 em `changes` no dia (UTC) da data antiga e da nova, nas contas antiga e nova, e remove os saldos que este aparelho sabe que foram afetados.
- **A garantia é o contador, não a remoção.** Cada saldo guarda a soma dos contadores até o dia em que seu período termina, inclusive. Se a soma mudou, o saldo não vale. Uma edição offline que chega semanas depois também o derruba.
- Data ou conta antiga desconhecida: ler o documento antes. Se não for possível, somar em `0000-00-00`, que derruba todos os saldos da conta.
- O contador é por dia, e não por mês, porque o período pode terminar no meio de um mês UTC (dia de corte, ou o fuso do Brasil). Por mês, cada lançamento novo derrubaria o último saldo fechado.
- Um lote que altere mais de 100 dias da mesma conta, como uma importação, soma uma vez em `0000-00-00`. Assim fica longe do limite de transformações por documento do Firestore.
- Mudar só categoria, descrição, tags ou observação não derruba saldo.
- Os dias alterados e as contagens ficam legíveis no servidor; valores e saldos, não.
- A regra fica no repositório e cobre criar, editar, excluir, restaurar, pagar, transferir, importar, restaurar backup, fatura paga e assistente.
- O saldo inicial fica fora do valor salvo; mudá-lo não derruba nada.

## Quando salvar

1. Ler o contador da conta no servidor.
2. Confirmar que lançamentos e faturas vieram do servidor depois disso, sem gravação pendente.
3. Calcular e salvar com a soma dos contadores lida no passo 1.

Sem internet ou sem essa confirmação, o saldo é calculado em memória e não é salvo.

Cada saldo guarda também o fim do período, o dia de corte, o modo, o fuso e a versão do cálculo, porque o corte é configurado por aparelho. Se algo diferir, ele é ignorado. O valor é guardado em milésimos inteiros, sem o saldo inicial, como **texto**, que o app cifra com AES-GCM.

## Publicação

- As regras do Firestore precisam estar no ar antes: a invalidação vai no mesmo lote, então uma recusa derrubaria o próprio lançamento.
- Proteção no app: só incluir a invalidação depois de confirmar, por uma leitura, que a coleção está liberada. Sem isso, não ler nem salvar saldos.
- Versões antigas do app não avisam alterações. Enquanto o histórico estiver em memória, o app confere o saldo salvo com a soma direta e, se divergir, derruba os saldos da conta.

## Fases

1. **Agora:** salvar, invalidar e conferir com a soma direta. O histórico continua em memória, então o ganho de velocidade ainda é pequeno.
2. **Depois:** abrir a Home só com os saldos salvos e os lançamentos do período aberto, carregando o histórico em seguida. Exige medir no navegador e garantir que nenhuma versão antiga esteja gravando.
