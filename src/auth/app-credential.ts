import { type GoogleConfig, type IdTokenClaims, type Jwk, verifyIdToken } from './google.js'

export const APP_SIGN_IN_PATH = '/auth/app'
export const APP_CREDENTIAL_MAX_BYTES = 16 * 1024
const APP_CREDENTIAL_MAX_AGE_SECONDS = 10 * 60

export function fromAnotherSite(
  site: string | undefined,
  origin: string | undefined,
  baseUrl: string,
): boolean {
  if (site) return site !== 'same-origin' && site !== 'none'
  return Boolean(origin) && origin !== new URL(baseUrl).origin
}

export function appSignInEnabled(google: GoogleConfig): boolean {
  return Boolean(google.appClientIds?.length) && google.allowedDomains.length > 0
}

export async function verifyAppCredential(
  credential: string,
  { google, request, nowMs }: { google: GoogleConfig; request: typeof fetch; nowMs: number },
): Promise<IdTokenClaims> {
  const keysResponse = await request('https://www.googleapis.com/oauth2/v3/certs')
  const { keys } = (await keysResponse.json()) as { keys?: Jwk[] }
  return verifyIdToken(credential, {
    keys: keys ?? [],
    clientId: google.appClientIds ?? [],
    allowedDomains: google.allowedDomains,
    nowSeconds: Math.floor(nowMs / 1000),
    maxAgeSeconds: APP_CREDENTIAL_MAX_AGE_SECONDS,
  })
}
