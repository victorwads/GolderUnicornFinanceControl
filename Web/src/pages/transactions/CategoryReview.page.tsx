import CategoryReview from "@layouts/transactions/CategoryReview";
import { useCategoryReviewModel } from "./CategoryReview.model";

export default function CategoryReviewPage() {
  return <CategoryReview model={useCategoryReviewModel()} />;
}
