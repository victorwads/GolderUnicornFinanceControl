import type AssistantModuleTranslation from './base';

const ptBR: AssistantModuleTranslation = {
  speech: {
    title: "Itens de Compras",
    howToUseTitle: "Como usar",
    intro1: "Fale naturalmente sobre os itens que você já tem e sobre os que precisa comprar. O assistente vai entender suas frases e adicionar, remover ou atualizar os itens, separando o que está em casa do que ainda está na lista de compras.",
    intro2: "Você pode falar sobre o nome, validade, se está aberto/usado, quantidade, quanto pagou, onde está guardado etc.",
    examplesTitle: "Exemplos:",
    examples: [
      "preciso comprar ovos e leite",
      "comprei 2 pacotes de arroz",
      "tenho 3 pacotes de macarrão no armário",
      "eu tenho presunto e queijo abertos na geladeira e vão estragar daqui 3 dias",
      "o pacote de café vence daqui 2 meses",
      "não tenho mais o feijão"
    ],
    micStart: "Iniciar escuta",
    micStop: "Parar escuta",
    placeholderListeningHasItems: "Fale à vontade",
    placeholderListeningNoItems: "Comece a falar",
    placeholderNotListening: "Pressione o botão para falar",
    haveListTitle: "Tenho",
    toBuyListTitle: "Para Comprar",
    browserNotSupported: "Seu navegador não suporta reconhecimento de voz.",
    changeLangTooltip: "Clique para mudar o idioma",
    tokensUsed: (tokens,price)=>`Usados: ${tokens} Tokens, R$ ${price}`
  },
  aiMic: {
    onboarding: {
      info: {
        title: "Teste de reconhecimento de voz",
        p1: "O reconhecimento de voz usado no app é nativo e depende da compatibilidade do seu dispositivo.",
        p2: "Vamos fazer um teste rápido para verificar se tudo está funcionando."
      },
      lang: {
        title: "Confirme o idioma",
        p1: "Confirme que o idioma do app está correto e que o idioma falado é o mesmo configurado no seu dispositivo."
      },
      verification: {
        title: "Repita a frase",
        instructions: "Fale a frase exibida abaixo para testarmos o reconhecimento de voz.",
        retry: "Não foi suficiente, tente novamente.",
        success: "Perfeito! Vamos continuar.",
        waiting: "Aguardando sua fala...",
        targetLabel: "Frase esperada",
        transcriptLabel: "Transcrição",
        scoreLabel: "Pontuação"
      },
      progress: (passed,target)=>`${passed} de ${target}`,
      success: {
        title: "Tudo certo!",
        p1: "Seu dispositivo é compatível com o reconhecimento de voz."
      },
      fail: {
        title: "Não foi possível validar",
        p1: "Não conseguimos confirmar a compatibilidade do reconhecimento de voz no momento."
      },
      actions: {
        start: "Iniciar teste",
        confirm: "Confirmar idioma",
        back: "Voltar",
        imDone: "Pular",
        tryAgain: "Tente novamente",
        close: "Fechar"
      }
    },
    onboardingCases: ()=>["Testando transferir 12 reais da conta salario para a poupanca.","Teste de reconhecimento do valor falado R$ 20,00 como despesa rapida.","Outro teste dizendo apenas vinte reais para verificar se funciona sem simbolo.","Diga transferir doze BRL para a conta reserva para conferir o codigo da moeda.","Peca mover cinquenta USD da conta corrente para o fundo de viagem e confirme o termo USD.","Tente lancar um debito de 30 euros na categoria mercado para notar suporte multimoeda.","Fale registrar saque de 75 dolares com anotacao caixa ATM B3 para checar valor e nota.","Fale pagar a assinatura USB e veja se confunde com USD.","Solicite registrar reembolso de 120 pesos mexicanos para testar moedas estrangeiras.","Fale buscar contas da cliente Maria da Silva para revisar reconhecimento de nome completo.","Peca mostrar limite do cartao corporativo Visa em BRL misturando idiomas.","Comande gerar relatorio comparando total de credito e debito de abril para testar relatorios.","Diga marcar a fatura 2045 como paga em dolares para validar numeros falados.","Informe capturar pagamento recorrente de R$ 99,90 do Spotify para validar decimais.","Experimente converter 200 BRL em USD e lancar a diferenca para estressar conversoes."]
  },
  assistant: {
    onboarding: {
      title: "Conheça o assistente financeiro",
      description: "Deixe que o assistente guie você pelo setup inicial e personalize a experiência.",
      microRequirement: "Antes de começar, faremos um teste rápido do microfone para garantir que tudo funcione.",
      start: "Iniciar agora",
      dismiss: "Não mostrar novamente"
    },
    voiceOverlay: {
      userLabel: "você:",
      assistantLabel: "assistente:",
      infoLabel: "info:",
      setupModeTitle: "Assistente de configuração",
      setupModeDescription: "Estou guiando você nos primeiros passos da sua configuração.",
      listeningPlaceholder: "Falando...",
      inputPlaceholder: "Escreva sua mensagem aqui...",
      continuePrompt: "Responda pelo microfone ou escreva para continuar.",
      closeLabel: "finalizar"
    },
    provider: {
      title: "Provedor de IA",
      subtitle: "Quem responde e quem paga pelo assistente",
      appName: "Padrão do app",
      appDescription: "Já vem pronto, com limite mensal de uso.",
      anthropicName: "Anthropic, com a sua chave",
      anthropicDescription: "Usa os modelos Claude pela sua conta da Anthropic.",
      notice: "O custo é cobrado na sua conta da Anthropic, e o limite do app não se aplica. Os textos da conversa e os dados que o assistente consultar serão enviados à Anthropic.",
      keyLabel: "Chave de API da Anthropic",
      keyHelp: "A chave fica só neste aparelho, criptografada com a sua senha, e é apagada quando você sai da conta. Prefira uma chave criada só para este app, ligada a um workspace e com limite de gasto.",
      getKey: "Criar chave na Anthropic",
      testAndSave: "Testar e salvar",
      test: "Testar chave",
      testing: "Testando...",
      remove: "Remover chave",
      keyReady: "Chave salva neste aparelho.",
      keySaved: "A chave funcionou e foi salva neste aparelho.",
      keyWorks: "A chave está funcionando.",
      keyRemoved: "Chave removida. O assistente voltou ao provedor padrão do app.",
      encryptionRequired: "Não foi possível proteger a chave com a sua senha de criptografia, por isso ela não foi salva. Entre novamente com a senha e tente de novo.",
      modelLabel: "Modelo",
      modelPlaceholder: "Escolha um modelo",
      modelHelp: "Os preços variam entre os modelos. Consulte a tabela da Anthropic.",
      usageTitle: "Consumo com a sua chave",
      usage: ({ requests, input, cached, output }) => `${requests} requisições, ${input} tokens de entrada (${cached} em cache), ${output} tokens de saída`,
      usageEmpty: "Nenhum uso registrado.",
      usageHelp: "O valor cobrado aparece no Console da Anthropic.",
      responseCut: "A resposta foi cortada antes do fim, e nada dela foi executado. Peça para continuar ou divida o pedido.",
      responseRefused: "O modelo recusou este pedido. Tente explicar de outra forma.",
      responseEmpty: "O modelo não respondeu. Envie a mensagem novamente.",
      errors: {
        missing_key: "Falta a sua chave da Anthropic. Informe-a em Configurações, ou volte ao provedor padrão do app.",
        unreadable_key: "Não foi possível abrir a sua chave da Anthropic com a senha atual. Informe-a novamente em Configurações.",
        missing_model: "Escolha um modelo da Anthropic em Configurações.",
        invalid_key: "A Anthropic recusou a chave. Confira se ela está correta e ativa.",
        browser_blocked: "A sua organização na Anthropic não permite uso direto pelo navegador. A chave pode estar certa, mas não funciona neste app.",
        permission: "Esta chave não tem permissão para esta ação. Confira o acesso no Console da Anthropic.",
        billing: "Há um problema de pagamento na sua conta da Anthropic. Confira os créditos no Console.",
        spend_limit: "A sua conta da Anthropic atingiu o limite de gasto. O acesso volta quando o limite for renovado ou aumentado no Console.",
        rate_limit: "Muitas requisições em pouco tempo na sua conta da Anthropic. Aguarde um pouco e envie de novo.",
        overloaded: "A Anthropic está sobrecarregada ou fora do ar. Aguarde um pouco e envie de novo.",
        model_unavailable: "O modelo escolhido não está disponível para a sua conta. Escolha outro em Configurações.",
        conversation_too_long: "A conversa ficou longa demais para o modelo. Inicie uma nova conversa.",
        invalid_request: "A Anthropic não aceitou o pedido. Pode ser o limite de gasto da conta ou uma chave sem workspace. Confira no Console.",
        network: "Não foi possível conectar à Anthropic. Verifique a internet e tente de novo.",
        unknown: "Algo deu errado ao falar com a Anthropic. Envie a mensagem novamente.",
      },
    },
    voiceRuntime: {
      speakError: "Erro ao falar a mensagem",
      processError: "Erro ao processar comando do assistente",
      tokenUsageTitle: "Uso de Tokens",
      askUserTitle: "Pergunta para o usuário",
      askUserHint: "Responda pelo microfone para continuar.",
      warningsTitle: "Avisos",
      callsHistoryTitle: "Calls History"
    }
  }
};

export default ptBR;
