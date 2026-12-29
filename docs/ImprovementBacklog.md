# Backlog de melhorias

Levantamento de todas as ideias e funcionalidades planejadas nos documentos do repositório, comparadas com o código da árvore de trabalho (commit `7c7e348` mais as mudanças ainda não commitadas).

Como ler:

- Caminhos de código são relativos a `Web/src/`, exceto os que começam por `Backend/`, `Firebase/`, `Importer/`, `Web/`, `docs/` ou `.github/`.
- **[Victor]** marca o que depende de decisão de produto. As perguntas estão em [Decisões pendentes](#decisões-pendentes).
- **[protótipo]** marca o que exige mudança em `visual/`, cópia sincronizada de um repositório que não está disponível nesta máquina.
- **Reproduzido** significa que o comportamento foi executado. O restante vem de leitura do código, sem teste no navegador.

## Prioridades

### 1. Corrigir os dados antes de criar recursos novos

Previsão, resumo do mês e respostas do assistente dependem destes números.

| # | Problema | Evidência | Valor | Risco da correção |
| --- | --- | --- | --- | --- |
| 1 | O saldo ignora todos os lançamentos do primeiro mês com registros. **Reproduzido** com repositórios simulados: esperado 130, obtido 30. | `data/service/BalanceService.ts:110` | Alto | Médio: os saldos exibidos vão mudar |
| 2 | Datas de lançamentos e transferências caem no dia anterior no fuso do Brasil. **Reproduzida** a conversão. Cada edição salva recua mais um dia. | `pages/accounts/AddAccountTransaction.model.tsx:131`, `pages/transactions/CreateTransfer.model.tsx:97` | Alto | Baixo no código; os registros já gravados precisam de decisão **[Victor]** |
| 3 | A transferência criada pela tela não deve salvar: os dois registros têm id vazio e o Firestore recusa `doc(ref, "")`. **Reproduzida** a recusa, não a tela. | `pages/transactions/CreateTransfer.model.tsx:104`, `data/models/AccountRegistry/TransferRegistry.ts:41`, `data/repositories/BaseRepository.ts:224` | Alto | Baixo |
| 4 | O formulário de recorrência é simulado: não salva, usa contas fixas e abre sempre "Netflix" na edição. | `pages/transactions/CreateRecurrent.model.tsx:10`, `:59`, `:82` | Alto | Baixo |
| 5 | Compra parcelada vira um único lançamento com o valor total. | `pages/credit-cards/AddCreditCardTransaction.model.tsx:168` | Alto | Médio: exige definir o modelo de parcela |
| 6 | Nenhum código calcula ou grava a fatura a partir das compras. O total mostrado é o valor importado, ou zero. Também não há como pagar a fatura, e o atalho "Pagar" abre uma rota inexistente. | `data/repositories/CreditCardsInvoicesRepository.ts:60`, `pages/transactions/InvoicesList.model.tsx:165`, `visual/components/QuickActions.tsx:36` | Alto | Alto: altera o saldo **[Victor]** |
| 7 | Compra de cartão criada pelo assistente em novembro ou dezembro pode ir para o mês 13 ou 14. **Reproduzido** com uma cópia da função. A importação OFX usa outra regra de fechamento. | `data/models/AccountRegistry/CreditCardRegistry.ts:26`, `pages/core/TimelineImport.model.tsx:81` | Alto | Baixo; a regra única depende do Victor **[Victor]** |
| 8 | Nenhuma tela exclui lançamento, conta, cartão, categoria ou recorrência. Só o assistente exclui. | `features/assistant/tools/AssistantToolsBase.ts:158` é o caminho de exclusão individual | Alto | Baixo **[protótipo]** |
| 9 | O backup sai em ZIP, mas a importação só aceita JSON solto e recusa coleções com mais de 500 documentos. | `features/settings/settingsActions.ts:65`, `:207`, `:232`, `visual/layouts/privacy/Privacy.tsx:246` | Alto | Baixo |

### 2. Tornar o assistente confiável

| # | Item | Evidência | Depende de | Risco |
| --- | --- | --- | --- | --- |
| 10 | Impedir envios indesejados por voz: editar o texto apenas reinicia a contagem; os modos manuais enviam ao parar; em "segurar", tirar o mouse do botão já envia o rascunho. | `features/assistant/AIChatboxMicrophone.model.ts:37`, `:87`, `:94`, `visual/layouts/assistant/AIChatbox.tsx:167` | Decisão sobre o modo manual **[Victor]** | Baixo |
| 11 | Mostrar ao usuário quando o limite mensal foi atingido. Hoje a execução para e o resultado é descartado. | `features/assistant/AssistantController.ts:156`, `features/assistant/AssistantContext.tsx:85` | Nada | Baixo |
| 12 | Responder "quanto gastei?": a busca devolve até 5 itens por semelhança de texto. Não há filtro por período nem soma. | `features/assistant/tools/AssistantToolsBase.ts:14`, `:263` | Itens 1, 2, 6 e 7 | Médio |
| 13 | Definir quando confirmar. As ferramentas gravam e excluem sem confirmação garantida pelo código. | `features/assistant/tools/AssistantToolsBase.ts:107`, `:152` | **[Victor]** | Médio |
| 14 | Falar as respostas em voz alta. As opções existem, mas `speak` só é chamado no botão de teste. | `pages/settings/Settings.model.tsx:126` | **[Victor]** | Baixo |
| 15 | Usar o resumo das conversas. Ele é gravado, mas nunca lido, embora o prompt diga que será contexto da próxima conversa. | `features/assistant/AssistantController.ts:205`, `:276` | Regra de corte do histórico | Médio |

### 3. Entregar valor novo

| # | Item | Por que nesta ordem | Depende de |
| --- | --- | --- | --- |
| 16 | Saldo previsto, com recorrências e contas a pagar | Principal ideia do README ainda ausente | Itens 1, 4, 5 e 6 |
| 17 | Revisão de lançamentos sem categoria, um por um | A importação OFX entra sem categoria; dá para começar com regras e histórico | Nada |
| 18 | Sugestão de categoria no formulário | Reaproveita o motor do item 17; o modelo local pode vir depois | Item 17 **[Victor]** |
| 19 | Resumo do mês e comparação com o mês anterior | Serve ao painel e ao assistente | Itens 1, 6 e 12 |
| 20 | Duplicar lançamento e modelos de gasto rápido | Reduz digitação com pouco risco | Item 2 **[protótipo]** |
| 21 | Filtros salvos e filtro padrão | Os filtros já vivem na URL, o que facilita salvá-los | **[protótipo]** |

### 4. Manter em paralelo

- Cobrir saldo, datas, faturas e importação com testes ao corrigir o grupo 1. Não há testes de `BalanceService`, `TimelineService` ou das telas em `pages/`.
- Apagar telas antigas sem uso: 11 das telas legadas conferidas não têm nenhum import.
- Atualizar os documentos listados em [Documentos que contradizem o código](#documentos-que-contradizem-o-código).

## Decisões pendentes

1. **Confirmação do assistente:** confirmar sempre, só em exclusões e valores altos, ou nunca? O documento de voz pede confirmação sempre; o código grava direto.
2. **Modo manual:** ao parar de falar, deve enviar ou esperar revisão? Hoje envia; o documento pede revisão.
3. **Modo Live:** "Live + segurar" ainda é desejado? Hoje Live ignora a escolha do microfone.
4. **Voz:** quando responder em voz alta (sempre, só a perguntas feitas por voz, nunca)?
5. **Fatura:** o total deve ser calculado das compras ou continuar gravado? Qual dia de fechamento vale para a compra feita no próprio dia?
6. **Datas já gravadas:** corrigir registros antigos deslocados ou só os novos? Não há marca que diferencie os dois casos.
7. **Custo de IA:** R$ 5 por mês continua valendo? O código da chave no OpenRouter não define renovação mensal (`Backend/src/routes/openrouter.ts:41`).
8. **Planos:** a tela promete limites, tokens por plano e chave própria que não existem. Implementar, mudar o texto ou esconder? O onboarding do assistente leva o usuário a essa tela.
9. **Categorizador:** vale o download de um modelo local, ou regras e histórico bastam para a primeira versão?
10. **Compras de mercado:** retomar ou remover? O microfone está comentado e o menu não leva à tela.
11. **Fora do foco Web:** objetivos, pessoas, viagem, compartilhamento, wearable e app móvel continuam no plano? Compartilhar contas exige redesenhar as chaves de criptografia.
12. **"Transferências de Categorias (Pago)":** o README não explica o que é.

## Status das ideias

Feito: funciona no fluxo descrito. Parcial: existe, mas falta parte relevante. Ausente: não há implementação. Obsoleto: outra solução substituiu a ideia.

### Produto financeiro (`README.md`)

| Ideia | Status | Evidência e o que falta |
| --- | --- | --- |
| Aviso ao criar conta nova por engano | Ausente | O login não distingue conta nova: `pages/auth/LoginScreen.model.tsx:25` |
| Onboarding | Parcial | Conversa guiada em `features/assistant/AssistantOnboarding.prompt.ts:30`. Não abre sozinha, e as telas de tema, voz e modo não têm uso |
| Cards do painel | Parcial | Contas e faturas em `pages/core/Home.model.tsx:121`. O seletor de mês da fatura é fixo em 2024 e não faz nada: `visual/layouts/core/Home.tsx:43`, `:131` |
| Saldos por filtro | Parcial | Só contas marcadas para o total: `data/service/BalanceService.ts:69` |
| Lançamentos em conta | Parcial | Cria e edita em `pages/accounts/AddAccountTransaction.model.tsx:139`, com erro de data e sem exclusão |
| Despesas fixas e periódicas | Parcial | Só mensais (`data/models/AccountRegistry/RecurrentTransaction.ts:5`). O assistente cria; a tela não salva; nada vira lançamento |
| Faturas pagas e futuras ligadas à conta | Parcial | Exibição em `data/service/TimelineService.ts:72`. Sem cálculo nem pagamento |
| Saldo por registros efetivados | Parcial | Usa só os pagos (`data/service/BalanceService.ts:92`), mas perde o primeiro mês |
| Saldo previsto no fim do mês ou em uma data | Ausente | O saldo considera só pagos e fecha o mês inteiro: `data/service/BalanceService.ts:31` |
| Soma de itens | Parcial | `pages/core/Timeline.model.tsx:314`. Transferências e lançamentos não pagos também entram em receitas e despesas |
| Categorizar lançamentos | Feito | `pages/accounts/AddAccountTransaction.model.tsx:134` |
| Ver só efetivadas, só previstas ou tudo | Parcial | O serviço aceita `paid` (`data/service/TimelineService.ts:53`), mas a tela não oferece a opção |
| Filtros | Feito | `pages/core/Timeline.model.tsx:269` |
| Filtros salvos e filtro padrão | Ausente | Nenhum armazenamento de filtros; ficam só na URL: `pages/core/Timeline.model.tsx:375` |
| Categorias e subcategorias | Parcial | Cria e edita em `pages/categories/CreateCategory.model.tsx:94`. Sem exclusão |
| Transferências de categorias (pago) **[Victor]** | Ausente | Nada correspondente encontrado |
| Cadastro de cartões | Feito | `pages/credit-cards/CreateCreditCard.model.tsx:96`. Sem exclusão |
| Fatura do cartão | Parcial | Lista compras, mas o total não as soma: `pages/transactions/InvoicesList.model.tsx:165` |
| Categorizar compra no cartão | Feito | `pages/credit-cards/AddCreditCardTransaction.model.tsx:177`. O formulário não tem data da compra |
| Limite disponível | Ausente | A tela mostra o limite total: `visual/layouts/credit-cards/CreditCardsList.tsx:101` |
| Despesas fixas e previsões no cartão | Parcial | A recorrência guarda o cartão, mas não entra na fatura: `data/models/AccountRegistry/RecurrentTransaction.ts:112` |
| Investimentos como subcontas | Parcial | Só um tipo de conta: `data/models/Account.ts:8` |
| Transferência entre contas | Parcial | O assistente cria. A tela deve falhar ao salvar. A edição ainda usa o formulário antigo: `features/routes.tsx:68` |
| Lista de transferências | Parcial | Aparecem na timeline, sem filtro próprio: `pages/core/Timeline.model.tsx:109` |
| Transferência futura | Ausente | Toda transferência nasce paga: `data/models/AccountRegistry/TransferRegistry.ts:32` |
| Duplicar lançamento, débito ou crédito | Ausente | Sem ação correspondente; ver ações em `visual/components/SpeedDial.tsx:8` |
| Objetivos e vínculo com conta **[Victor]** | Ausente | Sem modelo nem coleção: `data/firebase/Collections.ts:1` |
| Importar e exportar dados | Parcial | `features/settings/settingsActions.ts:52`, `:193`. OFX funciona em `pages/core/TimelineImport.model.tsx:451`. Restauração limitada (item 9) |
| Exportar pela timeline | Ausente | Mostra aviso de não migrado, assim como estatísticas e limpar histórico: `pages/core/Timeline.model.tsx:441` |
| Calculadora nos campos de valor | Ausente | O campo aceita só dígitos: `visual/components/ui/price-input.tsx:22` |
| Adição rápida com modelos | Parcial | Atalhos ordenados por uso, sem modelo de gasto: `visual/components/QuickActions.tsx:40` |
| Modo viagem **[Victor]** | Ausente | Nada correspondente encontrado |
| Pessoas, entidades e relatórios **[Victor]** | Ausente | Sem modelo nem coleção: `data/firebase/Collections.ts:1` |
| Mês financeiro | Feito | `pages/settings/Settings.model.tsx:83`, `data/utils/FinancialMonthPeriod.ts:55` |
| App wearable **[Victor]** | Ausente | Nenhum módulo encontrado em `Android/` ou `iOS/` |
| Compartilhar contas **[Victor]** | Ausente | As regras só permitem o dono: `Firebase/firestore.rules:39` |
| Assinaturas **[Victor]** | Parcial | Só apresentação. Botões dos planos sem ação e checkout vazio: `visual/layouts/subscriptions/Subscriptions.tsx:185`, `features/subscriptions/pages/Checkout.tsx:9` |

### Etapas e privacidade (`docs/DevelopmentPlan.md`, `docs/PrivacyEncrypt.md`)

| Ideia | Status | Evidência e o que falta |
| --- | --- | --- |
| Login com Google e Apple | Feito | `pages/auth/LoginScreen.model.tsx:11`, `:15`. Login real não testado |
| Criptografia no cliente | Parcial | `data/repositories/RepositoryWithCrypt.ts:58`. A fila que cifra registros antigos retira dois por volta e pula metade em cada passagem: `:76`, `:85` |
| Baixar a chave no início da conta | Feito | É obrigatório para continuar, não opcional: `pages/auth/EncryptionSetup.model.tsx:117` |
| Baixar a chave nas configurações | Feito | `pages/privacy/Privacy.model.tsx:93` |
| Recuperar acesso com o arquivo | Feito | `pages/auth/EncryptionUnlock.model.tsx:75` |
| Testes | Parcial | 14 arquivos de teste em `Web/src`, nenhum para saldo, timeline ou telas de `pages/` |
| Termos e política | Feito | `features/routes.tsx:179`, só em português |
| Lançamento do MVP | Parcial | Push na `main` que altere `Web/` publica após teste e build: `.github/workflows/web-ci.yml:3` |

### Experiência de voz (`Web/docs/ai/AssistantVoiceExperience.md`)

| Ideia | Status | Evidência e o que falta |
| --- | --- | --- |
| Modo Live com auto-envio e progresso | Feito | 2,5 s sem mudança no texto: `features/assistant/AIChatboxMicrophone.model.ts:7`, `:44` |
| Modo manual com revisão **[Victor]** | Parcial | Envia ao parar ou soltar: `features/assistant/AIChatboxMicrophone.model.ts:87`, `:97` |
| Clique para começar e parar | Feito | `features/assistant/AIChatboxMicrophone.model.ts:83` |
| Segurar para falar | Parcial | Sair com o mouse envia: `visual/layouts/assistant/AIChatbox.tsx:167` |
| Modo do assistente e do microfone independentes **[Victor]** | Parcial | Live sempre ignora segurar ou clicar: `features/assistant/preferences.ts:21` |
| Limpar o texto cancela o envio | Feito | `features/assistant/AIChatboxMicrophone.model.ts:38` |
| Editar ou tocar no texto cancela o envio | Ausente | Editar reinicia a contagem: `features/assistant/AIChatboxMicrophone.model.ts:55` |
| Transcrição editável sem perder texto | Parcial | A próxima transcrição substitui o texto digitado: `features/assistant/AIChatboxMicrophone.model.ts:71` |
| Seis estados da conversa | Parcial | Há ouvindo, processando e encerrada: `visual/layouts/assistant/AIChatbox.tsx:211` |
| Feedback por tipo de ação | Feito | `visual/components/AssistantTimelineFeed.tsx:194`, `pages/assistant/assistantHistoryAdapter.ts:224` |
| Pergunta ao usuário | Feito | `features/assistant/AssistantController.ts:488` |
| Avisos ao usuário | Parcial | Aparecem em modo desenvolvedor; o limite mensal não aparece: `pages/assistant/assistantHistoryAdapter.ts:199`, `visual/components/AssistantTimelineFeed.tsx:65` |
| Resposta persistente e próximo passo | Parcial | A conversa fica visível, sem o convite para continuar: `visual/layouts/assistant/AIChatbox.tsx:81` |
| Encerrar o assistente | Parcial | O X fecha a janela, mas nova conversa só aparece depois que o assistente encerra: `features/assistant/AIChatbox.model.ts:26`, `visual/layouts/assistant/AIChatbox.tsx:115` |
| Entrada global do assistente | Parcial | Botão na barra inferior e Alt+Shift+A. Pela barra, Live não liga o microfone; pelo atalho, liga: `features/tabs/TabScreen.tsx:18`, `features/assistant/AIChatbox.model.ts:79` |
| Voz do assistente **[Victor]** | Parcial | Configuração pronta, sem leitura das respostas: `features/assistant/speechSynthesis.ts:27` |
| Onboarding do microfone | Parcial | Implementado, porém ligado só a um componente sem uso: `components/voice/AIMicrophone.tsx:83` |
| Trocar o motor de fala | Ausente | Uso direto de `react-speech-recognition`: `features/assistant/AIChatboxMicrophone.model.ts:2` |
| Preferências em uma fonte única | Feito | `features/assistant/preferences.ts:4`. Sem sincronizar entre dispositivos |
| Resumidor de conversas longas | Ausente | Todo o histórico é reenviado: `features/assistant/AssistantController.ts:164` |
| Ajustar tempo de envio e silêncio | Ausente | Tempo fixo: `features/assistant/AIChatboxMicrophone.model.ts:7` |
| Confirmar ações críticas **[Victor]** | Ausente | `features/assistant/tools/AssistantToolsBase.ts:152` |
| Várias ferramentas em uma tarefa | Feito | `features/assistant/AssistantController.ts:193` |

### Comandos por voz (`Web/docs/ai/README.AI.md`)

| Ideia | Status | Evidência e o que falta |
| --- | --- | --- |
| Navegar entre telas | Feito | `features/assistant/tools/routesDefinition.ts:408` |
| Filtrar conta, período, categoria e tag | Feito | `features/assistant/tools/routesDefinition.ts:47` |
| Filtrar só despesas ou receitas | Ausente | Sem parâmetro de tipo: `features/assistant/tools/routesDefinition.ts:47` |
| Aplicar filtro salvo | Ausente | Depende do item 21 |
| Limpar filtros | Parcial | Possível navegando sem parâmetros; não há comando próprio: `features/assistant/tools/routesDefinition.ts:391` |
| Ordenar a lista | Ausente | Ordem fixa por data ou relevância: `data/service/TimelineService.ts:99`, `:120` |
| Buscar texto na timeline | Ausente | A busca é estado local, fora da URL: `pages/core/Timeline.model.tsx:126` |
| Preencher formulário sem salvar | Obsoleto | Trocado por ferramentas que gravam direto: `features/assistant/tools/AssistantToolsBase.ts:98` |
| Lista de mercado por voz **[Victor]** | Obsoleto | Microfone comentado e domínio ignorado pelo assistente: `features/groceries/GroceriesMainScreen.tsx:88`, `features/assistant/tools/AssistantToolsBase.ts:15` |
| Resumo do mês | Ausente | O assistente só abre a timeline: `features/assistant/AssistantGeneral.prompt.ts:30` |
| Comparar com o mês anterior | Ausente | Sem ferramenta de análise: `features/assistant/tools/AssistantToolsDefinition.ts:121` |
| Abrir a fatura do cartão | Feito | `features/assistant/tools/routesDefinition.ts:247` |
| Exportar CSV da semana | Parcial | Abre a exportação geral, sem filtro de período: `features/assistant/tools/routesDefinition.ts:216` |
| Usar o idioma do app | Feito | `features/assistant/AssistantContext.tsx:86` |
| Considerar a tela atual | Ausente | O contexto inicial leva idioma e data, sem a rota: `features/assistant/AssistantController.ts:286` |

### Decisões por IA e categorizador (`AIGuidedServicesArchitecture.md`, `WebOnDeviceCategoryClassifierPlan.md`)

| Ideia | Status | Evidência e o que falta |
| --- | --- | --- |
| Categorização de lançamentos | Ausente | Sem serviço próprio. O assistente pode escolher categoria: `data/models/AccountRegistry/Transaction.ts:65` |
| Sugestão de ícone | Parcial | Busca textual disponível só ao assistente: `features/assistant/tools/AssistantToolsDefinition.ts:106` |
| Validar categorias importadas | Ausente | O OFX entra sem categoria: `pages/core/TimelineImport.model.tsx:399` |
| Normalizar nomes de estabelecimentos | Ausente | A descrição do OFX é salva como veio: `pages/core/TimelineImport.model.tsx:404` |
| Detectar duplicados na importação | Feito | `pages/core/TimelineImportDuplicates.helper.ts:85` |
| Sugestão automática no formulário | Ausente | `pages/accounts/AddAccountTransaction.model.tsx:148` não expõe sugestão |
| Revisão dos sem categoria | Ausente | Sem rota: `features/routes.tsx:45` |
| Modelo local, worker e embeddings **[Victor]** | Ausente | Pacote não instalado: `Web/package.json:6` |
| Aprendizado com correções e sincronização | Ausente | Sem coleções: `data/firebase/Collections.ts:1` |

### Migração visual e contratos (`docs/Web*.md`, documentos de i18n e histórico)

| Ideia | Status | Evidência e o que falta |
| --- | --- | --- |
| Rotas principais na nova camada | Parcial | Falta editar transferência e mercado: `features/routes.tsx:68`, `:90`, `:173` |
| Timeline com `page` e `model` | Feito | `pages/core/Timeline.model.tsx:119` |
| Mapa de rotas do assistente atualizado | Feito | `features/assistant/tools/routesDefinition.ts:42`. Mercado, filtros e telas sensíveis foram excluídos de propósito |
| Remover `@componentsDeprecated` | Parcial | 75 imports em 35 arquivos, vários deles sem uso. A infraestrutura começa em `index.tsx:16` |
| Remover telas antigas | Parcial | Exemplo sem uso: `features/tabs/timeline/TimelineScreen.tsx:12` |
| Contratos fora dos layouts | Ausente | `visual/contracts` não existe; os modelos importam dos layouts: `pages/core/Timeline.model.tsx:18` **[protótipo]** |
| Pacotes compartilhados e app móvel **[Victor]** | Ausente | Não há `packages/` nem `Mobile/` |
| Todo texto visível traduzido | Parcial | Restam textos fixos: `pages/settings/More.model.tsx:48`, `visual/layouts/transactions/InvoicesList.tsx:101`, `visual/layouts/assistant/AIChatbox.tsx:117` **[protótipo]** |
| Moeda e formato sem valor fixo | Parcial | `BRL` ou `R$` em 35 arquivos: `visual/layouts/core/Home.tsx:40` |
| Adaptador do histórico | Feito | `pages/assistant/assistantHistoryAdapter.ts:29` |
| Logo Fill Mode | Parcial | Utilitário em `visual/lib/assetUrls.ts:1`. A aplicação em todas as telas não foi conferida no navegador |

### Importador (`Importer/README.md`)

| Ideia | Status | Evidência e o que falta |
| --- | --- | --- |
| Converter CSV e Excel | Parcial | `Importer/src/converter/index.ts:13`. Não executado |
| Importar contas, cartões, faturas e categorias | Parcial | `Importer/src/fullUser.ts:25`. Depende de `../data`, ausente e ignorado pelo Git: `Importer/src/importers/Importer.ts:4` |
| Comando `--file` para um arquivo | Ausente | Os scripts existentes são outros: `Importer/package.json:7` |
| Validação prévia e pasta `logs/` | Ausente | Só mensagens no console: `Importer/src/importers/Importer.ts:43` |

## Documentos que contradizem o código

Nenhum destes arquivos foi alterado.

| Documento | Contradição |
| --- | --- |
| `Web/docs/ai/README.AI.md:61` e `:70` | Diz que o assistente nunca salva sozinho. Ele grava direto |
| `Web/docs/ai/AssistantVoiceExperience.md:79` e `:124` | Cita `VoiceAssistant.tsx`, `AssistantPage.tsx` e `microphoneAdapter.ts`, que não existem mais |
| `Web/docs/ai/AssistantVoiceExperience.md:140` e `:652` | Diz que o layout novo não está ligado ao motor real e que as preferências estão separadas. Ambos já foram resolvidos |
| `Web/docs/ai/AssistantVoiceExperience.md:503` | Descreve um microfone flutuante. A entrada atual é um botão na barra inferior |
| `docs/WebMigrationGuide.md:502` a `:505` | Diz que a Timeline não tem `page` nem `model` e usa dados simulados |
| `docs/WebMigrationGuide.md:305` | Diz que o mapa de rotas da IA está desatualizado |
| `docs/WebLegacyRemovalPlan.md:122` | Lista áreas presas a telas antigas. As telas principais já migraram; restam principalmente mercado, edição de transferência e infraestrutura |
| `Web/agente.md:98` e `:101` | Cita `gpt-4.1-mini` como exemplo e `AiCall.ts`. O padrão é `gpt-5.4-mini` e o arquivo é `AiCallContext.ts` |
| `Web/agente.md:76` e `:88` | Coloca as traduções em `src/i18n` e exige `Icons.ts`. As traduções vêm de `visual/i18n`, e a interface nova usa Lucide |
| `README.md:116` | Cita `/LanguageConverter`, que não existe |
| `README.md:92`, `AGENTS.md`, `docs/WebMigrationGuide.md:355` | Citam o remoto Git `visual`, que não está configurado neste clone |
| `docs/PrivacyEncrypt.md:8` | Trata o download da chave como opcional. A tela o exige |
| `Importer/README.md:33`, `:63` e `:79` | Documenta comando e pasta de logs inexistentes e aponta um `LICENSE` ausente na pasta. A licença MIT difere da GPL da raiz |
| `Web/docs/ai/*.md` e `docs/WebOnDeviceCategoryClassifierPlan.md` | Usam links absolutos para `/Users/DevData/...`, válidos só em outra máquina |

## Limites deste levantamento

- Nenhum fluxo foi testado no navegador, com microfone ou com chamadas reais de IA.
- O protótipo visual não está disponível, então não foi possível saber se alguma lacuna já foi resolvida nele.
- `Android/` e `iOS/` receberam só uma verificação de estrutura.
- Outros agentes trabalham na mesma árvore. As linhas citadas podem se mover.
