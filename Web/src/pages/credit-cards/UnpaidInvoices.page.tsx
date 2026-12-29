import UnpaidInvoices from "@layouts/credit-cards/UnpaidInvoices";
import { useUnpaidInvoicesModel } from "./UnpaidInvoices.model";

export default function UnpaidInvoicesPage() {
  const model = useUnpaidInvoicesModel();
  return <UnpaidInvoices model={model} />;
}
