import argon2 from 'argon2'
import type { HashOptions } from 'argon2'
import { config } from '../config'

const options: HashOptions = {
  type: argon2.argon2id,
  ...(config.ARGON_TIME_COST ? { timeCost: config.ARGON_TIME_COST } : {}),
  ...(config.ARGON_MEMORY_COST ? { memoryCost: config.ARGON_MEMORY_COST } : {}),
}

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, options)
}

/** False for a wrong password or an unreadable hash. */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password)
  } catch {
    return false
  }
}
