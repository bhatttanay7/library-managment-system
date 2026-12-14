import { createHmac, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const pbkdf2Async = promisify(pbkdf2)
const iterations = 310_000

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const derived = await pbkdf2Async(password, salt, iterations, 64, 'sha512')
  return `pbkdf2$${iterations}$${salt.toString('base64url')}$${derived.toString('base64url')}`
}

export async function verifyPassword(password, encoded) {
  const [algorithm, rounds, saltText, hashText] = String(encoded || '').split('$')
  if (algorithm !== 'pbkdf2' || !rounds || !saltText || !hashText) return false
  const expected = Buffer.from(hashText, 'base64url')
  const actual = await pbkdf2Async(password, Buffer.from(saltText, 'base64url'), Number(rounds), expected.length, 'sha512')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
export function createToken(user) {
  const now = Math.floor(Date.now() / 1000)
  const input = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: String(user.id), role: user.role, iat: now, exp: now + 60 * 60 * 24 * 7 })}`
  const signature = createHmac('sha256', process.env.JWT_SECRET).update(input).digest('base64url')
  return `${input}.${signature}`
}

export function readToken(token) {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) return null
  const input = `${parts[0]}.${parts[1]}`
  const signature = createHmac('sha256', process.env.JWT_SECRET).update(input).digest()
  let provided
  try { provided = Buffer.from(parts[2], 'base64url') } catch { return null }
  if (signature.length !== provided.length || !timingSafeEqual(signature, provided)) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString())
    return payload.exp > Math.floor(Date.now() / 1000) ? payload : null
  } catch { return null }
}
