const KEY = 'hehe-device-id'

/** Stable id for this browser/device; binds a practice session to it (spec §11.4). */
export function deviceId(): string {
  try {
    let id = localStorage.getItem(KEY)
    if (!id) localStorage.setItem(KEY, (id = crypto.randomUUID()))
    return id
  } catch {
    return 'no-storage'
  }
}
