# Cache mensal de saldo por conta

Pedido do Victor em 2026-12-29. Status: em implementação.

## Regra

- O saldo de um mês fechado não muda, a não ser que alguém altere um lançamento. Por isso ele fica salvo e serve de abertura para o mês seguinte.
- Chave: conta e mês financeiro. Coleção: `Users/{uid}/BalanceSnapshots/{accountId}_{AAAA-MM}`.
- Alterar um lançamento **exclui** os saldos daquela conta, do mês afetado em diante. Transferência faz isso nas duas contas.
- Nada é recalculado na gravação. O cálculo acontece quando uma tela pede o saldo, conta a conta, a partir do último saldo salvo.
- O mês corrente não é salvo: é o saldo do último mês fechado mais os lançamentos do mês.

## Invalidação

- A exclusão dos saldos vai **no mesmo lote atômico** da mudança do lançamento. Usamos `writeBatch`, e não `runTransaction`, porque transações do Firestore não funcionam sem internet.
- Mês afetado é o menor entre a data antiga e a nova. Se a conta mudou, vale para a antiga e a nova.
- Contam: criar, editar, excluir, restaurar, pagar ou desfazer pagamento, transferir, importar, restaurar backup, fatura paga e gravações do assistente. Por isso a regra fica no repositório, e não em cada tela.
- Os ids são previsíveis, então excluímos do mês afetado até o último mês fechado sem precisar ler antes. Assim, saldos que este aparelho não conhece também são excluídos.
- Mudar o saldo inicial não invalida: ele fica fora do valor salvo e é somado na leitura.

## Proteção contra saldo velho

Sem isto, um aparelho desatualizado poderia calcular com dados antigos e salvar depois que outro já invalidou.

1. Cada conta tem um contador, incrementado no mesmo lote que invalida.
2. Quem calcula lê o contador no servidor, sincroniza os lançamentos e calcula.
3. A gravação do saldo usa `runTransaction` e só acontece se o contador não mudou.
4. Sem internet, ou com gravações pendentes, o saldo é calculado em memória e não é salvo.

## Conteúdo

- Total acumulado em milésimos inteiros, sem o saldo inicial, salvo como **texto**, que o app cifra com AES-GCM.
- Configuração do mês financeiro (dia de corte e modo) e versão do cálculo. Se algo diferir, o saldo é ignorado e refeito.

## Limites

- Versões antigas do Web e os apps Android e iOS alteram lançamentos sem invalidar. Enquanto todos os lançamentos estiverem carregados, o app confere o saldo salvo com a soma direta, descarta o que divergir e registra o caso.
- A coleção precisa entrar em `Firebase/firestore.rules`, e as regras precisam ser publicadas antes do app. Se a leitura ou a gravação do cache falhar, o app calcula normalmente.
- O ganho maior vem quando a Home puder abrir só com os saldos salvos e os lançamentos do mês, sem carregar todo o histórico.
