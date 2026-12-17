import { openDB, type IDBPDatabase } from 'idb'

// Local records that must survive closing the app (spec §11.2).
// `takes` holds the audio and is written once. `take_status` holds what changes during an upload: on iOS Safari
// rewriting a record leaves its audio unreadable for a moment, so a status change must not touch `takes`.
let db: Promise<IDBPDatabase> | null = null

export function localDb(): Promise<IDBPDatabase> {
  db ??= openDB('hehe-local', 2, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        const takes = d.createObjectStore('takes', { keyPath: 'clientTakeId' })
        takes.createIndex('by_user_session', ['userId', 'sessionId'])
        takes.createIndex('by_user', 'userId')
      }
      if (oldVersion < 2) d.createObjectStore('take_status', { keyPath: 'clientTakeId' })
    },
  })
  return db
}
