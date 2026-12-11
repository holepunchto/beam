const test = require('brittle')
const { spawn } = require('bare-subprocess')
const createTestnet = require('hyperdht/testnet')
const DHT = require('hyperdht')
const Hyperbeam = require('hyperbeam')
const { isWindows } = require('which-runtime')
const process = require('process')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const pkg = require('./package.json')

const KEY = /^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/ // z32
const KEYS = /[ybndrfg8ejkmcpqxot1uwisza345h769]{52}/

// a child's stream writes to a plain pipe never reach us on win32; an
// overlapped pipe (UV_NONBLOCK_PIPE) is the Windows equivalent of a pipe you
// can actually read from while the child is still alive
const STDIO = isWindows ? 'overlapped' : 'pipe'

function beam (args = [], bootstrap = null) {
  const env = { ...process.env }

  if (bootstrap) env.BEAM_BOOTSTRAP = bootstrap[0].host + ':' + bootstrap[0].port

  const child = spawn(Bare.argv[0], ['bin.js', ...args], { stdio: STDIO, env })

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

function noop () {}

// a child that has already exited is gone: killing it throws ESRCH on win32,
// and every child here may exit on its own before teardown runs
function kill (child) {
  if (child.exitCode !== null) return
  try {
    child.kill()
  } catch {}
}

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

function address (bootstrap) {
  return bootstrap[0].host + ':' + bootstrap[0].port
}

test('the bootstrap address reaches a child process', async (t) => {
  const testnet = await createTestnet(3, t.teardown.bind(t))
  const env = { ...process.env, BEAM_BOOTSTRAP: address(testnet.bootstrap) }

  const probe = spawn(Bare.argv[0], ['-e', 'console.log(require("process").env.BEAM_BOOTSTRAP)'], {
    stdio: 'pipe',
    env
  })

  let out = ''
  probe.stdout.on('data', (data) => { out += data })
  await new Promise((resolve) => probe.on('exit', resolve))

  t.is(out.trim(), env.BEAM_BOOTSTRAP, 'child sees BEAM_BOOTSTRAP')
})

const WRITER = 'require("process").stdout.write("ping"); setInterval(() => {}, 1000)'

test(
  'a child stream-writes to a plain pipe while still running',
  { skip: isWindows && 'known broken on win32, which is why STDIO is overlapped' },
  async (t) => {
    const child = spawn(Bare.argv[0], ['-e', WRITER], { stdio: 'pipe' })

    let out = ''
    child.stdout.on('data', (data) => { out += data })
    t.teardown(() => kill(child))

    await sleep(5000) // no exit, so nothing here is flushed by exiting

    t.is(out, 'ping', 'a stream write reaches the parent before the child exits')
  }
)

test('a child stream-writes to an overlapped pipe while still running', async (t) => {
  const child = spawn(Bare.argv[0], ['-e', WRITER], { stdio: 'overlapped' })

  let out = ''
  child.stdout.on('data', (data) => { out += data })
  t.teardown(() => kill(child))

  await sleep(5000)

  t.is(out, 'ping', 'a stream write reaches the parent over an overlapped pipe')
})

test('a child stream-writes to an inherited file handle while still running', async (t) => {
  const file = path.join(os.tmpdir(), 'beam-stdout-' + Math.random().toString(36).slice(2))
  const fd = fs.openSync(file, 'w')

  const child = spawn(Bare.argv[0], ['-e', WRITER], { stdio: ['ignore', fd, 'pipe'] })

  t.teardown(() => {
    kill(child)
    try { fs.closeSync(fd) } catch {}
    try { fs.unlinkSync(file) } catch {}
  })

  await sleep(5000)

  let contents = ''
  try {
    contents = fs.readFileSync(file, 'utf8')
  } catch (err) {
    t.comment('read failed: ' + err.message) // redirected output is the real-world case
  }

  t.is(contents, 'ping', 'a stream write reaches a redirected file before the child exits')
})

test('two nodes connect over the testnet', async (t) => {
  const testnet = await createTestnet(3, t.teardown.bind(t))

  const a = new DHT({ ephemeral: true, bootstrap: testnet.bootstrap })
  const b = new DHT({ ephemeral: true, bootstrap: testnet.bootstrap })

  const keyPair = DHT.keyPair()
  const server = a.createServer()
  const sockets = []

  // tearing either end down resets the other, so every socket needs a handler
  // or the reset lands as an uncaught error
  const got = new Promise((resolve) => {
    server.on('connection', (socket) => {
      sockets.push(socket)
      socket.on('error', noop)
      socket.on('data', (data) => resolve(data.toString()))
    })
  })

  await server.listen(keyPair)

  const socket = b.connect(keyPair.publicKey, { keyPair })
  sockets.push(socket)
  socket.on('error', noop)
  socket.write('ping')

  t.teardown(async () => {
    for (const s of sockets) s.destroy()
    await server.close()
    await a.destroy()
    await b.destroy()
  })

  t.is(await got, 'ping', 'dialled the announced key')
})

test('hyperbeam pipes in-process', async (t) => {
  const testnet = await createTestnet(3, t.teardown.bind(t))

  const dhtA = new DHT({ ephemeral: true, bootstrap: testnet.bootstrap })
  const dhtB = new DHT({ ephemeral: true, bootstrap: testnet.bootstrap })

  const a = new Hyperbeam(dhtA)
  a.on('error', noop)

  const got = new Promise((resolve) => a.on('data', (data) => resolve(data.toString())))

  await new Promise((resolve, reject) => {
    a.once('remote-address', resolve)
    a.once('error', reject)
  })

  const b = new Hyperbeam(dhtB, a.key)
  b.on('error', noop)

  t.teardown(async () => {
    b.destroy()
    a.destroy()
    await dhtA.destroy()
    await dhtB.destroy()
  })

  b.write('ping')

  t.is(await got, 'ping', 'piped between two beams')
})

test('passphrase is the only output', async (t) => {
  const testnet = await createTestnet(3, t.teardown.bind(t))

  const send = beam([], testnet.bootstrap)
  t.teardown(() => kill(send))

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
  t.teardown(() => kill(send))
  send.stdin.end('hello world\n')

  const passphrase = await until(() => send.err.match(KEYS)?.[0], 60000, 'passphrase')

  await sleep(1000) // let the announce settle before dialling

  const recv = beam([passphrase], testnet.bootstrap)
  t.teardown(() => kill(recv))
  recv.stdin.end()

  try {
    await until(() => recv.out, 60000, 'piped data')
  } catch (err) {
    t.comment('bootstrap: ' + address(testnet.bootstrap))
    t.comment('sender stderr: ' + JSON.stringify(send.err))
    t.comment('receiver stderr: ' + JSON.stringify(recv.err))
    t.comment('receiver stdout: ' + JSON.stringify(recv.out))
    t.comment('sender exited: ' + send.exitCode + ' receiver exited: ' + recv.exitCode)
    t.fail(err.message)
    return
  }

  t.is(recv.out.trim(), 'hello world', 'received on stdout')
  t.is(recv.err, '', 'nothing on stderr')
})

test('a child dials a beam announced in-process', async (t) => {
  t.timeout(60000)

  const testnet = await createTestnet(3, t.teardown.bind(t))

  const dht = new DHT({ ephemeral: true, bootstrap: testnet.bootstrap })
  const a = new Hyperbeam(dht)
  a.on('error', noop)
  a.resume() // a duplex opens lazily: without a reader it never calls listen()
  t.teardown(async () => { a.destroy(); await dht.destroy() })

  await new Promise((resolve, reject) => {
    a.once('remote-address', resolve)
    a.once('error', reject)
  })

  const recv = beam([a.key], testnet.bootstrap)
  t.teardown(() => kill(recv))
  recv.stdin.end()

  a.write('hello world\n')

  try {
    await until(() => recv.out, 20000, 'piped data')
  } catch {
    // nothing yet: end our side so the child ends too, and see whether its
    // stdout was merely unflushed or whether it never received anything
    t.comment('receiver stderr: ' + JSON.stringify(recv.err))
    t.comment('ending our side to make the child exit')
    a.end()
    const code = await Promise.race([recv.exited, sleep(15000).then(() => 'no exit')])
    t.comment('child exit: ' + code)
    t.comment('child stdout after exit: ' + JSON.stringify(recv.out))
  }

  t.is(recv.out.trim(), 'hello world', 'the child printed what we sent it')
})

test('a child announces a beam the test process can dial', async (t) => {
  t.timeout(60000)

  const testnet = await createTestnet(3, t.teardown.bind(t))

  const send = beam([], testnet.bootstrap)
  t.teardown(() => kill(send))
  send.stdin.end('hello world\n')

  const passphrase = await until(() => send.err.match(KEYS)?.[0], 30000, 'passphrase')

  const dht = new DHT({ ephemeral: true, bootstrap: testnet.bootstrap })
  t.teardown(() => dht.destroy())

  const got = await dial(t, dht, passphrase, 30000)

  t.is(got && got.trim(), 'hello world', 'received what the child sent')
})

// the child prints its passphrase before its announce has landed, so a dial can
// get there first and fail outright. keep dialling until one takes.
async function dial (t, dht, passphrase, ms) {
  const started = Date.now()

  while (Date.now() - started < ms) {
    const b = new Hyperbeam(dht, passphrase)

    const result = await Promise.race([
      new Promise((resolve) => b.on('data', (data) => resolve({ data: data.toString() }))),
      new Promise((resolve) => b.on('error', (err) => resolve({ err }))),
      sleep(ms).then(() => ({ err: new Error('no data in ' + ms + 'ms') }))
    ])

    b.destroy()

    if (result.data !== undefined) return result.data

    t.comment('dial failed: ' + result.err.message + ', retrying')
    await sleep(500)
  }

  return null
}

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
  t.teardown(() => kill(send))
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
    t.teardown(() => kill(first))
    first.stdin.end('hello world\n')

    await until(() => fs.existsSync(lock), 60000, 'updater lock')
    const stamped = fs.statSync(lock).mtimeMs
    kill(first)

    const second = beam(['--storage', dir])
    t.teardown(() => kill(second))
    second.stdin.end('hello world\n')

    await until(() => second.err.match(KEYS)?.[0], 60000, 'passphrase')
    await sleep(3000)

    t.is(fs.statSync(lock).mtimeMs, stamped, 'second run skipped the check')
  }
)
