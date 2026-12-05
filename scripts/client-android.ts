import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const requiredOrigins = ['QUYAN_AUTH_BASE_URL', 'QUYAN_API_BASE_URL'] as const

for (const name of requiredOrigins) {
  const value = process.env[name]?.trim()
  if (!value)
    throw new Error(`${name} must be set to the public HTTPS origin before building Android`)
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash)
    throw new Error(`${name} must be an HTTPS origin without a path, query, or fragment`)
}

const targetIndex = process.argv.indexOf('--target')
const target = targetIndex >= 0 ? process.argv[targetIndex + 1] : 'aarch64'
if (!target) throw new Error('--target requires a Rust target name')

const debug = process.argv.includes('--debug')
if (!debug) {
  const androidRoot = path.join(root, 'apps', 'client', 'src-tauri', 'gen', 'android')
  const signingFile = path.join(androidRoot, 'key.properties')
  const signingEnv = [
    'ANDROID_KEYSTORE_FILE',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
  ]
  if (!existsSync(signingFile) && !signingEnv.every((name) => process.env[name]?.trim()))
    throw new Error(
      'Release signing is not configured. Create apps/client/src-tauri/gen/android/key.properties ' +
        'or set ANDROID_KEYSTORE_FILE, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, and ANDROID_KEY_PASSWORD.',
    )
}

const args = ['--filter', '@quyan/client', 'tauri', 'android', 'build']
if (debug) args.push('--debug')
args.push('--target', target)
const result = spawnSync('pnpm', args, {
  cwd: root,
  env: process.env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
if (result.error) throw result.error
process.exit(result.status ?? 1)
