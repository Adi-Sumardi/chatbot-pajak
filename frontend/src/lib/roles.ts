export const ROLE_LABELS: Record<string, string> = {
  superadmin: "Super Admin",
  admin: "Admin",
  staff: "Staff",
};

export function roleLabel(role: string | undefined | null) {
  return (role && ROLE_LABELS[role]) || "Staff";
}

export function isAdminRole(role: string | undefined | null) {
  return role === "admin" || role === "superadmin";
}

export function initials(name: string | undefined | null) {
  return (name || "U")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
