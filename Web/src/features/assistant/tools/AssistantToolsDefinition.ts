import type { AssistantToolDefinition } from "./types";
import { AppNavigationTool, navigateToRoute, routesDefinition } from "./routesDefinition";
import { AssistantToolsBase, DomainToolName, emptyParamsSchema, ToUserTool } from "./AssistantToolsBase";

import { iconNamesList } from "@componentsDeprecated/Icons";
import { Repositories } from "@repositories";
import {
  Account,
  CreditCard,
  TransferTransaction,
  AccountsRegistry,
  CreditCardRegistry,
  Category,
  Bank,
  RecurrentTransaction,
  toSignedValue,
} from "@models";
import { formatInvoice } from "./changePreview";
import { formatLocalDateTime } from "../utils/dateHelpers";
import { DEFAULT_RESULTS, rankCandidates, searchParameters, type SearchParams } from "./domainSearch";

const iconCandidates = [...new Set(iconNamesList)].filter(Boolean).map((name) => ({ id: name, text: name.replaceAll("-", " "), item: name }));
const screenCandidates = routesDefinition.map((route) => ({
  id: route.url,
  text: `${route.url} - ${route.description}:\n - ${JSON.stringify({ queryParams: route.queryParams, pathParams: route.pathParams, domains: route.domains })}`,
  item: route,
}));

export class AssistantTools extends AssistantToolsBase {

  private onboardingEnabled = false;

  public get isOnboarding() {
    return this.onboardingEnabled;
  }

  public setOnboarding(enabled: boolean) {
    if (this.onboardingEnabled === enabled) return;
    this.onboardingEnabled = enabled;
    this.setDefinitions(this.createDefinitions());
  }

  constructor(repositories: Repositories) {
    super(repositories);
    this.setDefinitions(this.createDefinitions());
  }

  protected createDefinitions(): AssistantToolDefinition[] {
    this.resetDomains();

    this.createFromMetadata(Category.metadata, 'categories')
    this.createFromMetadata(Account.metadata, 'accounts')
    this.createFromMetadata(AccountsRegistry.metadata, 'accountTransactions')
    this.createFromMetadata(TransferTransaction.metadata2, 'accountTransactions', `accountTransfersTransactions`)
    this.createFromMetadata(RecurrentTransaction.metadata2, 'recurrentTransactions')
    this.createFromMetadata(CreditCard.metadata, 'creditCards')
    this.createFromMetadata(CreditCardRegistry.metadata, 'creditCardsTransactions')
    // After the registrations above, so it includes the domains they add
    const domainNames = this.getDomainNames();

    const { accounts, banks, categories, creditCards } = this.repositories;
    const accountName = (id?: string) => accounts.getLocalById(id)?.name;
    const cardName = (id?: string) => creditCards.getLocalById(id)?.name;
    const categoryName = (id?: string) => categories.getLocalById(id)?.name;

    this.registerSearch<Account>('accounts', {
      include: (item) => !item.archived,
      text: (item) => [item.name, item.type, banks.getLocalById(item.bankId)?.name],
      toResult: ({ id, name, type, bankId }) => ({ id, name, type, bank: banks.getLocalById(bankId)?.name }),
    })
    this.registerSearch<CreditCard>('creditCards', {
      include: (item) => !item.archived,
      text: (item) => [item.name, item.brand, accountName(item.accountId)],
      toResult: ({ id, name, brand, accountId }) => ({ id, name, brand, account: accountName(accountId) }),
    })
    this.registerSearch<Category>('categories', {
      text: ({ name, parentId }) => [categoryName(parentId), name],
      toResult: ({ id, name, parentId }) => ({ id, name, parent: categoryName(parentId) }),
    })
    this.registerSearch<Bank>('banks', {
      text: (item) => [item.name],
      toResult: ({ id, name }) => ({ id, name }),
    })
    this.registerSearch<AccountsRegistry>('accountTransactions', {
      text: (item) => [item.description, item.observation],
      filters: ["date", "value", "accountId", "categoryId"],
      facets: (item) => ({ date: item.date, value: toSignedValue(item), accountId: item.accountId, categoryId: item.categoryId }),
      toResult: (item) => ({
        id: item.id, description: item.description, value: toSignedValue(item),
        date: formatLocalDateTime(item.date),
        paid: item.paid,
        account: accountName(item.accountId),
        category: categoryName(item.categoryId),
      }),
    })
    this.registerSearch<CreditCardRegistry>('creditCardsTransactions', {
      text: (item) => [item.description, item.observation],
      filters: ["date", "value", "cardId", "categoryId"],
      facets: (item) => ({ date: item.date, value: toSignedValue(item), cardId: item.cardId, categoryId: item.categoryId }),
      toResult: (item) => ({
        id: item.id, description: item.description, value: toSignedValue(item),
        date: formatLocalDateTime(item.date),
        invoice: formatInvoice(item),
        card: cardName(item.cardId),
        category: categoryName(item.categoryId),
      }),
    })
    this.registerSearch<RecurrentTransaction>('recurrentTransactions', {
      text: (item) => [item.description, item.observation],
      filters: ["value", "accountId", "cardId", "categoryId"],
      facets: (item) => ({ value: toSignedValue(item), categoryId: item.categoryId, ...getRecurrentSource(item) }),
      toResult: (item) => {
        const { accountId, cardId } = getRecurrentSource(item);
        return {
          id: item.id, description: item.description, value: toSignedValue(item),
          day: item.recurrentMetadata?.recurrentDay,
          ...(cardId ? { card: cardName(cardId) } : { account: accountName(accountId) }),
          category: categoryName(item.categoryId),
        };
      },
    })

    this.registerDomainAction('categories', {
      name: DomainToolName.LIST_ICONS,
      description: `Search for font awesome icons by term based on textual similarity. The names are in English, so translate the term first (search 'food', not 'comida').`,
      parameters: this.createSearchParamsSchemema(),
      execute: async ({ query }: { query: string }) => {
        return {
          success: true,
          result: (await rankCandidates("icons", String(query ?? ""), iconCandidates))
            .slice(0, DEFAULT_RESULTS)
            .map(({ item }) => item),
        };
      },
      userInfo: (args) => `Procurando Ícone '${args.query}'`
    });

    return [
      {
        name: DomainToolName.LIST_ALL,
        description: "List all available domains in the system.",
        parameters: emptyParamsSchema,
        execute: async () =>  ({ success: true, result: domainNames }),
      },
      {
        name: DomainToolName.LIST_ACTIONS,
        description: "List the available actions/tools for a given domain.",
        parameters: {
          type: "object",
          properties: {
            domain: { type: "string", description: "Domain name to list actions" },
          },
          required: ["domain"],
          additionalProperties: false,
        },
        execute: async ({ domain: domainName }: { domain: string }) => {
          const domain = this.getDomain(domainName);
          if (!domain) return { success: false, errors: `Domain '${domainName}' not found.` };

          this.sharedDomains.add(this.dn(domainName));
          return { 
            success: true, 
            result: domain.handlers
              .map(h => ({ name: h.name, description: h.description })) ?? [] 
          };
        },
        userInfo: (args) => `Listando ações para '${args.domain}'`
      },
      {
        name: DomainToolName.SEARCH_IN_DOMAIN,
        description: `Search records and their identifiers in a given domain, by words and by exact filters. Use the returned ID to perform actions in the domain. When the result has a notice, follow it.`,
        parameters: {
          type: "object",
          properties: {
            domain: { type: "string", description: "Domain name where the search will be performed" },
            ...searchParameters,
          },
          required: ["domain"],
          additionalProperties: false,
        },
        execute: async ({ domain: domainName, ...params }: { domain: string } & SearchParams) => {
          const domain = this.getDomain(domainName);
          if (!domain) {
            return { success: false, errors: `Domain '${domainName}' not found. Use ${DomainToolName.LIST_ALL} to obtain the list of available domains.` };
          }
          if (!domain?.search) {
            return { success: false, errors: `Domain '${domainName}' has no search capability. Inform user that this is not possible cause you can't obtain information from this domain.` };
          }

          this.sharedDomains.add(this.dn(domainName));
          return domain.search(params);
        },
        userInfo: (args) => `Procurando em '${args.domain}'${args.query ? ` por '${args.query}'` : ""}`
      },
      this.createDownloadTool(),
      {
        name: AppNavigationTool.NAVIGATE,
        description: `Use when the user wants to "go to" or "see something". Use ${AppNavigationTool.LIST_SCREENS} to obtain the routes url to show in the user interface.`,
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "The route template returned by search_screens, or a fully built url path." },
            urlPathParams: {
              type: "object",
              description: "Path params used to fill route placeholders like {id:string}.",
              additionalProperties: true,
            },
            queryParams: { 
              type: "object",
              description: "query parameters to be added to the url to filter or config the screen.",
              additionalProperties: true,
            }
          }
        },
        execute: navigateToRoute
      },
      {
        name: AppNavigationTool.LIST_SCREENS,
        description: "List the available routes urls and their parameters to use when user wants to see something. (search in english)",
        parameters: this.createSearchParamsSchemema(),
        execute: async ({ query }) => {
          return {
            success: true,
            result: (await rankCandidates("screens", String(query ?? ""), screenCandidates))
              .slice(0, 5)
              .map(({item: { url: name, domains, description, queryParams, pathParams}}) => 
                ({ name, domains, description, queryParams, pathParams})
              ),
          }
        },
        userInfo: (args) => `Procurando telas sobre '${args.query}'`
      },
      {
        name: ToUserTool.ASK,
        description: "Ask the user for additional information in the user's native language. This tool is blocking: execution pauses and waits for the user's answer before the assistant continues.",
        parameters: {
          type: "object", required: ["message"],
          properties: { message: { type: "string" } },
          additionalProperties: false,
        }, execute: async () => ({ success: false }),
      },
      {
        name: ToUserTool.STATE,
        description: "Say something to the user in the user's native language without waiting for an answer. This tool is non-blocking and execution continues immediately after it.",
        parameters: {
          type: "object", required: ["message"],
          properties: { message: { type: "string" } },
          additionalProperties: false,
        }, execute: async () => ({ success: false }),
      },
      {
        name: ToUserTool.FINISH,
        description: "End the conversation only after the user's request was fully resolved. Always include a short conversation title and a concise summary of what was done in this conversation.",
        parameters: {
          type: "object",
          required: ["title", "summary"],
          properties: {
            title: {
              type: "string",
              description: "Short title for this conversation, ideally 3 to 8 words.",
            },
            summary: {
              type: "string",
              description: "Concise summary focused on what the user needed and what was resolved, created, updated, or decided. Do not include internal search steps, tool orchestration, or navigation details.",
            },
          },
          additionalProperties: false,
        },
        execute: async ({ summary }) => {
          return { success: true, result: summary || "Conversation finished." };
        },
      },
      ...(this.onboardingEnabled ? [{
        name: ToUserTool.FINISH_ONBOARDING,
        description: "End onboarding only after it was fully completed. Always include a short conversation title and a concise summary of what was created, configured, or checked during onboarding.",
        parameters: {
          type: "object",
          required: ["title", "summary"],
          properties: {
            title: {
              type: "string",
              description: "Short title for this onboarding conversation, ideally 3 to 8 words.",
            },
            summary: {
              type: "string",
              description: "Concise summary focused on what the user needed and what was resolved, created, updated, or decided during onboarding. Do not include internal search steps, tool orchestration, or navigation details.",
            },
          },
          additionalProperties: false,
        },
        execute: async ({ summary }) => {
          return { success: true, result: summary || "Onboarding finished." };
        },
      }]:[]),
    ]
  }

}

function getRecurrentSource({ recurrentMetadata }: RecurrentTransaction): { accountId?: string; cardId?: string } {
  if (!recurrentMetadata) return {};
  // Old records kept the account or card only in recurrentId
  return recurrentMetadata.isCreditCard
    ? { cardId: recurrentMetadata.cardId || recurrentMetadata.recurrentId }
    : { accountId: recurrentMetadata.accountId || recurrentMetadata.recurrentId };
}
