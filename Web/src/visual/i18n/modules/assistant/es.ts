import type AssistantModuleTranslation from './base';

const es: AssistantModuleTranslation = {
  speech: {
    title: "Artículos de Compras",
    howToUseTitle: "Cómo usar",
    intro1: "Hable naturalmente sobre los artículos que ya tiene y los que necesita comprar. El asistente entenderá sus frases para agregar, quitar o actualizar artículos y separará lo que posee de la lista de compras.",
    intro2: "Puede mencionar el nombre, vencimiento, si está abierto/en uso, cantidad, cuánto pagó, dónde está guardado, etc.",
    examplesTitle: "Ejemplos:",
    examples: [
      "necesito comprar huevos y leche",
      "compré 2 paquetes de arroz",
      "tengo 3 paquetes de pasta en el armario",
      "tengo jamón y queso abiertos en la nevera y se echarán a perder en 3 días",
      "el paquete de café vence en 2 meses",
      "ya no tengo frijoles"
    ],
    micStart: "Iniciar escucha",
    micStop: "Detener escucha",
    placeholderListeningHasItems: "Habla libremente",
    placeholderListeningNoItems: "Empieza a hablar",
    placeholderNotListening: "Presione el botón para hablar",
    haveListTitle: "Tengo",
    toBuyListTitle: "Por Comprar",
    browserNotSupported: "El navegador no soporta reconocimiento de voz.",
    changeLangTooltip: "Haga clic para cambiar el idioma",
    tokensUsed: (tokens,price)=>`Usados: ${tokens} Tokens, R$ ${price}`
  },
  aiMic: {
    onboarding: {
      info: {
        title: "Prueba de reconocimiento de voz",
        p1: "El reconocimiento de voz usado en la app es nativo y depende de la compatibilidad de tu dispositivo.",
        p2: "Hagamos una prueba rápida para comprobar que todo funciona."
      },
      lang: {
        title: "Confirme el idioma",
        p1: "Confirme que el idioma de la app es correcto y que el idioma que hablas coincide con el configurado en tu dispositivo."
      },
      verification: {
        title: "Repite la frase",
        instructions: "Di la frase mostrada abajo para validar el reconocimiento de voz.",
        retry: "No coincidió, inténtalo de nuevo.",
        success: "¡Perfecto! Sigamos con la siguiente frase.",
        waiting: "Esperando que hables...",
        targetLabel: "Frase esperada",
        transcriptLabel: "Transcripción",
        scoreLabel: "Puntuación"
      },
      progress: (passed,target)=>`${passed} de ${target}`,
      success: {
        title: "¡Todo listo!",
        p1: "Tu dispositivo es compatible con el reconocimiento de voz."
      },
      fail: {
        title: "No fue posible validar",
        p1: "No pudimos confirmar la compatibilidad del reconocimiento de voz en este momento."
      },
      actions: {
        start: "Iniciar prueba",
        confirm: "Confirmar idioma",
        back: "Volver",
        imDone: "Listo",
        tryAgain: "Intentar de nuevo",
        close: "Cerrar"
      }
    },
    onboardingCases: ()=>["Probando una transferencia de doce reales desde la cuenta salario hacia los ahorros.","Prueba de voz para el importe R$ 20,00 registrado como gasto r\xE1pido.","Segunda prueba diciendo solo veinte reales para ver si funciona sin el s\xEDmbolo.","Di transferir doce BRL a la cuenta de reserva para confirmar el manejo del c\xF3digo de moneda.","Pide mover cincuenta USD de la cuenta corriente al fondo de viajes y confirma la palabra USD.","Intenta agregar un d\xE9bito de treinta euros a la categor\xEDa supermercado para observar el soporte multimoneda.","Dicta registrar un retiro de efectivo de setenta y cinco d\xF3lares con nota ATM B3 para revisar importe y nota.","Pronuncia pagar la suscripci\xF3n USB y mira si se confunde con USD.","Di registrar un reembolso de ciento veinte pesos mexicanos para probar monedas extranjeras.","Habla buscar cuentas de la clienta Mar\xEDa da Silva para poner a prueba el reconocimiento de nombre completo.","Pide mostrar el l\xEDmite de la tarjeta corporativa Visa en BRL mezclando idiomas a prop\xF3sito.","Ordena generar un informe que compare los totales de cr\xE9dito y d\xE9bito de abril para probar los reportes.","Intenta marcar la factura dos cero cuatro cinco como pagada en d\xF3lares para validar los d\xEDgitos hablados.","Di capturar el pago recurrente de R$ 99,90 para Spotify y verificar decimales.","Experimenta convirtiendo doscientos BRL a USD y registrando la diferencia para estresar las conversiones."]
  },
  assistant: {
    onboarding: {
      title: "Comienza con el asistente financiero",
      description: "Deja que el asistente te guíe por la configuración inicial y personalice tu experiencia.",
      microRequirement: "Primero verificaremos tu micrófono para asegurar que todo funcione correctamente.",
      start: "Iniciar ahora",
      dismiss: "No mostrar de nuevo"
    },
    voiceOverlay: {
      userLabel: "tú:",
      assistantLabel: "asistente:",
      infoLabel: "info:",
      setupModeTitle: "Asistente de configuración",
      setupModeDescription: "Te guío en los primeros pasos de configuración.",
      listeningPlaceholder: "Hablando...",
      inputPlaceholder: "Escribe tu mensaje aquí...",
      continuePrompt: "Responde con el micrófono o escribe para continuar.",
      closeLabel: "finalizar"
    },
    provider: {
      title: "Proveedor de IA",
      subtitle: "Quién responde y quién paga por el asistente",
      appName: "Predeterminado de la app",
      appDescription: "Listo para usar, con límite mensual de uso.",
      anthropicName: "Anthropic, con tu clave",
      anthropicDescription: "Usa los modelos Claude con tu cuenta de Anthropic.",
      notice: "El costo se cobra en tu cuenta de Anthropic y el límite de la app no se aplica. Los textos de la conversación y los datos que consulte el asistente se enviarán a Anthropic.",
      keyLabel: "Clave de API de Anthropic",
      keyHelp: "La clave queda solo en este dispositivo, cifrada con tu contraseña, y se borra al cerrar sesión. Prefiere una clave creada solo para esta app, vinculada a un workspace y con límite de gasto.",
      getKey: "Crear clave en Anthropic",
      testAndSave: "Probar y guardar",
      test: "Probar clave",
      testing: "Probando...",
      remove: "Eliminar clave",
      keyReady: "Clave guardada en este dispositivo.",
      keySaved: "La clave funcionó y se guardó en este dispositivo.",
      keyWorks: "La clave funciona.",
      keyRemoved: "Clave eliminada. El asistente volvió al proveedor predeterminado de la app.",
      encryptionRequired: "No fue posible proteger la clave con tu contraseña de cifrado, por eso no se guardó. Ingresa la contraseña de nuevo e inténtalo otra vez.",
      modelLabel: "Modelo",
      modelPlaceholder: "Elige un modelo",
      modelHelp: "Los precios varían entre modelos. Consulta la tabla de Anthropic.",
      usageTitle: "Consumo con tu clave",
      usage: ({ requests, input, cached, output }) => `${requests} solicitudes, ${input} tokens de entrada (${cached} en caché), ${output} tokens de salida`,
      usageEmpty: "Sin uso registrado.",
      usageHelp: "El valor cobrado aparece en la Consola de Anthropic.",
      responseCut: "La respuesta se cortó antes del final y no se ejecutó nada de ella. Pide que continúe o divide la solicitud.",
      responseRefused: "El modelo rechazó esta solicitud. Intenta explicarla de otra forma.",
      responseEmpty: "El modelo no respondió. Envía el mensaje de nuevo.",
      errors: {
        missing_key: "Falta tu clave de Anthropic. Agrégala en Configuración o vuelve al proveedor predeterminado de la app.",
        unreadable_key: "No fue posible abrir tu clave de Anthropic con la contraseña actual. Ingrésala de nuevo en Configuración.",
        missing_model: "Elige un modelo de Anthropic en Configuración.",
        invalid_key: "Anthropic rechazó la clave. Revisa que sea correcta y esté activa.",
        browser_blocked: "Tu organización en Anthropic no permite el uso directo desde el navegador. La clave puede ser correcta, pero no funciona en esta app.",
        permission: "Esta clave no tiene permiso para esta acción. Revisa el acceso en la Consola de Anthropic.",
        billing: "Hay un problema de pago en tu cuenta de Anthropic. Revisa los créditos en la Consola.",
        spend_limit: "Tu cuenta de Anthropic alcanzó el límite de gasto. El acceso vuelve cuando el límite se renueve o se aumente en la Consola.",
        rate_limit: "Demasiadas solicitudes en poco tiempo en tu cuenta de Anthropic. Espera un poco y envía de nuevo.",
        overloaded: "Anthropic está sobrecargada o no disponible. Espera un poco y envía de nuevo.",
        model_unavailable: "El modelo elegido no está disponible para tu cuenta. Elige otro en Configuración.",
        conversation_too_long: "La conversación es demasiado larga para el modelo. Inicia una nueva.",
        invalid_request: "Anthropic no aceptó la solicitud. Puede ser el límite de gasto de la cuenta o una clave sin workspace. Revisa la Consola.",
        network: "No fue posible conectar con Anthropic. Revisa tu internet e inténtalo de nuevo.",
        unknown: "Algo salió mal al hablar con Anthropic. Envía el mensaje de nuevo.",
      },
    },
    voiceRuntime: {
      speakError: "Error al reproducir el mensaje",
      processError: "Error al procesar el comando del asistente",
      tokenUsageTitle: "Uso de tokens",
      askUserTitle: "Pregunta para el usuario",
      askUserHint: "Responde con el micrófono para continuar.",
      warningsTitle: "Avisos",
      callsHistoryTitle: "Historial de llamadas"
    }
  }
};

export default es;
