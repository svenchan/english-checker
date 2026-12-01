import { redirect } from "next/navigation";
import { fetchChecks } from "@/lib/fetchChecks";
import { CHECKER_MODES } from "@/config/testMode";
import { TeacherPageClient } from "@/features/teacher/components/TeacherPageClient";
import { getSession } from "@/lib/auth";
import { isDatabaseConfigured } from "@/lib/databaseUrl";

export const dynamic = "force-dynamic";

const VALID_FILTERS = new Set(["all", CHECKER_MODES.PRACTICE, CHECKER_MODES.TEST]);

function singleSearchParam(value) {
  return typeof value === "string" ? value : null;
}

export default async function TeacherPage(props) {
  const searchParams = await props.searchParams;
  if (isDatabaseConfigured()) {
    const session = await getSession();
    if (!session) redirect("/login");
  }

  const rawFilter = searchParams?.mode || "all";
  const filter = VALID_FILTERS.has(rawFilter) ? rawFilter : "all";
  const initialSelectedId = singleSearchParam(searchParams?.id);
  const before = singleSearchParam(searchParams?.before);
  const after = singleSearchParam(searchParams?.after);

  const { checks, loadError, disabled, hasOlder, hasNewer } = await fetchChecks({
    filter,
    before,
    after
  });

  return (
    <TeacherPageClient
      key={`${filter}:${before ?? ""}:${after ?? ""}`}
      checks={checks}
      initialSelectedId={initialSelectedId}
      filter={filter}
      loadError={loadError}
      disabled={disabled}
      hasOlder={hasOlder}
      hasNewer={hasNewer}
    />
  );
}
