// Hermetic DSH home for each test process: keeps board.json / stats.json out of the real ~/.dsh.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'pu-test-dsh-'))
process.env.DSH_HOME = home
process.on('exit', () => { try { rmSync(home, { recursive: true, force: true }) } catch { /* best effort */ } })
