/**
 * Whether an Admin may turn portal sign-in on in this release (docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md,
 * section 9). False until slice 4 is in: before that a staff member who loses their phone or passkey has no way back.
 * While it is false turnOnPortalSignin() (./switch.ts) refuses, and Settings, Staff sign-in doesn't offer it. It is a
 * constant, never an environment variable, so no installation can set it: the slice that ships the way back changes it
 * here, with tests/unit/staff-signin-release.test.ts, which holds it.
 */
export const PORTAL_SIGNIN_READY: boolean = false;
