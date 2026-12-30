# Decisões sobre carga de dados

Definições do Victor em 29/12/2026. Valem para código novo; o que mudar isto precisa da decisão dele.

## Princípios

- No uso normal, o servidor é acessado para **gravar**. A leitura confia no cache local do Firestore.
- Ler do servidor só o que nunca esteve neste aparelho, e o que os listeners avisarem.
- Cada tela carrega só o que mostra.
- Tudo o que acessa dados é *repository*. Todo cálculo que usa repositories é *service*, dentro de `Services`.
- Saldo é *service*. O *repository* é o do **cache de saldo**; use esse termo em nomes novos.
- Dois aparelhos mexendo **ao mesmo tempo** é raro, e o usuário se vira. Sai o código que só protege esse caso, ou que confere de novo o que o Firestore ou o cache já garantem: conferência com o servidor, nova tentativa de confirmação, estados "conferindo" e "desatualizado".
- Ficam só estas garantias: nenhum lançamento perdido, nenhuma soma de dados incompletos salva, nada de um usuário para outro, e o descarte do cache de saldo quando um lançamento muda.
- Só existe o app web: Android e iOS nunca foram publicados e serão refeitos do zero. Nada no código existe por causa deles.
- O índice do cache local do Firestore fica ligado.

## Saldo

- Todo mês tem saldo salvo, **inclusive o atual**. Mudar um lançamento descarta aquele mês e os seguintes.
- O cache é simples: um documento por conta com `balances: { "AAAA-MM": texto cifrado }`, sem contadores nem documento geral. A **mesma gravação** do lançamento apaga o saldo daquele mês em diante.
- Só se salva quando: nada mudou neste aparelho desde o começo da soma; todos os meses somados já foram baixados; o servidor respondeu nesta sessão; nenhuma gravação espera envio; o usuário e o mês financeiro são os mesmos do começo.
- Depois de mostrar o saldo, a tela baixa o mês atual por trás. Assim, um lançamento feito sem internet pode ser somado e o saldo não some da Home.
- Cada mês parte do anterior e só recalcula o que falta. Pode ser laço ou recursão.
- **Sem buracos:** todo cálculo salva cada mês, do ponto de partida até o mês pedido, também quando percorre o histórico inteiro. Nunca existe o saldo de setembro sem o de agosto. Meses que ainda não começaram não são salvos.
- Cada saldo salvo guarda quando foi calculado (`calculatedAt`). É só informação: não decide a validade, e os saldos antigos sem ela continuam valendo.
- Com o saldo do mês salvo no aparelho, a tela não espera nem escuta lançamentos: o aviso de mudança vem do cache de saldo.
- Recalcular é somar de novo os lançamentos do mês, nunca somar ou subtrair do valor antigo.
- Não há conferência ao abrir o app. Se dois aparelhos gravarem ao mesmo tempo, o saldo pode ficar errado até o próximo lançamento, e isso é aceito.
- Só há sinal de carregamento quando ainda não existe um saldo para mostrar.

## Como o aparelho sabe o que mudou

- Toda gravação leva a hora do servidor em `_updatedAt`. Cada aparelho guarda, por coleção, a mais nova que o servidor lhe mandou e pergunta só pelo que veio depois.
- Limite aceito: duas gravações quase juntas podem ficar visíveis fora de ordem. A que ficou para trás não aparece no outro aparelho até ser editada.
- "Apagar tudo" deixa em cada coleção um documento apagado, `_wiped`, que avisa os outros aparelhos.
- Android e iOS nunca foram publicados e não são considerados.
- As regras do Firestore precisam estar publicadas antes do app: sem `BalanceCache`, a gravação de um lançamento é recusada.

## Faturas

- Fatura **fechada ou paga**: o total é o informado, que vem do registro da fatura.
- Fatura **aberta**: o total das compras do mês vem do cache (`BalanceCache/card_{cartão}`, por mês de fatura, cifrado e com a data do cálculo), somado ao que o registro anterior deixou. Sem total no cache, o mês é somado uma vez e guardado, nas mesmas condições do cache de saldo.
- A mesma gravação de uma compra apaga o total do mês dela; mudar de fatura ou de cartão apaga os dois.
- Abrir uma fatura consulta só os lançamentos daquele mês.

## Busca por significado

- Os vetores não precisam ser criptografados. A opção é experimental, e a tela de configuração deve avisar.

## Em aberto: memória e descriptografia

O `WithRepo` nasceu para esperar o repositório baixar e descriptografar **todos** os registros e guardá-los em memória. Isso não escala para dezenas de milhares.

Ideias a discutir, sem implementar agora:

- Pedir e descriptografar por período, mantendo em memória só o que foi pedido.
- Descriptografar só na saída do repositório, a caminho do serviço ou da tela, sem guardar nada em memória.
- O `WithRepo` continuar como a forma de a tela declarar do que precisa, sem implicar baixar tudo.
