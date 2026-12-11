#!/usr/bin/env bare

const process = require('process')
const { command, arg, flag, summary, bail } = require('paparam')
const { isBare, isWindows } = require('which-runtime')
const DHT = require('hyperdht')
const IdEnc = require('hypercore-id-encoding')
const Hyperbeam = require('hyperbeam')
const pkg = require('./package.json')

const App = isBare ? require('./app.js') : null

const isDev = /[\\/](bare|node)(\.exe)?$/.test(process.argv[0])

const cmd = command(
  'beam',
  summary('A 1-1 end-to-end encrypted internet pipe'),
  arg('[passphrase]', 'passphrase to connect to, omit to create a new pipe'),
  flag('--restart|-r', 'restart this side of the pipe with the same key'),
  flag('--no-updates', 'skip the update check on this run'),
  flag('--update-window [ms=30000]', 'how long the update may take to download'),
  flag('--update-cooldown [ms=1200000]', 'minimum time between update checks'),
  flag('--version|-v', 'print the version'),
  flag('--storage <dir>', 'custom storage directory').hide(),
  flag('--updater', 'run the update check').hide(),
  bail((b) => console.error('[beam] ' + (b.flag ? b.reason + ': ' + b.flag.name : b.reason)))
)

const program = cmd.parse(process.argv.slice(isDev ? 2 : 1))

if (cmd.flags.help) {
  updates(cmd.flags)
  process.exit(0)
}

if (program === null) process.exit(1)

if (program.flags.version) {
  console.log('v' + pkg.version)
  process.exit(0)
}

if (program.flags.updater) update()
else pipe()

function storage (flags) {
  return flags.storage || App.storage('beam', isDev)
}

function updates (flags) {
  if (App === null || !pkg.upgrade) return
  if (flags.updates === false || flags.updater) return
  App.updates(
    storage(flags),
    process.execPath,
    flags.updateCooldown ? Number(flags.updateCooldown) : undefined
  )
}

async function update () {
  if (App === null || !pkg.upgrade) process.exit(0)

  const Console = require('bare-console')
  const FileLog = require('bare-file-logger')
  const path = require('bare-path')

  const dir = storage(program.flags)
  const app = new App({
    dir,
    app: isDev ? null : process.execPath,
    updates: true,
    version: pkg.version,
    upgrade: pkg.upgrade,
    name: isWindows ? 'beam.exe' : 'beam'
  })

  const log = new Console(new FileLog(path.join(dir, 'updates.log'), { maxSize: 1024 * 1024 }))

  app.on('update-scheduled', (delay) => log.log('[updater] update in ' + delay + 'ms'))
  app.on('updating', () => log.log('[updater] downloading update'))
  app.on('update-applied', () => log.log('[updater] applied v' + pkg.version + ' -> next'))
  app.on('error', (err) => log.error('[updater]', err))

  try {
    await app.updater(program.flags.updateWindow ? Number(program.flags.updateWindow) : undefined)
  } catch (err) {
    log.error('[updater]', err)
    await app.exit(1)
    return
  }
  await app.exit()
}

function pipe () {
  updates(program.flags)

  let passphrase = program.args.passphrase || null

  if (passphrase) {
    try {
      passphrase = IdEnc.normalize(passphrase)
    } catch {
      console.error('[beam] invalid passphrase')
      process.exit(1)
    }
  }

  const opts = { ephemeral: true }

  if (process.env.BEAM_BOOTSTRAP) {
    const [host, port] = process.env.BEAM_BOOTSTRAP.split(':')
    opts.bootstrap = [{ host, port: Number(port) }]
  }

  const dht = new DHT(opts)
  const beam = new Hyperbeam(dht, passphrase, { announce: !!program.flags.restart })

  beam.on('close', () => dht.destroy())

  if (beam.announce) console.error(beam.key)

  beam.on('error', function (e) {
    console.error('[beam] ' + e.message)
    beam.destroy()
    process.exit(1)
  })

  beam.on('end', () => beam.end())

  process.stdin.on('error', noop)
  process.stdout.on('error', noop)

  process.stdin.pipe(beam).pipe(process.stdout)
  if (typeof process.stdin.unref === 'function') process.stdin.unref()

  process.once('SIGINT', () => {
    beam.once('close', () => process.exit(0))
    setTimeout(() => process.exit(0), 2000)
    if (beam.connected) beam.end()
    else beam.destroy()
  })
}

function noop () {}
