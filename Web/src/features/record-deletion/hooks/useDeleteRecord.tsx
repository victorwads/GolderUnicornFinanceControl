import { useRef, useState } from "react";

import { ToastAction } from "@components/ui/toast";
import { toast } from "@hooks/use-toast";
import type { DeleteRecordViewModel, DeletionDialog } from "@layouts/transactions/DeleteRecord";
import getRepositories from "@repositories";
import type { WriteState } from "@repositories";

import { UNDOABLE_KINDS, type DeletionKind, type DeletionPlan, type DeletionScope } from "../models/deletion";
import { DELETION_REPOSITORY, planDeletion } from "../services/planDeletion";

/** Long enough to read the message and reach the undo button. */
const UNDO_DURATION_MS = 10_000;

/** The dialog keeps the whole plan, whose fingerprint the view does not need. */
type Dialog = DeletionDialog & { plan?: DeletionPlan };

/** Deleting from an edit screen. Undefined while there is no stored record to delete. */
export function useDeleteRecord(kind: DeletionKind, id: string | undefined, onDeleted: () => void): DeleteRecordViewModel | undefined {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const busy = useRef(false);
  /** Answers that arrive after the dialog was closed or reopened are dropped. */
  const request = useRef(0);

  if (!id) return undefined;

  const plan = () => planDeletion(getRepositories(), kind, id);
  const canUndo = UNDOABLE_KINDS.includes(kind);

  async function open() {
    const current = ++request.current;
    setDialog({});
    try {
      const next = await plan();
      if (request.current === current) setDialog({ plan: next });
    } catch (error) {
      console.error("Could not check what can be deleted", error);
      if (request.current === current) setDialog({ error: "checkFailed" });
    }
  }

  function close() {
    if (busy.current) return;
    request.current++;
    setDialog(null);
  }

  /** Runs one write at a time, so that a double click writes once. */
  async function write(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setIsBusy(true);
    try {
      await action();
    } catch (error) {
      console.error("Could not delete", error);
      setDialog((current) => current && { ...current, error: "deleteFailed" });
    } finally {
      busy.current = false;
      setIsBusy(false);
    }
  }

  const confirm = (scope: DeletionScope) => write(async () => {
    const shown = dialog?.plan;
    if (shown?.status !== "ready") return;
    // Another tab or device may have changed it while the question was open
    const fresh = await plan();
    const option = fresh.status === "ready" && fresh.fingerprint === shown.fingerprint
      ? fresh.options.find((candidate) => candidate.scope === scope)
      : undefined;
    if (!option) {
      setDialog({ plan: fresh, error: "changed" });
      return;
    }
    const repository = getRepositories()[DELETION_REPOSITORY[kind]];
    const state = await repository.deleteMany(option.ids);
    setDialog(null);
    announce(
      Lang.recordDeletion.deleted, state,
      canUndo ? () => repository.restore(option.ids) : undefined,
    );
    onDeleted();
  });

  const archive = () => write(async () => {
    const repository = getRepositories()[DELETION_REPOSITORY[kind] as "accounts" | "creditCards"];
    await repository.set({ id, archived: true }, true);
    setDialog(null);
    announce(kind === "creditCard" ? Lang.recordDeletion.cardArchived : Lang.recordDeletion.archived, "synced", async () => {
      await repository.set({ id, archived: false }, true);
      return "synced";
    });
    onDeleted();
  });

  const current = dialog?.plan;
  const canArchive = (kind === "account" || kind === "creditCard") && current?.status === "blocked" && current.reason === "linked";

  return { kind, canUndo, dialog, isBusy, open, close, confirm, archive: canArchive ? archive : undefined };
}

/** The message outlives the screen, which closes right after the deletion. */
function announce(title: string, state: WriteState, undo?: () => Promise<WriteState>) {
  let isUndone = false;
  const onUndo = async () => {
    if (isUndone || !undo) return;
    isUndone = true;
    try {
      const restored = await undo();
      toast({ title: Lang.recordDeletion.restored, description: restored === "pending" ? Lang.recordDeletion.pending : undefined });
    } catch (error) {
      console.error("Could not undo", error);
      toast({ variant: "destructive", title: Lang.recordDeletion.undoFailed });
    }
  };

  toast({
    title,
    description: state === "pending" ? Lang.recordDeletion.pending : undefined,
    duration: UNDO_DURATION_MS,
    action: undo && (
      <ToastAction altText={Lang.recordDeletion.undo} onClick={onUndo}>{Lang.recordDeletion.undo}</ToastAction>
    ),
  });
}
