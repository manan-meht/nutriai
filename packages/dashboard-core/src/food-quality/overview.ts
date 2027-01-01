import type { FoodQualityClientRow } from "./view-types";

// Sorting and filtering the coach's table, the same on web and app.

export type OverviewSort = "name" | "highest" | "furthest_above" | "improving" | "declining" | "incomplete" | "to_review";

export const OVERVIEW_SORTS: ReadonlyArray<{ id: OverviewSort; label: string }> = [
  { id: "furthest_above", label: "Furthest above target" },
  { id: "highest", label: "Highest percentage" },
  { id: "improving", label: "Improving" },
  { id: "declining", label: "Rising" },
  { id: "incomplete", label: "Incomplete classification" },
  { id: "to_review", label: "Foods to review" },
  { id: "name", label: "Name" },
];

/** Orders the table. The last four also narrow it to the clients they're
 * about: someone with nothing to review doesn't belong under that heading.
 * Clients with nothing to compare go last, never first. */
export function arrangeClients(rows: FoodQualityClientRow[], sort: OverviewSort): FoodQualityClientRow[] {
  const byName = (a: FoodQualityClientRow, b: FoodQualityClientRow) => a.name.localeCompare(b.name);
  const descending = (value: (r: FoodQualityClientRow) => number | null | undefined) => (a: FoodQualityClientRow, b: FoodQualityClientRow) => {
    const x = value(a);
    const y = value(b);
    if (x == null || y == null) return x == null && y == null ? byName(a, b) : x == null ? 1 : -1;
    return y - x || byName(a, b);
  };
  const list = [...rows];
  switch (sort) {
    case "highest":
      return list.sort(descending((r) => r.sevenDays?.percentage));
    case "furthest_above":
      return list.sort(descending((r) => r.sevenDays?.difference));
    case "improving":
      return list.filter((r) => r.trend?.direction === "improving").sort(descending((r) => -(r.trend?.change ?? 0)));
    case "declining":
      return list.filter((r) => r.trend?.direction === "declining").sort(descending((r) => r.trend?.change));
    case "incomplete":
      return list.filter((r) => r.classifiedShare != null && r.classifiedShare < 1).sort(descending((r) => -(r.classifiedShare ?? 1)));
    case "to_review":
      return list.filter((r) => r.mealsToReview > 0).sort(descending((r) => r.mealsToReview));
    case "name":
      return list.sort(byName);
  }
}
