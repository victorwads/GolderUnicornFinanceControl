import { useEffect } from "react";

import { toast } from "@hooks/use-toast";
import { addWriteRejectionListener } from "@repositories";

/** Warns, on any screen, that something which seemed saved was refused later and undone. */
export default function WriteRejectionNotice() {
  useEffect(() => addWriteRejectionListener(() => {
    toast({ variant: "destructive", title: Lang.formSave.rejectedTitle, description: Lang.formSave.rejectedText });
  }), []);
  return null;
}
