import { describe, expect, it } from 'vitest'
import { IpcChannel } from '@shared/types/ipc'
import type { CollectionRunProgress } from '@shared/types/collectionRunTypes'
import { RunProgressFeed } from '@/ui/workspace/runProgressFeed'

function channel() {
  const handlers = new Map<string, (event: unknown, progress: CollectionRunProgress) => void>()
  const listen = (name: string, handler: (event: unknown, progress: CollectionRunProgress) => void) => {
    handlers.set(name, handler)
    return () => handlers.delete(name)
  }
  const send = (runId?: string, completedIndex = 0) =>
    handlers.get(IpcChannel.COLLECTION_RUN_PROGRESS)?.(null, { runId, completedIndex } as CollectionRunProgress)
  return { listen, send, handlers }
}

describe('RunProgressFeed', () => {
  it('hears only the run it follows', () => {
    const { listen, send } = channel()
    const feed = new RunProgressFeed({ listen })
    const heard: (string | undefined)[] = []
    feed.start('run-a', progress => heard.push(progress.runId))
    send('run-a')
    send('run-b')
    send(undefined)
    expect(heard).toEqual(['run-a'])
  })

  it('hears every event when the run has no id', () => {
    const { listen, send } = channel()
    const feed = new RunProgressFeed({ listen })
    let count = 0
    feed.start(undefined, () => count++)
    send('run-a')
    send(undefined)
    expect(count).toBe(2)
  })

  it('stops listening, and replaces the run it followed on a new start', () => {
    const { listen, send, handlers } = channel()
    const feed = new RunProgressFeed({ listen })
    const heard: number[] = []
    feed.start('run-a', progress => heard.push(progress.completedIndex))
    feed.start('run-b', progress => heard.push(progress.completedIndex + 100))
    send('run-a', 1)
    send('run-b', 2)
    feed.stop()
    send('run-b', 3)
    expect([heard, feed.listening, handlers.size]).toEqual([[102], false, 0])
  })
})
