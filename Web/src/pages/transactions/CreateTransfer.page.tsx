import { RemountOnPathChange } from "@pages/core/RemountOnPathChange";
import CreateTransfer from "@layouts/transactions/CreateTransfer";
import { useCreateTransferModel } from "./CreateTransfer.model";

function CreateTransferContent() {
  const model = useCreateTransferModel();
  return <CreateTransfer model={model} />;
}

export default function CreateTransferPage() {
  return (
    <RemountOnPathChange>
      <CreateTransferContent />
    </RemountOnPathChange>
  );
}
