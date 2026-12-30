import { RemountOnPathChange } from "@pages/core/RemountOnPathChange";
import CreateRecurrent from "@layouts/transactions/CreateRecurrent";
import { useCreateRecurrentModel } from "./CreateRecurrent.model";

function CreateRecurrentContent() {
  const model = useCreateRecurrentModel();
  return <CreateRecurrent model={model} />;
}

export default function CreateRecurrentPage() {
  return (
    <RemountOnPathChange>
      <CreateRecurrentContent />
    </RemountOnPathChange>
  );
}
