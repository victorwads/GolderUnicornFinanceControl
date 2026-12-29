import { BaseRepository } from "@repositories";
import type { Category } from "../Category";
import { DocumentModel } from "../DocumentModel";
import { INTERNAL_CATEGORY_IDS } from "../internalCategories";
import { Result } from ".";
import { parseLocalDate } from "@utils/LocalDate";

export type RawData<M> = Partial<{
  [field in keyof M]: unknown;
}>;

export default class ModelContext<Model extends DocumentModel> {
  constructor(
    public readonly modelClass: new (...args: any[]) => Model,
    public readonly update: boolean = false,
    /** See ModelMetadata.aiToolCreator.clearable. */
    private readonly clearable: readonly string[] = [],
    public readonly errors: string[] = [],
    public data: RawData<Model> = {}
  ) {}

  ensureUnique = (
    fieldNames: (keyof Model)[],
    repo: BaseRepository<Model>,
    values: unknown[],
    options?: {
      ignoreId?: unknown;
    }
  ) => {
    if (!values.length) return;
    const ignoreId = options?.ignoreId == null ? null : String(options.ignoreId);
    const value = values.map((v) => normalizeUniqueValue(v)).join("|");

    const existing = repo.getCache().find((item: any) =>
      String(item.id) !== ignoreId &&
      fieldNames.map((field) => normalizeUniqueValue(item[field])).join("|") === value
    );
    if (existing) {
      this.errors.push(`The item with ${
        fieldNames.map((field) => `${field as string}=${normalizeUniqueValue(existing[field])}`).join(", ")
      } already exists with id ${existing.id}, use this Id to update it.`);
    }
  }

  /** An explicit null in an update clears the field, only when the model allows it to be empty. */
  private isClearing(fieldName: (keyof Model) | null, value: unknown): boolean {
    if (value !== null || !this.update) return false;
    if (fieldName && this.clearable.includes(String(fieldName))) this.data[fieldName] = null;
    else this.errors.push(`${fieldName ? `Field ${String(fieldName)}` : "One of the fields sent as null"} cannot be left empty`);
    return true;
  }

  assignNumber = (fieldName: (keyof Model) | null, value: unknown, min?: number, max?: number): number | undefined => {
    if (this.isClearing(fieldName, value)) return;
    if (!value && value !== 0) return;
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue)) {
      this.errors.push(`Invalid number for field ${fieldName as string}`);
      return;
    } else {
      if (min !== undefined && numberValue < min) {
        this.errors.push(`Number for field ${fieldName as string} must be at least ${min}`);
        return;
      }
      if (max !== undefined && numberValue > max) {
        this.errors.push(`Number for field ${fieldName as string} must be at most ${max}`);
        return;
      }
      if (fieldName) this.data[fieldName] = numberValue;
    }
    return numberValue;
  };

  assignString = (fieldName: keyof Model, value: unknown) => {
    if (this.isClearing(fieldName, value)) return;
    if (!value || String(value).trim().length === 0) return;
    this.data[fieldName] = String(value).trim();
  };

  assignColor = (fieldName: keyof Model, value: unknown) => {
    if (this.isClearing(fieldName, value)) return;
    if (value === undefined || value === null || value === "") return;
    if (!/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/.test(String(value))) {
        this.errors.push(`Invalid color for field ${fieldName as string}`);
    } else {
      this.data[fieldName] = String(value);
    }
  }

  assignEnum = (fieldName: keyof Model, values: string[], value: unknown) => {
    if (this.isClearing(fieldName, value)) return;
    if (!value) return;
    value = String(value);
    if (values.includes(value as string)) {
      this.data[fieldName] = value;
    } else {
      this.errors.push(`Invalid enum value for field ${fieldName as string}. Valid values are: ${values.join(", ")}`);
    }
  };

  assignBoolean = (fieldName: keyof Model, value: unknown) => {
    if (this.isClearing(fieldName, value)) return;
    if (value === null || value === undefined) return;
    if (typeof value === "boolean") {
      this.data[fieldName] = value;
      return;
    } else if (typeof value === "string") {
      const lower = value.toLowerCase();
      if (lower === "true") {
        this.data[fieldName] = true;
        return;
      } else if (lower === "false") {
        this.data[fieldName] = false;
        return;
      }
    }
    this.errors.push(`Invalid boolean for field ${fieldName as string}`);
  };

  assignDate = (fieldName: keyof Model, input: unknown) => {
    if (this.isClearing(fieldName, input)) return;
    if (!input || String(input).trim().length === 0) return;

    return this.validateDateFormat(fieldName, String(input));
  };

  assignId = <AssignModel extends DocumentModel>(
    fieldName: (keyof Model) | null,
    repo: BaseRepository<AssignModel>,
    id: unknown
  ): AssignModel | undefined => {
    if (this.isClearing(fieldName, id)) return;
    if (!id) return;
    id = String(id);
    const item = repo.getLocalById(id as string);
    if (item && !item._deletedAt) {
      if (fieldName) { this.data[fieldName] = id; }
      return item;
    } else {
      this.errors.push(`Invalid identifier '${id}' for ${repo.entityName}. use the tools to search for a valid id.`);
    }
  };

  assignCategory = (fieldName: keyof Model, repo: BaseRepository<Category>, id: unknown) => {
    if (id && INTERNAL_CATEGORY_IDS.includes(String(id))) {
      this.errors.push(`Category '${id}' is used only by the app itself. Choose another one or leave it empty.`);
      return;
    }
    return this.assignId(fieldName, repo, id);
  };

  toResult = (
    createBaseModel?: () => RawData<Model>
  ): Result<RawData<Model> | Model> => {
    if (this.errors.length > 0) {
      return { success: false, errors: this.errors };
    }
    if (!this.update) {
      this.data = { ...createBaseModel?.(), ...this.data };
    }

    return {
      success: true,
      result: this.update
        ? this.data
        : (Object.assign(new this.modelClass(), this.data) as Model),
    };
  };

  private validateDateFormat(fieldName: keyof Model, input: string) {
    const date = parseLocalDate(input.trim());
    if (!date) {
      this.errors.push(`Invalid date '${input}' for field ${fieldName as string}. Use an existing local date as YYYY-MM-DDTHH:mm or YYYY-MM-DD, without timezone`);
    } else {
      this.data[fieldName] = date;
    }
  }
}

function normalizeUniqueValue(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLocaleLowerCase();
}
