import { Fragment, ReactNode } from "react";
import { useLocation } from "react-router-dom";

/** Routes that share a form keep its state: without this, creating after opening a record would overwrite it. */
export function RemountOnPathChange({ children }: { children: ReactNode }) {
  return <Fragment key={useLocation().pathname}>{children}</Fragment>;
}
