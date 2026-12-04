/** Role-based access control model. */

export type Role =
  | 'admin'
  | 'architect'
  | 'engineer'
  | 'approver'
  | 'business_user'
  | 'viewer';

export type Permission =
  | 'app:read' | 'app:write'
  | 'workflow:read' | 'workflow:write' | 'workflow:execute'
  | 'execution:read' | 'execution:cancel' | 'execution:approve'
  | 'rule:read' | 'rule:write'
  | 'report:read'
  | 'security:read' | 'security:write'
  | 'settings:read' | 'settings:write'
  | 'vault:read' | 'vault:write'
  | 'audit:read';

const VIEWER: Permission[] = [
  'app:read', 'workflow:read', 'execution:read', 'rule:read', 'report:read',
];

const BUSINESS: Permission[] = [...VIEWER, 'workflow:execute'];

const APPROVER: Permission[] = [...VIEWER, 'execution:approve', 'workflow:execute'];

const ENGINEER: Permission[] = [
  ...BUSINESS,
  'app:write', 'workflow:write', 'rule:write', 'execution:cancel', 'vault:write',
];

const ARCHITECT: Permission[] = Array.from(
  new Set<Permission>([...ENGINEER, 'security:read', 'settings:read', 'vault:read']),
);

const ADMIN: Permission[] = [
  'app:read', 'app:write',
  'workflow:read', 'workflow:write', 'workflow:execute',
  'execution:read', 'execution:cancel', 'execution:approve',
  'rule:read', 'rule:write',
  'report:read',
  'security:read', 'security:write',
  'settings:read', 'settings:write',
  'vault:read', 'vault:write',
  'audit:read',
];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  admin: ADMIN,
  architect: ARCHITECT,
  engineer: ENGINEER,
  approver: APPROVER,
  business_user: BUSINESS,
  viewer: VIEWER,
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

/** Production environment is restricted to admin + architect by default. */
export function canAccessEnvironment(role: Role, environment: string): boolean {
  if (environment !== 'prod') return true;
  return role === 'admin' || role === 'architect';
}
