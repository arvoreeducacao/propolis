import { readFile } from 'node:fs/promises'

const TIMEOUT_MS = 5_000
const RETRY_WAITS_MS = [5_000, 30_000]

export interface PhoneNotice {
  id: string
  to: string[]
  title: string
  body: string
  url: string
}

export type SendPhoneNotice = (notice: PhoneNotice) => void

export interface PhoneService {
  url: string
  tokenFile: string
}

type Outcome = 'done' | 'again'

async function post(service: PhoneService, notice: PhoneNotice, fetchImpl: typeof fetch): Promise<Outcome> {
  const token = (await readFile(service.tokenFile, 'utf8')).trim()
  const response = await fetchImpl(service.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(notice),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  await response.body?.cancel()
  if (response.ok) return 'done'
  console.error(`phone notice ${notice.id} was refused with ${response.status}`)
  return response.status >= 500 || response.status === 429 ? 'again' : 'done'
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref())
}

export async function deliverPhoneNotice(
  service: PhoneService,
  notice: PhoneNotice,
  fetchImpl: typeof fetch = fetch,
  waits: number[] = RETRY_WAITS_MS,
): Promise<void> {
  for (const pause of [...waits, undefined]) {
    const outcome = await post(service, notice, fetchImpl).catch((error: unknown): Outcome => {
      console.error(`phone notice ${notice.id} failed: ${(error as Error).name}`)
      return 'again'
    })
    if (outcome === 'done' || pause === undefined) return
    await wait(pause)
  }
}

export function phoneSender(service: PhoneService): SendPhoneNotice {
  return (notice) => void deliverPhoneNotice(service, notice)
}
