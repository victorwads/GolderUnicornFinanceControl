import Spending from "@layouts/spending/Spending";
import { useSpendingModel } from "./Spending.model";

export default function SpendingPage() {
  return <Spending model={useSpendingModel()} />;
}
