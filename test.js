const test = require('brittle')
const { spawn } = require('bare-subprocess')
const createTestnet = require('hyperdht/testnet')
const process = require('process')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const pkg = require('./package.json')

const KEY = /^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/ // z32
const KEYS = /[ybndrfg8ejkmcpqxot1uwisza345h769]{52}/

function beam (args = [], bootstrap = null) {
  const env = { ...process.env }

  if (bootstrap) env.BEAM_BOOTSTRAP = bootstrap[0].host + ':' + bootstrap[0].port

  const child = spawn(Bare.argv[0], ['bin.js', ...args], { stdio: 'pipe', env })

  child.out = ''
  child.err = ''
  child.stdout.on('data', (data) => { child.out += data })
  child.stderr.on('data', (data) => { child.err += data })
  child.exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)))

  return child
}

function until (fn, ms, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const check = setInterval(() => {
      const value = fn()
      if (value) {
        clearInterval(check)
        resolve(value)
      } else if (Date.now() - started > ms) {
        clearInterval(check)
        reject(new Error('timed out waiting for ' + label))
      }
    }, 100)
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function storage (t) {
  const dir = path.join(os.tmpdir(), 'beam-test-' + Math.random().toString(36).slice(2))

  t.teardown(async () => {
    // an updater may still hold corestore's LOCK open, which Windows will not
    // let us unlink. give it a few seconds, then leave it to the OS.
    for (let i = 0; i < 20; i++) {
      try {
        await fs.promises.rm(dir, { recursive: true, force: true })
        return
      } catch {
        await sleep(500)
      }
    }
  })

  return dir
}

test('passphrase is the only output', async (t) => {
  const testnet = await createTestnet(3, t.teardown.bind(t))

  const send = beam([], testnet.bootstrap)
  t.teardown(() => send.kill())

  send.stdin.end('hello world\n')
  const passphrase = await until(() => send.err.match(KEYS)?.[0], 60000, 'passphrase')

  t.ok(KEY.test(passphrase), 'passphrase is 52 base32 chars')
  t.is(send.err.trim(), passphrase, 'stderr is the passphrase and nothing else')
  t.is(send.out, '', 'nothing on stdout')
})

test('pipes stdin to the other side', async (t) => {
  t.timeout(180000)

  const testnet = await createTestnet(3, t.teardown.bind(t))

  const send = beam([], testnet.bootstrap)
  t.teardown(() => send.kill())
  send.stdin.end('hello world\n')

  const passphrase = await until(() => send.err.match(KEYS)?.[0], 60000, 'passphrase')

  await sleep(1000) // let the announce settle before dialling

  const recv = beam([passphrase], testnet.bootstrap)
  t.teardown(() => recv.kill())
  recv.stdin.end()

  try {
    await until(() => recv.out, 60000, 'piped data')
  } catch (err) {
    t.fail(err.message + ' (receiver stderr: ' + JSON.stringify(recv.err) + ')')
    return
  }

  t.is(recv.out, 'hello world\n', 'received on stdout')
  t.is(recv.err, '', 'nothing on stderr')
})

test('rejects an invalid passphrase', async (t) => {
  const child = beam(['not-a-passphrase'])
  child.stdin.end()

  t.is(await child.exited, 1, 'exits 1')
  t.is(child.err.trim(), '[beam] invalid passphrase', 'says why')
  t.is(child.out, '', 'nothing on stdout')
})

test('rejects an unknown flag', async (t) => {
  const child = beam(['--nope'])
  child.stdin.end()

  t.is(await child.exited, 1, 'exits 1')
  t.ok(child.err.includes('UNKNOWN_FLAG'), 'says why')
})

test('--help exits zero', async (t) => {
  const child = beam(['--help'])
  child.stdin.end()

  t.is(await child.exited, 0, 'exits 0')
  t.ok(child.out.includes('beam [flags] [passphrase]'), 'prints usage')
  t.absent(child.out.includes('--updater'), 'updater internals stay hidden')
  t.absent(child.out.includes('--storage'), 'storage internals stay hidden')
})

test('--version prints the version', async (t) => {
  const child = beam(['--version'])
  child.stdin.end()

  t.is(await child.exited, 0, 'exits 0')
  t.is(child.out.trim(), 'v' + pkg.version, 'prints the version')
})

test('--no-updates writes nothing to storage', async (t) => {
  const dir = storage(t)

  const send = beam(['--no-updates', '--storage', dir])
  t.teardown(() => send.kill())
  send.stdin.end('hello world\n')

  await until(() => send.err.match(KEYS)?.[0], 60000, 'passphrase')

  t.absent(fs.existsSync(dir), 'no storage directory created')
})

test(
  'an update check runs once per cooldown',
  { skip: pkg.upgrade ? false : 'no upgrade link in package.json' },
  async (t) => {
    t.timeout(120000)

    const dir = storage(t)
    const lock = path.join(dir, 'updater.lock')

    const first = beam(['--storage', dir, '--update-window', '5000'])
    t.teardown(() => first.kill())
    first.stdin.end('hello world\n')

    await until(() => fs.existsSync(lock), 60000, 'updater lock')
    const stamped = fs.statSync(lock).mtimeMs
    first.kill()

    const second = beam(['--storage', dir])
    t.teardown(() => second.kill())
    second.stdin.end('hello world\n')

    await until(() => second.err.match(KEYS)?.[0], 60000, 'passphrase')
    await sleep(3000)

    t.is(fs.statSync(lock).mtimeMs, stamped, 'second run skipped the check')
  }
)
