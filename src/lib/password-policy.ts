/**
 * Password length policy, shared by the forms, the validation schemas and the
 * Better Auth configuration. Length only: no composition rules, in line with
 * current NIST guidance.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
