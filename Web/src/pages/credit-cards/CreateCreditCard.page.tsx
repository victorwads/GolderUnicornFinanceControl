import { RemountOnPathChange } from "@pages/core/RemountOnPathChange";
import CreateCreditCard from "@layouts/credit-cards/CreateCreditCard";
import { useCreateCreditCardModel } from "./CreateCreditCard.model";

function CreateCreditCardContent() {
  const model = useCreateCreditCardModel();
  return <CreateCreditCard model={model} />;
}

export default function CreateCreditCardPage() {
  return (
    <RemountOnPathChange>
      <CreateCreditCardContent />
    </RemountOnPathChange>
  );
}
