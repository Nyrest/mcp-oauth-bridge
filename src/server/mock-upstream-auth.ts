import { z } from 'zod'
import { UpstreamAuth } from './upstream-auth'

// Run real RPC methods against isolated D1, substituting only the object namespace and alarms.
export function mockUpstreamAuth(bindings: object) {
  const objects = new Map<string, UpstreamAuth>()
  const alarms = new Map<string, number>()
  const background: Promise<void>[] = []
  const namespace = {
    idFromName: (id: string) => id,
    get(this: void, id: string) {
      const storage = {
        getAlarm: async () => alarms.get(id) ?? null,
        setAlarm: async (time: number) => {
          alarms.set(id, time)
        },
        deleteAlarm: async () => {
          alarms.delete(id)
        },
        deleteAll: async () => {
          objects.delete(id)
        },
      }
      const existing = objects.get(id)
      if (existing) {
        return existing
      }
      const ctx = {
        id: { name: id },
        storage,
        waitUntil: (job: Promise<void>) => background.push(job),
      }
      const instance = z.instanceof(UpstreamAuth).parse(Reflect.construct(UpstreamAuth, [ctx, bindings]))
      objects.set(id, instance)
      return instance
    },
  }
  Object.assign(bindings, { UPSTREAM_AUTH: namespace })
  return { alarms, background, get: namespace.get }
}
