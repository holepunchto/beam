# beam

> A 1-1 end-to-end encrypted internet pipe — as a Bare / Pear app

[`hyperbeam`][hyperbeam] as a [Bare][bare] CLI, deployable peer-to-peer with
[Pear][pear-docs] and updated over the air, built on the
[hello-pear-bare][hello-pear-bare] boilerplate.

## Install

With [`pear`][pear-docs] on the machine:

```sh
pear install pear://beamuumxphx9zehmuu4j9sd5f4emdprjzdf3iqeq94yzetijbuso
```

Without it, take the executable for the platform from the
[releases][releases] page. It carries its own runtime and links nothing, so
putting it on `PATH` is the entire install:

```sh
tar -xzf release.tar.gz
install -m 755 beam /usr/local/bin/beam
```

Either way `beam` updates itself from then on — see [Updates](#updates).

From a checkout, build it instead:

```sh
npm install && npm run make      # -> ./out/<platform>-<arch>/beam
```

## Usage

On one machine:

```sh
echo 'hello world' | beam
```

This prints a passphrase to stderr:

```
souqeerj19rakufm5juzjez7ybjumhxfw7btwyehzxd31dn63ero
```

Then on another machine:

```sh
# will print "hello world"
beam souqeerj19rakufm5juzjez7ybjumhxfw7btwyehzxd31dn63ero
```

stdin on either side is piped to stdout on the other, over an end-to-end
encrypted connection established through the [HyperDHT][hyperdht]. The
passphrase *is* the key — 32 random bytes in [z-base-32][hypercore-id-encoding],
and anyone holding it can connect, so share it over a channel you trust.

Add `-r` to restart the initiating side of the pipe with the same key, instead
of connecting to it:

```sh
beam -r souqeerj19rakufm5juzjez7ybjumhxfw7btwyehzxd31dn63ero
```

## Updates

An installed `beam` keeps itself current. Each run spawns a detached updater
process and gets straight on with the pipe, so the check never delays the
command — and because it is detached, it survives the command exiting first.
An update that lands mid-pipe applies to the next run, not the one in flight.

```sh
beam --no-updates           # skip the check on this run
beam --update-cooldown 0    # check on every run (default: 20m between checks)
beam --update-window 60000  # allow a download 60s to finish (default: 30s)
beam --version
```

The updater is gated on two things in `$storage`: `updater.lock`, whose mtime is
stamped on each check so runs inside the cooldown skip the spawn entirely, and
an exclusive lock on that same file so concurrent runs produce one updater, not
several. It logs to `$storage/updates.log` rather than the terminal, because
stdout belongs to the pipe.

What it follows is the `upgrade` link in `package.json` — the same key `beam` is
installed from, baked into the build so the executable knows where its own
successors come from:

```json
"upgrade": "pear://beamuumxphx9zehmuu4j9sd5f4emdprjzdf3iqeq94yzetijbuso"
```

Only a release signed under the `pear.json` multisig is applied, so holding the
link is not enough to update anyone.

## Development

```sh
npm install
npm start          # bare bin.js --no-updates
npm test           # brittle-bare test.js
bare bin.js [passphrase]
```

Updates do nothing useful from a source checkout: the updater replaces an
executable, and under `bare bin.js` there isn't one. `npm start` passes
`--no-updates` for that reason.

`BEAM_BOOTSTRAP=host:port` points the DHT at a different bootstrap node, as
`HYPERBEAM_BOOTSTRAP` does for `hyperbeam`. The tests use it to run both ends
against a local testnet instead of the public DHT.

`process` resolves to [`bare-process`][bare-process] under Bare and to Node's
own `process` elsewhere, via the `imports` map in `package.json`:

```json
"imports": {
  "process": {
    "bare": "bare-process",
    "default": "process"
  }
}
```

So `bin.js` runs unchanged under both `bare bin.js` and `node bin.js`.

## Build

Build a standalone `beam` executable for the current host:

```sh
npm run make      # -> ./out/<platform>-<arch>/beam
```

Or cross-build for a specific target:

```sh
npm run make:darwin-arm64
npm run make:darwin-x64
npm run make:linux-arm64
npm run make:linux-x64
npm run make:win32-arm64
npm run make:win32-x64
```

Each writes to `out/<platform>-<arch>/beam`. Put it on your `PATH` to get the
`beam` command:

```sh
export PATH="$PWD/out/darwin-arm64:$PATH"
```

## Peer-to-Peer Deployment

Stage and seed the build output with the [`pear`][pear-docs] CLI, then install
the standalone peer-to-peer:

```sh
pear stage beam ./out/<platform>-<arch>
pear seed beam
```

`beam` is seeded under
`pear://beamuumxphx9zehmuu4j9sd5f4emdprjzdf3iqeq94yzetijbuso`, which is both
what people install from and what the `upgrade` field points at.

CI builds all six targets on a `v*` tag and collects them into one by-arch
bundle with `pear-build`, which is what gets staged.

Releases are signed under the multisig in `pear.json` — three keys, any one
signature — so an installed `beam` applies an update only if a holder of those
secret keys signed it. The `namespace` scopes those signatures to `beam`, making
them useless against any other app.

See [Deploy your application][deploy] for the full flow.

## Project Structure

- `bin.js` — the whole CLI
- `app.js` — the updater: Corestore, Hyperswarm and [`pear-runtime`][pear-runtime]
- `test.js` — spawns the CLI and asserts on its output
- `scripts/make.js` — picks the `make:` script for the current host
- `package.json` — `bin`, `upgrade`, `imports` map for Bare, `bare-build` scripts
- `pear.json` — the multisig releases are signed under

## License

Apache-2.0

<!-- Reference Links -->

[hyperbeam]: https://github.com/holepunchto/hyperbeam
[hypercore-id-encoding]: https://github.com/holepunchto/hypercore-id-encoding
[hyperdht]: https://github.com/holepunchto/hyperdht
[bare]: https://github.com/holepunchto/bare
[bare-process]: https://github.com/holepunchto/bare-process
[pear-docs]: https://docs.pears.com
[pear-runtime]: https://github.com/holepunchto/pear-runtime
[hello-pear-bare]: https://github.com/holepunchto/hello-pear-bare
[deploy]: https://docs.pears.com/how-to/operate-an-app/manual-deployment/deployment
[releases]: https://github.com/holepunchto/beam/releases
