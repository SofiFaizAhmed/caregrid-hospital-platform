export const PUBLIC_ROLE = 'PUBLIC_USER'

export const STAFF_ROLES = new Set([
  'TRIAGE_NURSE',
  'DOCTOR',
  'HOSPITAL_ADMIN',
  'PHARMACY_MANAGER',
  'CITY_AUTHORITY',
])

/**
 * Pure server-driven default route resolver.
 * Fails closed to '/login' for missing, null, or unrecognized roles.
 */
export function getDefaultRouteForRole(role) {
  if (role === PUBLIC_ROLE) {
    return '/home'
  }
  if (STAFF_ROLES.has(role)) {
    return '/dashboard'
  }
  return '/login'
}

/**
 * Pure route guard helper.
 * routeArea: 'public' (/home) | 'staff' (/dashboard)
 */
export function canRoleAccessRoute(role, routeArea) {
  if (routeArea === 'public') {
    return role === PUBLIC_ROLE
  }
  if (routeArea === 'staff') {
    return STAFF_ROLES.has(role)
  }
  return false
}
