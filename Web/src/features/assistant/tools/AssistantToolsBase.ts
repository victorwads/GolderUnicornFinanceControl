import type { ChatCompletionFunctionTool } from "openai/resources/index";

import { DOWNLOAD_HISTORY, type AssistantToolDefinition, type MutationPlan } from "./types";
import { fingerprint, isTransferSide, RECORD_LINKS } from "@features/record-deletion/services/recordRules";
import { ChangePreview, describeDownload, formatInvoice, isSameValue, keepsInvoice, toAssistantFields, type Fields } from "./changePreview";
import { describeMissing, downloadHistory, findRecord, readRecords, type Coverage } from "./records";
import { searchDomain, type SearchParams, type SearchSource } from "./domainSearch";

import type { BaseRepository, RepoName, Repositories, WriteState } from "@repositories";
import { parseLocalDate } from "@utils/LocalDate";
import { ALL_TIME } from "../../../data/repositories/coverage";
import {
  ModelMetadata,
  Result,
  DocumentModel,
  INTERNAL_CATEGORY_IDS,
  validateRequiredFields,
  type WithInvoiceTime
} from "@models";

const ignoredRepos: RepoName[] = [
  'products', 'groceries', 'user'//, 'resourcesUse', 'aiCalls', 'creditCardsInvoices'
];
const CHANGED_MEANWHILE: Result<never> = {
  success: false,
  errors: "The record changed while waiting for the confirmation. Nothing was saved. Search it again and call this tool with the current data.",
};
const NOT_ON_DEVICE: Result<never> = {
  success: false,
  errors: "This record is not on this device and could not be read from the server, probably because there is no connection. It may exist. Nothing was changed: tell the user to connect and try again.",
};
const HISTORY_DOMAINS: RepoName[] = ["accountTransactions", "creditCardsTransactions", "creditCardsInvoices"];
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


  buildToolSchema(scope: "in_use" | "all" = "in_use"): ChatCompletionFunctionTool[] {
    const domains = Array.from(this.sharedDomains).map(d => this.dn(d));
    return [
      ...this.baseDefinitions,
      ...this.domains
        .filter(d => scope === "all" || domains.includes(this.dn(d.name)))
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
    const clearable = (aiToolCreator.clearable ?? []) as string[];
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
      await this.waitForReferences();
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
      await this.waitForReferences();
      const id = String(args.id);
      const found = await findRecord<T>(this.repositories, repoName, id);
      if (found.status !== "found") return found.status === "unknown" ? NOT_ON_DEVICE : notFound(args.id);
      const { item } = found;

      const blocked = getProtectionError(repoName, item);
      if (blocked) return { success: false, errors: blocked };

      const linked = await this.countLinked(repoName, id);
      const unchecked = linked.filter(({ coverage }) => !coverage.complete);
      if (unchecked.length) return { success: false, errors: describeUncheckedLinks(unchecked) };
      const linkedTotal = linked.reduce((sum, { count }) => sum + count, 0);
      const isCurrent = await this.trackChanges(repoName, item, async () => JSON.stringify(await this.countLinked(repoName, id)));
      return { success: true, result: {
        effect: "delete",
        question: new ChangePreview(this.repositories, repoName).delete(item as unknown as Fields, linked),
        // isCurrent() also repeats the check of the links: an incomplete one is not the same
        commit: async () => await isCurrent() ? this.write(repository, [id], () => repository.delete(id), () => linkedTotal > 0
          ? `Registro excluído. ${linkedTotal} linked records were kept.`
          : "Registro excluído") : CHANGED_MEANWHILE,
      } };
    });

    const updator = this.createMutation({
      name: name + '_update',
      description: `Update an existing ${name}. Send the 'id' and only the fields to change. Send null only to empty a field that accepts it. Use ${DomainToolName.SEARCH_IN_DOMAIN} to obtain the ID.`,
      parameters: {
        type: "object",
        properties: {
          ...Object.fromEntries(Object.entries(aiToolCreator.properties).map(([field, schema]) => [
            field,
            clearable.includes(field) && schema ? { ...schema, type: [schema.type, "null"] } : schema,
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
        ...Object.keys(args).filter((field) => args[field] === null && !clearable.includes(field)).map((field) => `Field '${field}' cannot be left empty.`),
      ];
      if (errors.length) return { success: false, errors };

      await this.waitForReferences();
      const id = String(args.id);
      const found = await findRecord<T>(this.repositories, repoName, id);
      if (found.status !== "found") return found.status === "unknown" ? NOT_ON_DEVICE : notFound(args.id);
      const { item } = found;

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
      const isCurrent = await this.trackChanges(repoName, item);
      return { success: true, result: {
        effect: "update",
        question: new ChangePreview(this.repositories, repoName).update(before, after, fields),
        commit: async () => await isCurrent() ? this.write(
          repository, [id],
          () => repository.saveAll([{ ...update, id } as unknown as T], { merge: true }),
          () => ({
            ...toAssistantFields(after, fields),
            ...(keepsInvoice(after, fields) ? { invoice: formatInvoice(after as unknown as WithInvoiceTime), invoiceKept: true } : {}),
            id,
          }),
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
        let count = 0;
        let sample: T[] = [];
        const pick = (items: T[]) => [...items].sort(() => 0.5 - Math.random()).slice(0, 3);
        const coverage = await readRecords<T>(this.repositories, repoName, (items) => {
          count += items.length;
          sample = pick([...sample, ...pick(items)]);
        });
        const someRandomItems = sample.map(item => ({ id: item.id, info: (item.name||item.description) }));
        if (coverage.complete) return { success: true, result: { count, someRandomItems } };
        return {
          success: true,
          result: { atLeast: count, someRandomItems },
          notice: `This is not the total. Only the history on this device was counted, not checked: ${describeMissing(coverage)}. Say "at least ${count}", and offer ${DOWNLOAD_HISTORY} if the user needs the total.`,
        };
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

  /** The user accepts what was shown, so the write is refused if the record is no longer the same. */
  private async trackChanges(
    repoName: RepoName,
    item: DocumentModel,
    extra: () => Promise<string> = async () => ""
  ): Promise<() => Promise<boolean>> {
    const shown = fingerprint(item) + await extra();
    return async () => {
      const current = await findRecord(this.repositories, repoName, item.id);
      return current.status === "found" && fingerprint(current.item) + await extra() === shown;
    };
  }

  /** Small collections that stay in memory and give names to the ids of the other records. */
  private async waitForReferences() {
    const names: RepoName[] = ["accounts", "banks", "categories", "creditCards"];
    await Promise.all(names.map((name) => this.repositories[name].waitUntilReady()));
  }

  private countLinked(repoName: RepoName, id: string): Promise<LinkedCount[]> {
    return Promise.all((RECORD_LINKS[repoName] ?? []).map(async ({ entity, pointsTo }) => {
      let count = 0;
      const coverage = await readRecords(this.repositories, entity, (items) => {
        count += items.filter((item) => pointsTo(item, id)).length;
      });
      return { entity, count, coverage };
    }));
  }

  protected createDownloadTool(): AssistantToolDefinition {
    return this.createMutation({
      name: DOWNLOAD_HISTORY,
      description: "Download from the server the history that is not on this device, so that a search, a count or a deletion can check everything. Use it only when a previous result said that part of the history was not checked. The app asks the user to accept it.",
      parameters: {
        type: "object",
        properties: {
          domains: { type: "array", items: { type: "string", enum: HISTORY_DOMAINS }, minItems: 1, description: "Domains to download." },
          from: { type: "string", description: "First local day, YYYY-MM-DD. Omit it for the whole history, required to delete an account, card or category." },
          to: { type: "string", description: "Last local day, inclusive, YYYY-MM-DD." },
        },
        required: ["domains"],
        additionalProperties: false,
      },
    }, async ({ domains, from, to }) => {
      const names = HISTORY_DOMAINS.filter((name) => Array.isArray(domains) && domains.some((domain) => this.dn(String(domain)) === this.dn(name)));
      const start = from === undefined ? ALL_TIME.start : parseLocalDate(String(from).slice(0, 10));
      const end = to === undefined ? ALL_TIME.end : parseLocalDate(String(to).slice(0, 10));
      if (!names.length) return { success: false, errors: `'domains' must have at least one of: ${HISTORY_DOMAINS.join(", ")}.` };
      if (!start || !end || start > end) return { success: false, errors: "'from' and 'to' must be existing days, YYYY-MM-DD, in order." };
      if (to !== undefined) end.setHours(23, 59, 59, 999);

      const isWhole = from === undefined;
      return { success: true, result: {
        effect: "download",
        question: describeDownload(names, isWhole ? undefined : { from: start, to: to === undefined ? new Date() : end }),
        commit: async (signal) => {
          for (const name of names) {
            const coverage = await downloadHistory(this.repositories, name, { start, end }, signal);
            if (coverage.complete) continue;
            return { success: false, errors: `The history of ${name} is still incomplete, not downloaded: ${describeMissing(coverage)}. The device may be offline. Tell the user; do not treat what is missing as nonexistent.` };
          }
          return { success: true, result: "History downloaded. Repeat the search, count or deletion." };
        },
      } };
    });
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
    source: Omit<SearchSource<M>, "domain" | "read" | "expandCategory">
  ) {
    const domain = this.getDomain(repositoryName);
    if (!domain) throw new Error(`Domain '${repositoryName}' not found to register search.`);

    domain.search = async (params) => {
      await this.waitForReferences();
      return searchDomain({
        ...source,
        domain: repositoryName,
        read: (visit, range) => readRecords<M>(this.repositories, repositoryName, visit, range),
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
  if (repoName === "categories" && INTERNAL_CATEGORY_IDS.includes(item.id)) {
    return "This category is used internally by the app and cannot be changed or deleted.";
  }
  if (repoName !== "accountTransactions") return undefined;

  // The category alone does not make a transfer: a common entry with it can be corrected
  if (isTransferSide(item)) {
    return "This record is one side of a transfer. Changing or deleting only one side would break the balances, so the assistant cannot do it. Tell the user and offer to open the transfer in /timeline/entry/transfer/{id:string}, where both sides are edited together.";
  }
  return undefined;
}

function describeUncheckedLinks(unchecked: LinkedCount[]): string {
  const missing = unchecked.map(({ entity, coverage }) => `${entity} (${describeMissing(coverage)})`).join("; ");
  return `Not deleted: it is not possible to know every record linked to it, because part of the history was not checked: ${missing}. Explain this to the user. To continue, call ${DOWNLOAD_HISTORY} with domains [${unchecked.map(({ entity }) => entity).join(", ")}] and no period, and then delete again. If the download fails, it cannot be deleted now.`;
}

function describeResult(title: string, result: unknown): string {
  if (typeof result === "string") return result;
  const [first] = Array.isArray(result) ? result : [result];
  return [title, ...Object.entries(first ?? {}).map(([key, value]) => `- ${key}: ${JSON.stringify(value, null, 2)}`)].join("\n");
}

interface LinkedCount {
  entity: RepoName;
  count: number;
  coverage: Coverage;
}

export type DomainAction<T = string> = T;
export type Domain<Name extends RepoName> = {
  name: Name;
  search?: (params: SearchParams) => Promise<Result<unknown[]>>;
  handlers: AssistantToolDefinition[];
}
