import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { SelectListOption } from "@components/ui/select-list";
import { useDeleteRecord } from "@features/record-deletion";
import { Category, INTERNAL_CATEGORY_IDS } from "@models";
import { useFormSubmit } from "@pages/transactions/useFormSubmit";
import getRepositories, { waitUntilReady } from "@repositories";
import {
  CategoryForm,
  CreateCategoryRoute,
  CreateCategoryViewModel,
  ToPreviousRoute,
} from "@layouts/categories/CreateCategory";

function buildCategoryOptions(currentCategoryId?: string): SelectListOption[] {
  return getRepositories()
    .categories
    .getAllRoots()
    // Nothing is filed under the categories the app gives to its own entries
    .filter((category) => category.id !== currentCategoryId && !INTERNAL_CATEGORY_IDS.includes(category.id))
    .map((category) => ({
      label: category.name,
      value: category.id,
      iconName: category.icon,
      backgroundColor: category.color,
    }));
}

export function useCreateCategoryModel(): CreateCategoryViewModel {
  const router = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const isEdit = !!id;
  /** Used by the app for transfers and card invoices: shown, never changed. */
  const isInternal = !!id && INTERNAL_CATEGORY_IDS.includes(id);
  const [categories, setCategories] = useState<SelectListOption[]>([]);
  const [hasChildren, setHasChildren] = useState(false);

  const { register, handleSubmit, setValue, watch, reset } = useForm<CategoryForm>({
    defaultValues: {
      name: "",
      icon: "folder",
      color: "#3b82f6",
      parentCategory: "",
    },
  });

  useEffect(() => {
    let active = true;

    const load = async () => {
      await waitUntilReady("categories");
      if (!active) return;

      const repositories = getRepositories();
      const existingCategory = id ? repositories.categories.getLocalById(id) : undefined;
      const askedParent = searchParams.get("parentCategory") || "";
      const selectedParentCategoryId = INTERNAL_CATEGORY_IDS.includes(askedParent) ? "" : askedParent;
      if (id && (!existingCategory || existingCategory._deletedAt)) {
        router("/categories", { replace: true });
        return;
      }

      setCategories(buildCategoryOptions(id));
      setHasChildren(!!id && repositories.categories.getCache().some((category) => category.parentId === id));

      if (!existingCategory) {
        reset({
          name: "",
          icon: "folder",
          color: "#3b82f6",
          parentCategory: selectedParentCategoryId,
        });
        return;
      }

      const parent = existingCategory.parentId
        ? repositories.categories.getLocalById(existingCategory.parentId)
        : undefined;

      reset({
        name: existingCategory.name,
        icon: existingCategory.icon || parent?.icon || "folder",
        color: existingCategory.color || parent?.color || "#3b82f6",
        parentCategory: existingCategory.parentId || "",
      });
    };

    load();

    return () => {
      active = false;
    };
  }, [id, reset, router, searchParams]);

  // No delete button on a category of the app
  const deletion = useDeleteRecord("category", isInternal ? undefined : id, () => router("/categories"));

  const onSubmit = useFormSubmit(async (data: CategoryForm) => {
    if (isInternal) return false;

    const name = data.name.trim();
    if (!name) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }

    const current = id ? getRepositories().categories.getLocalById(id) : undefined;
    // Without this, saving an edit of a deleted category would create another one
    if (id && (!current || current._deletedAt)) return false;
    const nextCategory = new Category(
      current?.id || "",
      name,
      data.icon,
      data.color,
      data.parentCategory || undefined,
    );

    await getRepositories().categories.set(nextCategory);
    router("/categories");
  });

  function navigate(route: CreateCategoryRoute) {
    switch (true) {
      case route instanceof ToPreviousRoute:
        router(-1);
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  return {
    navigate,
    isEdit,
    register,
    handleSubmit,
    setValue,
    watch,
    onSubmit,
    categories,
    hasChildren,
    isInternal,
    deletion,
  };
}
