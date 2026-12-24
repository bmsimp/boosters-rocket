/**
 * Whether an Admin may turn portal sign-in on in this release (docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md,
 * section 9). True since slice 4 (issue #442) gave a staff member who loses their phone or passkey a way back. It turns
 * nothing on: a club has portal sign-in only once an Admin presses the button on Settings, Staff sign-in, and an update
 * leaves it off. It is a constant, never an environment variable, held by tests/unit/staff-signin-release.test.ts.
 */
export const PORTAL_SIGNIN_READY: boolean = true;
