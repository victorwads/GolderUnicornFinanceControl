/**
 * Texts written by the assistant code itself, not by the model.
 * Kept in the feature because src/visual/i18n is a synced copy of the visual prototype.
 */
type Entity = "accounts" | "categories" | "creditCards" | "accountTransactions" | "creditCardsTransactions" | "recurrentTransactions" | "creditCardsInvoices";

export interface AssistantMessages {
  confirm: Record<"create" | "update" | "delete", (entity: string, label: string) => string>;
  /** Without days when it is the whole history. */
  download: (entities: string, days?: { from: string; to: string }) => string;
  invoiceKept: (invoice: string) => string;
  howToConfirm: string;
  linked: (count: number, entity: string) => string;
  linkedKept: string;
  empty: string;
  yes: string;
  no: string;
  entities: Record<Entity, string>;
  fields: Record<string, string>;
  stepLimit: string;
  requestFailed: string;
  writeRejected: string;
}

const pt: AssistantMessages = {
  confirm: {
    create: (entity, label) => `Posso criar ${entity} “${label}”?`,
    update: (entity, label) => `Posso alterar ${entity} “${label}”?`,
    delete: (entity, label) => `Posso excluir ${entity} “${label}”?`,
  },
  download: (entities, days) => `Posso baixar do servidor o histórico que falta neste aparelho (${entities}${days ? `, de ${days.from} a ${days.to}` : ""})? Pode demorar um pouco e usa sua cota de leituras.`,
  invoiceKept: (invoice) => `A fatura continua a mesma: ${invoice}`,
  howToConfirm: "Responda “sim” para confirmar. Qualquer outra resposta cancela.",
  linked: (count, entity) => `Registros vinculados: ${count} (${entity})`,
  linkedKept: "Os registros vinculados não serão excluídos.",
  empty: "vazio", yes: "sim", no: "não",
  entities: {
    accounts: "conta", categories: "categoria", creditCards: "cartão de crédito",
    accountTransactions: "lançamento de conta", creditCardsTransactions: "lançamento de cartão", recurrentTransactions: "lançamento recorrente", creditCardsInvoices: "fatura",
  },
  fields: {
    name: "Nome", initialBalance: "Saldo inicial", bankId: "Banco", type: "Tipo", color: "Cor", includeInTotal: "Incluir no total",
    limit: "Limite", brand: "Bandeira", accountId: "Conta", cardId: "Cartão", closingDay: "Dia de fechamento", dueDay: "Dia de vencimento",
    icon: "Ícone", parentId: "Categoria pai", value: "Valor", description: "Descrição", date: "Data", categoryId: "Categoria",
    observation: "Observação", paid: "Pago", month: "Mês da fatura", year: "Ano da fatura",
  },
  stepLimit: "Parei porque não consegui concluir o pedido após várias tentativas. Pode me explicar de outra forma?",
  requestFailed: "Não consegui falar com a IA agora. Envie a mensagem novamente para tentar de novo.",
  writeRejected: "Uma alteração que estava aguardando sincronização foi recusada pelo servidor e desfeita. Confira o registro antes de continuar.",
};

const en: AssistantMessages = {
  confirm: {
    create: (entity, label) => `Can I create the ${entity} “${label}”?`,
    update: (entity, label) => `Can I change the ${entity} “${label}”?`,
    delete: (entity, label) => `Can I delete the ${entity} “${label}”?`,
  },
  download: (entities, days) => `Can I download the history missing on this device (${entities}${days ? `, from ${days.from} to ${days.to}` : ""})? It may take a while and uses your read quota.`,
  invoiceKept: (invoice) => `The invoice stays the same: ${invoice}`,
  howToConfirm: "Reply “yes” to confirm. Any other reply cancels it.",
  linked: (count, entity) => `Linked records: ${count} (${entity})`,
  linkedKept: "Linked records will not be deleted.",
  empty: "empty", yes: "yes", no: "no",
  entities: {
    accounts: "account", categories: "category", creditCards: "credit card",
    accountTransactions: "account transaction", creditCardsTransactions: "card transaction", recurrentTransactions: "recurring transaction", creditCardsInvoices: "invoice",
  },
  fields: {
    name: "Name", initialBalance: "Initial balance", bankId: "Bank", type: "Type", color: "Color", includeInTotal: "Include in total",
    limit: "Limit", brand: "Brand", accountId: "Account", cardId: "Card", closingDay: "Closing day", dueDay: "Due day",
    icon: "Icon", parentId: "Parent category", value: "Value", description: "Description", date: "Date", categoryId: "Category",
    observation: "Note", paid: "Paid", month: "Invoice month", year: "Invoice year",
  },
  stepLimit: "I stopped because I could not complete the request after several attempts. Can you explain it another way?",
  requestFailed: "I could not reach the AI right now. Send the message again to retry.",
  writeRejected: "A change waiting to sync was refused by the server and undone. Check the record before continuing.",
};

const es: AssistantMessages = {
  confirm: {
    create: (entity, label) => `¿Puedo crear ${entity} “${label}”?`,
    update: (entity, label) => `¿Puedo modificar ${entity} “${label}”?`,
    delete: (entity, label) => `¿Puedo eliminar ${entity} “${label}”?`,
  },
  download: (entities, days) => `¿Puedo descargar el historial que falta en este dispositivo (${entities}${days ? `, del ${days.from} al ${days.to}` : ""})? Puede tardar un poco y usa tu cuota de lecturas.`,
  invoiceKept: (invoice) => `La factura sigue siendo la misma: ${invoice}`,
  howToConfirm: "Responde “sí” para confirmar. Cualquier otra respuesta lo cancela.",
  linked: (count, entity) => `Registros vinculados: ${count} (${entity})`,
  linkedKept: "Los registros vinculados no se eliminarán.",
  empty: "vacío", yes: "sí", no: "no",
  entities: {
    accounts: "cuenta", categories: "categoría", creditCards: "tarjeta de crédito",
    accountTransactions: "movimiento de cuenta", creditCardsTransactions: "movimiento de tarjeta", recurrentTransactions: "movimiento recurrente", creditCardsInvoices: "factura",
  },
  fields: {
    name: "Nombre", initialBalance: "Saldo inicial", bankId: "Banco", type: "Tipo", color: "Color", includeInTotal: "Incluir en el total",
    limit: "Límite", brand: "Marca", accountId: "Cuenta", cardId: "Tarjeta", closingDay: "Día de cierre", dueDay: "Día de vencimiento",
    icon: "Icono", parentId: "Categoría padre", value: "Valor", description: "Descripción", date: "Fecha", categoryId: "Categoría",
    observation: "Observación", paid: "Pagado", month: "Mes de la factura", year: "Año de la factura",
  },
  stepLimit: "Me detuve porque no pude completar la solicitud tras varios intentos. ¿Puedes explicarlo de otra forma?",
  requestFailed: "No pude comunicarme con la IA. Envía el mensaje de nuevo para reintentar.",
  writeRejected: "El servidor rechazó y deshizo un cambio pendiente de sincronizar. Revisa el registro antes de continuar.",
};

const fr: AssistantMessages = {
  confirm: {
    create: (entity, label) => `Puis-je créer : ${entity} « ${label} » ?`,
    update: (entity, label) => `Puis-je modifier : ${entity} « ${label} » ?`,
    delete: (entity, label) => `Puis-je supprimer : ${entity} « ${label} » ?`,
  },
  download: (entities, days) => `Puis-je télécharger l’historique absent de cet appareil (${entities}${days ? `, du ${days.from} au ${days.to}` : ""}) ? Cela peut prendre un moment et utilise votre quota de lectures.`,
  invoiceKept: (invoice) => `La facture reste la même : ${invoice}`,
  howToConfirm: "Répondez « oui » pour confirmer. Toute autre réponse annule.",
  linked: (count, entity) => `Éléments liés : ${count} (${entity})`,
  linkedKept: "Les éléments liés ne seront pas supprimés.",
  empty: "vide", yes: "oui", no: "non",
  entities: {
    accounts: "compte", categories: "catégorie", creditCards: "carte de crédit",
    accountTransactions: "opération de compte", creditCardsTransactions: "opération de carte", recurrentTransactions: "opération récurrente", creditCardsInvoices: "facture",
  },
  fields: {
    name: "Nom", initialBalance: "Solde initial", bankId: "Banque", type: "Type", color: "Couleur", includeInTotal: "Inclure dans le total",
    limit: "Plafond", brand: "Réseau", accountId: "Compte", cardId: "Carte", closingDay: "Jour de clôture", dueDay: "Jour d’échéance",
    icon: "Icône", parentId: "Catégorie parente", value: "Montant", description: "Description", date: "Date", categoryId: "Catégorie",
    observation: "Note", paid: "Payé", month: "Mois de la facture", year: "Année de la facture",
  },
  stepLimit: "Je me suis arrêté après plusieurs tentatives sans succès. Pouvez-vous reformuler ?",
  requestFailed: "Impossible de joindre l’IA. Renvoyez le message pour réessayer.",
  writeRejected: "Une modification en attente de synchronisation a été refusée par le serveur et annulée. Vérifiez l’élément avant de continuer.",
};

const hi: AssistantMessages = {
  confirm: {
    create: (entity, label) => `क्या मैं ${entity} “${label}” बनाऊँ?`,
    update: (entity, label) => `क्या मैं ${entity} “${label}” बदलूँ?`,
    delete: (entity, label) => `क्या मैं ${entity} “${label}” हटाऊँ?`,
  },
  download: (entities, days) => `क्या मैं इस डिवाइस पर न मौजूद इतिहास डाउनलोड करूँ (${entities}${days ? `, ${days.from} से ${days.to} तक` : ""})? इसमें समय लग सकता है और आपका रीड कोटा खर्च होता है।`,
  invoiceKept: (invoice) => `बिल वही रहेगा: ${invoice}`,
  howToConfirm: "पुष्टि के लिए “हाँ” लिखें। कोई और उत्तर इसे रद्द कर देगा।",
  linked: (count, entity) => `जुड़े रिकॉर्ड: ${count} (${entity})`,
  linkedKept: "जुड़े रिकॉर्ड नहीं हटाए जाएँगे।",
  empty: "खाली", yes: "हाँ", no: "नहीं",
  entities: {
    accounts: "खाता", categories: "श्रेणी", creditCards: "क्रेडिट कार्ड",
    accountTransactions: "खाता लेनदेन", creditCardsTransactions: "कार्ड लेनदेन", recurrentTransactions: "आवर्ती लेनदेन", creditCardsInvoices: "बिल",
  },
  fields: {
    name: "नाम", initialBalance: "प्रारंभिक शेष", bankId: "बैंक", type: "प्रकार", color: "रंग", includeInTotal: "कुल में शामिल",
    limit: "सीमा", brand: "ब्रांड", accountId: "खाता", cardId: "कार्ड", closingDay: "समापन दिन", dueDay: "देय दिन",
    icon: "आइकन", parentId: "मूल श्रेणी", value: "राशि", description: "विवरण", date: "तारीख", categoryId: "श्रेणी",
    observation: "टिप्पणी", paid: "भुगतान किया", month: "बिल का महीना", year: "बिल का वर्ष",
  },
  stepLimit: "कई प्रयासों के बाद भी अनुरोध पूरा नहीं हुआ, इसलिए मैं रुक गया। क्या आप इसे दूसरे शब्दों में बता सकते हैं?",
  requestFailed: "अभी AI से संपर्क नहीं हो सका। दोबारा कोशिश के लिए संदेश फिर भेजें।",
  writeRejected: "सिंक की प्रतीक्षा कर रहा एक बदलाव सर्वर ने अस्वीकार कर दिया और वापस ले लिया गया। आगे बढ़ने से पहले रिकॉर्ड जाँचें।",
};

const zh: AssistantMessages = {
  confirm: {
    create: (entity, label) => `可以创建${entity}“${label}”吗？`,
    update: (entity, label) => `可以修改${entity}“${label}”吗？`,
    delete: (entity, label) => `可以删除${entity}“${label}”吗？`,
  },
  download: (entities, days) => `可以下载此设备上缺少的历史记录吗（${entities}${days ? `，${days.from} 至 ${days.to}` : ""}）？可能需要一些时间，并会消耗您的读取配额。`,
  invoiceKept: (invoice) => `账单保持不变：${invoice}`,
  howToConfirm: "回复“是”确认，其他回复都会取消。",
  linked: (count, entity) => `关联记录：${count}（${entity}）`,
  linkedKept: "关联记录不会被删除。",
  empty: "空", yes: "是", no: "否",
  entities: {
    accounts: "账户", categories: "类别", creditCards: "信用卡",
    accountTransactions: "账户交易", creditCardsTransactions: "信用卡交易", recurrentTransactions: "周期性交易", creditCardsInvoices: "账单",
  },
  fields: {
    name: "名称", initialBalance: "初始余额", bankId: "银行", type: "类型", color: "颜色", includeInTotal: "计入总额",
    limit: "额度", brand: "卡组织", accountId: "账户", cardId: "信用卡", closingDay: "账单日", dueDay: "还款日",
    icon: "图标", parentId: "上级类别", value: "金额", description: "描述", date: "日期", categoryId: "类别",
    observation: "备注", paid: "已支付", month: "账单月份", year: "账单年份",
  },
  stepLimit: "多次尝试后仍未完成请求，我已停止。可以换个说法吗？",
  requestFailed: "暂时无法连接 AI。请重新发送消息再试。",
  writeRejected: "一项等待同步的更改被服务器拒绝并已撤销。继续之前请检查该记录。",
};

const MESSAGES: Record<string, AssistantMessages> = { pt, en, es, fr, hi, zh };

export function getMessagesLocale(): string {
  return globalThis.CurrentLangInfo?.short ?? "pt-BR";
}

export function getAssistantMessages(): AssistantMessages {
  return MESSAGES[getMessagesLocale().split("-")[0]] ?? en;
}
