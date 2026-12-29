import { toast } from "@hooks/use-toast";
import { useSingleSubmit } from "@pages/core/useSingleSubmit";

/**
 * The save of a form: one at a time and, when the write is refused, the person is told and the
 * form stays as typed. Return `false` from `submit` when nothing was saved.
 */
export function useFormSubmit<Args extends unknown[]>(submit: (...args: Args) => Promise<false | void>) {
  return useSingleSubmit(async (...args: Args) => {
    try {
      return await submit(...args);
    } catch (error) {
      console.error("Could not save", error);
      toast({ variant: "destructive", title: Lang.formSave.errorTitle, description: Lang.formSave.errorText });
      return false;
    }
  });
}
