import { RemountOnPathChange } from "@pages/core/RemountOnPathChange";
import CreateBankAccount from "@layouts/accounts/CreateBankAccount";
import { useCreateBankAccountModel } from "./CreateBankAccount.model";

function CreateBankAccountContent() {
  const model = useCreateBankAccountModel();
  return <CreateBankAccount model={model} />;
}

export default function CreateBankAccountPage() {
  return (
    <RemountOnPathChange>
      <CreateBankAccountContent />
    </RemountOnPathChange>
  );
}
