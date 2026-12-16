/**
 * Open a Table launch link in the workspace window on any OS (what start-table.cmd does on Windows, V2-IMPL-100):
 * Chrome, Chromium or Edge with a Table-only profile (~/.renat-table/browser) whose only network is this machine
 * (scripts/workspace-browser.json). The person's own browser profile is not touched.
 *   node scripts/open-workspace.ts "<launch link>"
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const link = process.argv[2]
if (!link || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(link)) { console.error('usage: node scripts/open-workspace.ts "http://127.0.0.1:<port>/?k=…"'); process.exit(2) }
const { flags } = JSON.parse(readFileSync(fileURLToPath(new URL('./workspace-browser.json', import.meta.url)), 'utf8')) as { flags: string[] }
const candidates = process.platform === 'darwin'
  ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium']
  : process.platform === 'win32'
    ? [`${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`, `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`, `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`]
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
const browser = candidates.find(p => p && existsSync(p))
if (!browser) { console.error('no Chrome, Chromium or Edge found: open the link in any browser (the workspace then has the network that browser has)'); process.exit(1) }
const profile = join(homedir(), '.renat-table', 'browser')
mkdirSync(profile, { recursive: true })
spawn(browser, [`--user-data-dir=${profile}`, `--app=${link}`, ...flags], { detached: true, stdio: 'ignore' }).unref()
console.log(`opened in ${browser} (Table-only profile ${profile}, no outside network)`)
