import type { ChatCompletionFunctionTool } from "openai/resources/index";

import type { AssistantToolDefinition, MutationPlan } from "./types";
import { ChangePreview, fingerprint, isSameValue, toAssistantFields, type Fields } from "./changePreview";
import { searchDomain, type SearchParams, type SearchSource } from "./domainSearch";

import type { BaseRepository, RepoName, Repositories, WriteState } from "@repositories";
import {
  ModelMetadata,
  Result,
  DocumentModel,
  InvoiceTransaction,
  RegistryType,
  TransferTransaction,
  validateRequiredFields
} from "@models";

const ignoredRepos: RepoName[] = [
  'products', 'groceries', 'user'//, 'resourcesUse', 'aiCalls', 'creditCardsInvoices'
];
const LINKED_REPOSITORIES: RepoName[] = ['accountTransactions', 'creditCardsTransactions', 'recurrentTransactions'];
const INTERNAL_CATEGORIES: string[] = [InvoiceTransaction.categoryId, TransferTransaction.categoryId];
const CHANGED_MEANWHILE: Result<never> = {
  success: false,
  errors: "The record changed while waiting for the confirmation. Nothing was saved. Search it again and call this tool with the current data.",
};
export const emptyParamsSchema = { type: "object", properties: {  }, additionalProperties: false,};

export abstract class AssistantToolsBase {
  private baseDefinitions: AssistantToolDefinition[] = [];
  private toolMap: Map<string, AssistantToolDefinition> = new Map();
  private domains: Domain<any>[] = []
  public sharedDomains: Set<string> = new Set<string>();
  /** Called when a write reported as pending is later refused by the server. */
  public onWriteRejected?: () => void;
  private pendingWrites: Set<string> = new Set();
  private watchedRepositories: Set<unknown> = new Set();

  constructor(
    protected readonly repositories: Repositories,
    
  ) {
    this.resetDomains();
  }

  /** Definitions can be created again, so the handlers must start empty or they would repeat. */
  protected resetDomains() {
    this.domains = Object.entries(this.repositories)
      .filter(([key]) => !ignoredRepos.includes(key as RepoName)) 
      .map(([name, repository]) => {
        const repoName = name as RepoName;
        return {
          name: repoName,
          handlers: []
        };
      });
  }

  protected setDefinitions(definitions: AssistantToolDefinition[]) {
    this.baseDefinitions = definitions;
    this.toolMap = new Map([
      ...this.baseDefinitions.map((tool) => [tool.name, tool]),
      ...this.domains
        .flatMap(d => Object.values(d.handlers)
        .map(tool => [tool.name, tool]))
    ] as [string, AssistantToolDefinition][]);
  }


  buildToolSchema(): ChatCompletionFunctionTool[] {
    const domains = Array.from(this.sharedDomains).map(d => this.dn(d));
    return [
      ...this.baseDefinitions,
      ...this.domains
        .filter(d => domains.includes(this.dn(d.name)))
        .flatMap(d => Object.values(d.handlers))
    ].map((tool) => ({
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
  }

  getToolUserInfo(
    name: string,
    args: Record<string, unknown>,
    result?: unknown
  ): string | undefined {
    const tool = this.toolMap.get(name);
    return tool?.userInfo ? tool.userInfo(normalizeToolArgs(args), result) : undefined;
  }

  async execute(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Result<unknown>> {
    const tool = this.toolMap.get(name);
    if (!tool) return { success: false, errors: `Tool '${name}' not found.` }

    return tool.execute(normalizeToolArgs(args));
  }

  /** Validates a write without doing it. Returns undefined for tools that do not write user data. */
  async prepare(name: string, args: Record<string, unknown>): Promise<Result<MutationPlan> | undefined> {
    return this.toolMap.get(name)?.prepare?.(normalizeToolArgs(args));
  }

  /** Tools of the domains in use belong to one conversation and must not leak to the next. */
  public useDomains(domains: string[]) {
    this.sharedDomains = new Set(domains.map((domain) => this.dn(domain)));
  }

  protected getRepository<T extends DocumentModel>(name: RepoName): BaseRepository<T> {
    return this.repositories[name] as unknown as BaseRepository<T>;
  }

  protected createFromMetadata<T extends DocumentModel>(
    {aiToolCreator, from}: ModelMetadata<T & any>,
    repoName: RepoName,
    customName?: string
  ) {
    const name = customName || repoName;
    const optional = Object.keys(aiToolCreator.properties).filter((field) => !(aiToolCreator.required as string[]).includes(field));
    const notFound = (id: unknown): Result<never> => ({ success: false, errors: `${name} with id '${id}' not found. Use ${DomainToolName.SEARCH_IN_DOMAIN} to obtain the ID.` });
    const unknownFields = (args: Fields, allowed: string[]) => Object.keys(args)
      .filter((field) => !allowed.includes(field))
      .map((field) => `Field '${field}' is not supported by ${name}.`);

    const creator = this.createMutation({
      name: name + '_create',
      description: aiToolCreator.description,
      parameters: {
        type: "object",
        properties: aiToolCreator.properties,
        required: aiToolCreator.required,
        additionalProperties: false,
      },
      userInfo: (_, result) => result ? describeResult(`Criado ${name}`, result) : undefined,
    }, async (args) => {
      const errors = unknownFields(args, Object.keys(aiToolCreator.properties));
      if (errors.length) return { success: false, errors };

      const validatedFields = validateRequiredFields(args, aiToolCreator.required);
      if (!validatedFields.success) return validatedFields;

      const repository = this.getRepository<T>(repoName);
      await this.waitForReferences(repoName);
      const result = from(args as any, this.repositories);
      if (!result.success) return result;

      const isList = Array.isArray(result.result);
      const items: T[] = isList ? result.result as T[] : [result.result as T];
      items.forEach((item) => { item.id = repository.newId(); });

      return { success: true, result: {
        effect: "create",
        question: new ChangePreview(this.repositories, repoName).create(items[0] as unknown as Fields),
        commit: () => this.write(repository, items.map(({ id }) => id), () => repository.saveAll(items), () => {
          const saved = items.map((item) => toAssistantFields(item as unknown as Fields));
          return isList ? saved : saved[0];
        }),
      } };
    });

    const deletor = this.createMutation({
      name: repoName + '_delete_by_id',
      description: `Delete an existing ${name} by its identifier. Use ${DomainToolName.SEARCH_IN_DOMAIN} to obtain the ID.`,
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: `${name} identifier to delete an existing item. Use ${DomainToolName.SEARCH_IN_DOMAIN} to obtain the ID.`,
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      userInfo: (_, result) => result ? `Registro excluído com sucesso` : undefined,
    }, async (args) => {
      const repository = this.getRepository<T>(repoName);
      await this.waitForReferences(repoName, ...LINKED_REPOSITORIES);
      const id = String(args.id);
      const item = this.findExisting(repository, id);
      if (!item) return notFound(args.id);

      const blocked = getProtectionError(repoName, item);
      if (blocked) return { success: false, errors: blocked };

      const linked = this.countLinked(repoName, id);
      const linkedTotal = linked.reduce((sum, { count }) => sum + count, 0);
      const isCurrent = this.trackChanges(repository, item, () => String(this.countLinkedTotal(repoName, id)));
      return { success: true, result: {
        effect: "delete",
        question: new ChangePreview(this.repositories, repoName).delete(item as unknown as Fields, linked),
        commit: async () => isCurrent() ? this.write(repository, [id], () => repository.delete(id), () => linkedTotal > 0
          ? `Registro excluído. ${linkedTotal} linked records were kept.`
          : "Registro excluído") : CHANGED_MEANWHILE,
      } };
    });

    const updator = this.createMutation({
      name: name + '_update',
      description: `Update an existing ${name}. Send the 'id' and only the fields to change. Send null to clear an optional field. Use ${DomainToolName.SEARCH_IN_DOMAIN} to obtain the ID.`,
      parameters: {
        type: "object",
        properties: {
          ...Object.fromEntries(Object.entries(aiToolCreator.properties).map(([field, schema]) => [
            field,
            optional.includes(field) && schema && schema.type !== "boolean" ? { ...schema, type: [schema.type, "null"] } : schema,
          ])),
          id: {
            type: "string",
            description: `${name} identifier to update an existing item. Use ${DomainToolName.SEARCH_IN_DOMAIN} to obtain the ID.`,
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      userInfo: (_, result) => result ? describeResult(`Atualizei ${name}`, result) : undefined,
    }, async (args) => {
      const repository = this.getRepository<T>(repoName);
      if (!args.id) return { success: false, errors: `Field 'id' is required to update a ${name}. Use ${DomainToolName.SEARCH_IN_DOMAIN} to obtain the ID.` };
      const errors = [
        ...unknownFields(args, ["id", ...Object.keys(aiToolCreator.properties)]),
        ...(aiToolCreator.required as string[]).filter((field) => args[field] === null).map((field) => `Field '${field}' is required and cannot be cleared.`),
      ];
      if (errors.length) return { success: false, errors };

      await this.waitForReferences(repoName);
      const id = String(args.id);
      const item = this.findExisting(repository, id);
      if (!item) return notFound(args.id);

      const blocked = getProtectionError(repoName, item);
      if (blocked) return { success: false, errors: blocked };

      const result = from({ ...args, id } as any, this.repositories, true, item as any);
      if (!result.success) return result;
      if (Array.isArray(result.result)) return { success: false, errors: `${name} cannot be updated by the assistant yet.` };

      const before = { ...item } as unknown as Fields;
      const changed = Object.entries(result.result as Fields)
        .filter(([field, value]) => field !== "id" && value !== undefined && !isSameValue(before[field], value));
      if (!changed.length) {
        return { success: false, errors: "Nothing to update: no field was sent or the record already has these values. Nothing was saved." };
      }

      const update: Fields = Object.fromEntries(changed);
      const after = { ...before, ...update };
      const fields = Object.keys(update);
      const isCurrent = this.trackChanges(repository, item);
      return { success: true, result: {
        effect: "update",
        question: new ChangePreview(this.repositories, repoName).update(before, after, fields),
        commit: async () => isCurrent() ? this.write(
          repository, [id],
          () => repository.saveAll([{ ...update, id } as unknown as T], { merge: true }),
          () => ({ ...toAssistantFields(after, fields), id }),
        ) : CHANGED_MEANWHILE,
      } };
    });

    this.registerDomainAction(name, creator);
    this.registerDomainAction(name, updator);
    // Alternative models share the repository, whose counter and deletion are already registered
    if (customName) return;

    this.registerDomainAction(name, deletor);
    this.registerDomainAction(name, {
      name: repoName + '_count',
      description: `Count the number of ${name} items the user has registered in this domain.`,
      parameters: emptyParamsSchema,
      execute: async () => {
        const repository = this.getRepository<T>(repoName);
        await repository.waitUntilReady();
        return { success: true, result: {
          count: repository.getCache().length,
          someRandomItems: repository.getCache().sort(() => 0.5 - Math.random())
            .slice(0, 3).map(item => ({ id: item.id, info: (item.name||item.description) }))
        } }
      }
    });
  }

  private createMutation(
    definition: Omit<AssistantToolDefinition, "execute" | "prepare">,
    prepare: (args: Fields) => Promise<Result<MutationPlan>>
  ): AssistantToolDefinition {
    return {
      ...definition,
      prepare,
      execute: async (args) => {
        const plan = await prepare(args);
        return plan.success ? plan.result.commit() : plan;
      },
    };
  }

  /** Only reports success after the server, or the offline queue, accepted the write. */
  private async write<T extends DocumentModel>(
    repository: BaseRepository<T>,
    ids: string[],
    save: () => Promise<WriteState>,
    toResult: () => unknown
  ): Promise<Result<unknown>> {
    try {
      const state = await save();
      if (state !== "pending") return { success: true, result: toResult() };

      this.watchPendingWrite(repository, ids);
      return { success: true, result: toResult(), notice: "Saved on this device and waiting for the connection to sync." };
    } catch (error) {
      return { success: false, errors: `Nothing was saved, the write was refused: ${error instanceof Error ? error.message : error}` };
    }
  }

  private watchPendingWrite(repository: BaseRepository<any>, ids: string[]) {
    ids.forEach((id) => this.pendingWrites.add(id));
    if (this.watchedRepositories.has(repository)) return;

    this.watchedRepositories.add(repository);
    repository.addWriteRejectedListener((rejected) => {
      const own = rejected.filter((id) => this.pendingWrites.delete(id));
      if (own.length) this.onWriteRejected?.();
    });
  }

  private findExisting<T extends DocumentModel>(repository: BaseRepository<T>, id: string): T | undefined {
    const item = repository.getLocalById(id);
    return item && !item._deletedAt ? item : undefined;
  }

  /** The user accepts what was shown, so the write is refused if the record is no longer the same. */
  private trackChanges<T extends DocumentModel>(repository: BaseRepository<T>, item: T, extra: () => string = () => ""): () => boolean {
    const shown = fingerprint(item) + extra();
    return () => {
      const current = this.findExisting(repository, item.id);
      return !!current && fingerprint(current) + extra() === shown;
    };
  }

  private async waitForReferences(...names: RepoName[]) {
    const all = new Set<RepoName>(["accounts", "banks", "categories", "creditCards", ...names]);
    await Promise.all(Array.from(all, (name) => this.repositories[name].waitUntilReady()));
  }

  private countLinked(repoName: RepoName, id: string): { entity: string; count: number }[] {
    const { accountTransactions, creditCardsTransactions, recurrentTransactions, creditCards, categories } = this.repositories;
    const count = <T>(items: T[], matches: (item: T) => boolean) => items.filter(matches).length;
    const recurrentOf = (field: "accountId" | "cardId") => count(
      recurrentTransactions.getCache(),
      ({ recurrentMetadata }) => (recurrentMetadata as unknown as Fields | undefined)?.[field] === id
    );

    switch (repoName) {
      case "accounts": return [
        { entity: "accountTransactions", count: count(accountTransactions.getCache(), ({ accountId }) => accountId === id) },
        { entity: "recurrentTransactions", count: recurrentOf("accountId") },
        { entity: "creditCards", count: count(creditCards.getCache(), ({ accountId }) => accountId === id) },
      ];
      case "creditCards": return [
        { entity: "creditCardsTransactions", count: count(creditCardsTransactions.getCache(), ({ cardId }) => cardId === id) },
        { entity: "recurrentTransactions", count: recurrentOf("cardId") },
      ];
      case "categories": return [
        { entity: "accountTransactions", count: count(accountTransactions.getCache(), ({ categoryId }) => categoryId === id) },
        { entity: "creditCardsTransactions", count: count(creditCardsTransactions.getCache(), ({ categoryId }) => categoryId === id) },
        { entity: "recurrentTransactions", count: count(recurrentTransactions.getCache(), ({ categoryId }) => categoryId === id) },
        { entity: "categories", count: count(categories.getCache(), ({ parentId }) => parentId === id) },
      ];
      default: return [];
    }
  }

  private countLinkedTotal(repoName: RepoName, id: string): number {
    return this.countLinked(repoName, id).reduce((sum, { count }) => sum + count, 0);
  }

  protected registerDomainAction(repoName: string, action: AssistantToolDefinition) {
    let domain = this.getDomain(repoName);
    if(!domain) {
      domain = { name: repoName, handlers: [] };
      this.domains.push(domain);
    }
    domain.handlers.push(action);
  }

  protected registerSearch<M extends DocumentModel>(
    repositoryName: RepoName,
    source: Omit<SearchSource<M>, "domain" | "items" | "expandCategory"> & { include?: (item: M) => boolean }
  ) {
    const domain = this.getDomain(repositoryName);
    if (!domain) throw new Error(`Domain '${repositoryName}' not found to register search.`);

    const { include = () => true, ...rest } = source;
    domain.search = async (params) => {
      await this.waitForReferences(repositoryName);
      return searchDomain({
        ...rest,
        domain: repositoryName,
        items: this.getRepository<M>(repositoryName).getCache().filter(include),
        expandCategory: (id) => [
          id, ...this.repositories.categories.getCache().filter(({ parentId }) => parentId === id).map((child) => child.id),
        ],
      }, params);
    }
  }

  protected createSearchParamsSchemema(userInfoDescription?: string) {
    return {
      type: "object",
      properties: {
        query: { type: "string", description: "Termo de busca nome ou características" },
        ...(userInfoDescription ? { userInfo: { type: "string", description: userInfoDescription } } : {})
      },
      required: ["query", ...(userInfoDescription ? ["userInfo"] : [])],
      additionalProperties: false,
    };
  }

  protected dn(name: string) {
    return String(name).toLowerCase().replace(/([^a-z0-9]+)/g, '');
  }

  protected getDomainNames() {
    return this.domains.map(d => d.name);
  }

  protected getDomain(name: string): Domain<any> | undefined {
    name = this.dn(name);
    return this.domains.find(d => this.dn(d.name) === name);
  }

  protected abstract createDefinitions(): AssistantToolDefinition[] 

}

export enum ToUserTool {
  FINISH = "finish_conversation",
  FINISH_ONBOARDING = "finish_onboarding",
  ASK = "ask_to_user",
  STATE = "state_to_user",
  /** @deprecated Legacy blocking ask tool kept only for backwards compatibility with old assistant histories. */
  LEGACY_SAY = "say_to_user",
};
export enum DomainToolName {
  LIST_ALL = "list_domains",
  LIST_ACTIONS = "list_domain_actions",
  SEARCH_IN_DOMAIN = "search_id_in_domain",
  LIST_ICONS = "search_icon_by_name",
}

function normalizeToolArgs<T>(value: T): T {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return (trimmed.length === 0 ? undefined : trimmed) as T;
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeToolArgs(item))
      .filter((item) => item !== undefined) as T;
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, item]) => [key, normalizeToolArgs(item)])
        .filter(([, item]) => item !== undefined)
    ) as T;
  }

  return value;
}

function getProtectionError(repoName: RepoName, item: DocumentModel): string | undefined {
  if (repoName === "categories" && INTERNAL_CATEGORIES.includes(item.id)) {
    return "This category is used internally by the app and cannot be changed or deleted.";
  }
  if (repoName !== "accountTransactions") return undefined;

  const { transfer, type, categoryId } = item as unknown as Fields;
  if (transfer || type === RegistryType.TRANSFER || categoryId === TransferTransaction.categoryId) {
    return "This record is one side of a transfer. Changing or deleting only one side would break the balances, so the assistant cannot do it. Tell the user and offer to open the transfer in /timeline/entry/transfer/{id:string}, where both sides are edited together.";
  }
  return undefined;
}

function describeResult(title: string, result: unknown): string {
  if (typeof result === "string") return result;
  const [first] = Array.isArray(result) ? result : [result];
  return [title, ...Object.entries(first ?? {}).map(([key, value]) => `- ${key}: ${JSON.stringify(value, null, 2)}`)].join("\n");
}

export type DomainAction<T = string> = T;
export type Domain<Name extends RepoName> = {
  name: Name;
  search?: (params: SearchParams) => Promise<Result<unknown[]>>;
  handlers: AssistantToolDefinition[];
}
