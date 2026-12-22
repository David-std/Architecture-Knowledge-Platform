/** The three moments of a proposal, as the console groups them. */
export const REVIEW_GROUPS = [
  { id: "pendientes", label: "Pendientes" },
  { id: "devueltas", label: "Con cambios pedidos" },
  { id: "procesadas", label: "Procesadas" },
] as const;

export type ReviewGroup = (typeof REVIEW_GROUPS)[number]["id"];

export function reviewGroup(status: string): ReviewGroup {
  if (status === "PENDING") return "pendientes";
  if (status === "CHANGES_REQUESTED") return "devueltas";
  return "procesadas";
}
