import { RemountOnPathChange } from "@pages/core/RemountOnPathChange";
import AddAccountTransaction from "@layouts/accounts/AddAccountTransaction";
import { useAccountTransactionModel } from "./AddAccountTransaction.model";

function AddAccountTransactionContent() {
  const model = useAccountTransactionModel();
  return <AddAccountTransaction model={model} />;
}

export default function AddAccountTransactionPage() {
  return (
    <RemountOnPathChange>
      <AddAccountTransactionContent />
    </RemountOnPathChange>
  );
}
