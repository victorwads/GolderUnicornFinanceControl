import { RemountOnPathChange } from "@pages/core/RemountOnPathChange";
import AddCreditCardTransaction from "@layouts/credit-cards/AddCreditCardTransaction";
import { useAddCreditCardTransactionModel } from "./AddCreditCardTransaction.model";

function AddCreditCardTransactionContent() {
  const model = useAddCreditCardTransactionModel();
  return <AddCreditCardTransaction model={model} />;
}

export default function AddCreditCardTransactionPage() {
  return (
    <RemountOnPathChange>
      <AddCreditCardTransactionContent />
    </RemountOnPathChange>
  );
}
