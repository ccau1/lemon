/** Lowercase, dash-separated, branch-safe slug. */
export function slugify(input: string, maxLength = 40): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || "ticket";
}

/** Branch name for a ticket: `lemon/<ticketId>-<slug>`. */
export function branchNameFor(ticket: { id: string; title: string }): string {
  return `lemon/${ticket.id}-${slugify(ticket.title)}`;
}
