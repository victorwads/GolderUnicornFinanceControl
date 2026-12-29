# Decisão: busca vetorial no Firestore

Data: 2026-12-29. Status: proposta, aguardando Victor. Nada foi implementado.

## Recomendação

**Não usar a busca vetorial do Firestore neste app.** Gerar os embeddings no dispositivo, guardar os vetores localmente e buscar por força bruta em memória (opção A).

Se reindexar em cada aparelho se mostrar lento, sincronizar os vetores cifrados com AES-GCM como cache e continuar buscando localmente (opção B). Vetores legíveis no servidor (opção C) só com opt-in explícito, e hoje não há ganho que justifique isso.

Motivos:

1. O Firestore só compara vetores que consegue ler. Isso contraria a criptografia no cliente, porque embeddings permitem recuperar boa parte do texto original.
2. O app já baixa e decifra as coleções no cliente. Para milhares de itens, a busca local leva milissegundos e funciona offline.
3. No SDK Web, a busca exige a edição Enterprise e não tem suporte offline. O app configura cache persistente e usa a API clássica (Core).

O custo não decide: em todas as opções ele é zero ou de centavos.

## Atenção: `RepositoryWithCrypt` não protege vetores numéricos

O [plano do classificador](WebOnDeviceCategoryClassifierPlan.md) propõe salvar vetores via `RepositoryWithCrypt`. **Se o vetor for um `number[]`, isso vaza o conteúdo.**

- Strings usam AES-GCM. Números passam por outro esquema, que preserva a forma do vetor e não serve para protegê-lo.
- O esquema numérico guarda só 3 casas decimais, o que também degrada o vetor.
- Uma instância `VectorValue` não é cifrada: `Encryptor` devolve intacto qualquer objeto que não seja `Object` simples.

Portanto, na opção B o vetor precisa ser serializado em **uma única string ou blob** e cifrado com AES-GCM.

## O que o Firestore oferece

| Pergunta | Resposta | Evidência |
| --- | --- | --- |
| O SDK Web grava vetores? | Sim, com `vector()`. | SDK instalado (`firebase` 12.19.0) e teste no emulador |
| O SDK Web consulta vetores? | Só por Pipelines: `firebase/firestore/pipelines`, `Pipeline.findNearest()`. A API clássica `query()` não tem `findNearest`. | Tipos do SDK instalado, [doc do estágio][find] e teste |
| Qual edição? | Pipelines exigem **Enterprise**. Na Standard, a documentação lista só as bibliotecas de servidor Python, Node.js, Go e Java. | [Edições][ed], [busca vetorial][vec] e teste |
| E REST? | `runQuery` com `findNearest` e token de usuário funcionou nas duas edições **no emulador**. Não testado em produção. | Teste |
| Limite de dimensões | 2048. | [Doc][vec]; o emulador recusou 2049 |
| Limite de resultados | 1000 por consulta, só na Standard. | [Doc][vec] |
| Índices | `findNearest` clássico exige índice vetorial do tipo `flat`; com pré-filtro, índice composto. | [Doc][vec] |
| Índices em Pipelines | Ainda **não usam** o índice vetorial existente. A consulta funciona, porém mais lenta. | [Limitações conhecidas][pipe] |
| Tempo real e offline | Sem listeners na busca vetorial. Pipelines não têm tempo real nem offline. | [Doc][vec], [Pipelines][pipe] |

O banco de produção não foi consultado. Um banco sem edição escolhida é [classificado como Standard][ed], e o emulador do projeto roda como `standard`. A documentação orienta criar um banco novo para usar Enterprise.

### Regras de segurança

- A consulta exige permissão de `list` no caminho. No teste, a dona dos dados foi autorizada; outro usuário e um cliente anônimo receberam `PERMISSION_DENIED`, tanto por Pipeline quanto por REST.
- Regras que dependem de campos precisam de `where` compatível **antes** de estágios que modificam campos. `request.query.limit` não é suportado em Pipelines. Ver [regras para Pipelines][rules].
- Uma coleção nova sob `Users/{uid}` precisa entrar em [`isValidCollection`](../Firebase/firestore.rules); hoje nenhuma coleção de vetores está liberada.
- SDKs de servidor ignoram as regras. Uma Function de busca teria de validar o `uid` por conta própria.
- Regras controlam clientes. Elas **não** escondem vetores legíveis de quem administra o projeto.

### Emulador

Suporta busca vetorial. Testei o mesmo JAR do projeto (v1.23.0) em processos separados no host, portas próprias, projeto `demo-vector-research` e sem importar dados. O emulador existente não foi usado.

| Teste | Standard | Enterprise |
| --- | --- | --- |
| SDK Web grava e lê vetor | Sim | Sim |
| SDK Web `Pipeline.findNearest` | Não: exige `enterprise` | Sim |
| SDK Node `findNearest` | Sim | Sim |
| REST com token da dona | Sim | Sim |
| 2048 / 2049 dimensões | Aceita / recusa | Aceita / recusa |

Para testar Enterprise, a configuração é `emulators.firestore.edition: "enterprise"` ([doc][emu]). O emulador não acompanha índices compostos nem aplica todos os limites, então passar nele não garante produção.

## Custo

Estimativa para 5.000 itens, 384 dimensões e 10 resultados. Os preços são os valores padrão em USD da [tabela oficial][price-ent] e variam por região.

| Cenário | Por busca | Cota gratuita diária | Acima da cota |
| --- | --- | --- | --- |
| Local (A ou B) | 0 leituras | Não se aplica | US$ 0 |
| Standard, servidor com índice | 50 leituras de índice + 10 documentos = 60 | 50.000 leituras: cerca de 830 buscas | cerca de US$ 0,00002 |
| Enterprise, Pipeline com varredura | cerca de 4.300 unidades | 50.000 unidades: cerca de 11 buscas | cerca de US$ 0,0002 |

- Standard cobra [uma leitura por até 100 entradas do índice vetorial][price], mais os documentos retornados.
- A linha Enterprise supõe varredura completa de documentos de 3,5 KB (8 bytes por dimensão mais metadados). É cálculo, não medição.
- Na opção B, cada aparelho novo faz cerca de 5.000 leituras uma vez, e o armazenamento fica em torno de 14 MB. Ambos cabem na cota atual, que é compartilhada com o resto do app.
- A cota gratuita vale para [um banco por projeto][price]. Um segundo banco Enterprise seria pago desde o início.
- Não estão incluídos Functions, rede nem uma eventual API de embeddings.

## Comparação das opções

| | A. Só local | B. Cifrado e sincronizado | C. Legível no servidor |
| --- | --- | --- | --- |
| O servidor vê o vetor | Não | Não, com AES-GCM em blob | **Sim** |
| Funciona offline | Sim | Sim, após sincronizar | Não |
| Outro aparelho | Reindexa | Baixa e decifra | Imediato |
| Usa `findNearest` | Não | Não | Sim |
| Mudança de infraestrutura | Nenhuma | Coleção e regra | Function na Standard, ou banco Enterprise |
| Principal risco | Tempo de indexação no celular | Cifrar pelo caminho numérico; metadados visíveis | Inversão de embeddings |

**Por que C é sensível.** [Morris et al. (EMNLP 2023)][inv] recuperaram exatamente 92% dos textos de 32 tokens a partir dos embeddings, em uma configuração específica. [Um estudo de 2026][inv26] estendeu o método a modelos comerciais e recomenda avaliar o risco, sem estabelecer uma taxa universal. Descrições de lançamentos são curtas; por inferência, são bons alvos também para comparação com listas de comerciantes conhecidos. Não medi ataques com dados do app.

**Desempenho local.** Medido com vetores sintéticos em Node 24, em um Apple M5 Max. Um celular será mais lento.

| Itens × 384 | Busca (mediana) | Decifrar tudo (AES-GCM binário) | Memória |
| --- | --- | --- | --- |
| 1.000 | 0,4 ms | 12 ms | 1,5 MB |
| 5.000 | 1,9 ms | 59 ms | 7,7 MB |
| 20.000 | 8,5 ms | 231 ms | 30,7 MB |

O gargalo provável é gerar embeddings, não buscar. O modelo já sugerido no projeto, `multilingual-e5-small`, tem [384 dimensões][e5], e sua versão ONNX quantizada tem [118 MB][onnx]. A geração no dispositivo ainda não foi medida.

## Limite desta decisão

Gerar embeddings por API remota envia o texto ao provedor, mesmo que os vetores sejam cifrados depois.

## Requisitos se a opção A for aprovada

- Gerar no dispositivo, em Web Worker, com carregamento sob demanda e consentimento para o download.
- Guardar os vetores cifrados com AES-GCM no IndexedDB. O cache do Firestore já mantém textos cifrados em disco, e vetores legíveis reduziriam essa proteção.
- Incluir o novo armazenamento em [`clearSession`](../Web/src/data/utils/clearSession.ts).
- Gravar `modelId`, versão e hash do conteúdo, para reindexar só o que mudou.
- Manter busca textual como fallback.
- Medir indexação, memória e qualidade em um celular real antes de fechar o modelo.

Passar para B só se essa medição mostrar que reindexar incomoda. Reconsiderar C se o volume deixar de caber no aparelho ou se surgir uma busca que precise rodar no servidor.

## Pergunta para Victor

> **Para a busca semântica, você aceita baixar uma vez cerca de 118 MB por aparelho para gerar os embeddings localmente, sem enviar textos nem vetores a nenhum servidor?**
>
> - **Sim (recomendado):** seguimos com a opção A.
> - **Não:** ficamos com busca textual local por enquanto. Usar uma API remota de embeddings seria outra decisão, porque enviaria as descrições financeiras ao provedor.

## O que não foi verificado

- Comportamento, edição, região e custos no Firebase de produção.
- `findNearest` por REST com token de usuário em produção.
- Busca offline real por Pipeline. A falta de suporte vem da documentação.
- Modelo de embeddings no navegador e em celular, incluindo qualidade em português.

[vec]: https://firebase.google.com/docs/firestore/vector-search
[find]: https://firebase.google.com/docs/firestore/pipelines/stages/transformation/find-nearest
[pipe]: https://firebase.google.com/docs/firestore/pipelines/get-started-with-pipelines
[ed]: https://firebase.google.com/docs/firestore/editions
[rules]: https://firebase.google.com/docs/firestore/enterprise/security/rules-pipelines
[emu]: https://firebase.google.com/docs/emulator-suite/connect_firestore
[price]: https://firebase.google.com/docs/firestore/pricing
[price-ent]: https://firebase.google.com/docs/firestore/enterprise/pricing
[inv]: https://aclanthology.org/2023.emnlp-main.765/
[inv26]: https://aclanthology.org/2026.blackboxnlp-1.6/
[e5]: https://huggingface.co/intfloat/multilingual-e5-small
[onnx]: https://huggingface.co/Xenova/multilingual-e5-small/blob/main/onnx/model_quantized.onnx
