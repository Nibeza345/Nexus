import "server-only";

import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id with the OWASP-recommended minimum parameters
 * (19 MiB memory, 2 iterations, 1 lane). The parameters are embedded in each
 * hash, so they can be raised later without invalidating existing passwords.
 */
const ARGON2_OPTIONS = {
  algorithm: 2, // Algorithm.Argon2id (a const enum, not usable with isolatedModules)
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/**
 * Never throws: a malformed or foreign hash is simply "not a match", so a
 * corrupt row cannot turn a sign-in attempt into a 500.
 */
export async function verifyPassword(input: {
  hash: string;
  password: string;
}): Promise<boolean> {
  try {
    return await verify(input.hash, input.password);
  } catch {
    return false;
  }
}
