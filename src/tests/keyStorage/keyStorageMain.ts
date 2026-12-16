/**
 * One launch of Electron for keyStorage.test.ts:
 * `keyStorageMain <step> <user data folder> <result file>`.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import { KeyStore } from '../../backend/assistant/keyStore'
import { SafeStorageCipher } from '../../backend/assistant/safeStorageCipher'
import { DataFile } from '../../backend/storage/dataFile'
import { DataFolder } from '../../backend/storage/dataFolder'

const [step, userData, resultFile] = process.argv.slice(-3)
app.setPath('userData', userData)

async function run(): Promise<unknown> {
  const file = new DataFile(new DataFolder(path.join(userData, 'data')), 'assistant-keys.json')
  const store = new KeyStore(new SafeStorageCipher(), file, {})
  switch (step) {
    case 'save':
      return store.save('anthropic', 'key-from-this-version')
    // As Orpheus 0.1.0-beta.8 and earlier stored it. Electron 46 removes this; the step goes with it.
    case 'save-as-before':
      file.write(JSON.stringify({ version: 1, keys: { anthropic: safeStorage.encryptString('key-from-before').toString('base64') } }))
      return { ok: true }
    case 'read':
      return { capability: await store.capability(), key: await store.getKey('anthropic') }
    default:
      throw new Error(`Unknown step: ${step}`)
  }
}

app.whenReady()
  .then(run)
  .catch(error => ({ error: String(error) }))
  .then(result => {
    writeFileSync(resultFile, JSON.stringify(result))
    app.quit()
  })
