/** Missing: the server never told this device what the list has, so an empty list does not mean none. */
export type CollectionStatus = "loading" | "missing" | "known";

/** The count of a list, or why it is not known. */
export function describeCollection(status: CollectionStatus, count: string): string {
  if (status === "loading") return Lang.commons.loading;
  return status === "missing" ? Lang.timeline.notOnDevice : count;
}

/** In the place of an amount that would be wrong without what is missing. */
export function MissingValue() {
  return <p className="text-xs text-muted-foreground">{Lang.timeline.notOnDevice}</p>;
}

export function MissingCollectionNotice({ status }: { status: CollectionStatus }) {
  if (status !== "missing") return null;
  return (
    <p role="status" className="rounded-lg border border-border/60 bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
      {Lang.timeline.notOnDeviceHint}
    </p>
  );
}
