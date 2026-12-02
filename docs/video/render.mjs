#!/usr/bin/env node
/**
 * Deterministic zero-dependency motion-graphics renderer.
 * Drives headless Chrome/Chromium via CDP (native Node 22 WebSocket) to seek
 * window.MotionVideo.seek(t) frame-by-frame and pipes exact PNG frames straight
 * into FFmpeg to produce 1080p MP4 + lightweight looping preview GIF + keyframe stills.
 *
 * Usage:
 *   node docs/video/render.mjs [--fps 30] [--stills-dir /tmp/intro-stills]
 */

import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const HTML_PATH = join(HERE, 'intro.html')
const MEDIA_DIR = join(REPO, 'docs', 'media')
const MP4_OUT = join(MEDIA_DIR, 'agent-workflow-skills-intro.mp4')
const GIF_OUT = join(MEDIA_DIR, 'agent-workflow-skills-intro.gif')

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name)
  return i === -1 ? fallback : process.argv[i + 1]
}

const FPS = parseInt(arg('fps', '30'), 10)
const STILLS_DIR = arg('stills-dir', '')

function findChromium() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    join(homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    join(homedir(), 'Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    join(homedir(), 'Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  ].filter(Boolean)

  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  throw new Error('Could not locate Chrome or Playwright Chromium binary. Set CHROME_BIN.')
}

async function waitForJson(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return await res.json()
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120))
  }
  throw new Error(`Timed out waiting for Chrome DevTools at ${url}`)
}

class CDPClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message))
        else resolve(msg.result)
      }
    })
  }
  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  close() {
    this.ws.close()
  }
}

async function connectCDP(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  return new CDPClient(ws)
}

async function main() {
  const chromeBin = findChromium()
  const port = 9333 + Math.floor(Math.random() * 400)
  const userDataDir = join(tmpdir(), `motion-video-profile-${process.pid}`)
  mkdirSync(MEDIA_DIR, { recursive: true })
  if (STILLS_DIR) mkdirSync(STILLS_DIR, { recursive: true })

  console.log(`Using browser: ${chromeBin}`)
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1920,1080',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu-sandbox',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )

  let cdp = null
  try {
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`)
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0]
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('No page target available from Chrome DevTools')
    }

    cdp = await connectCDP(pageTarget.webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    })

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__EXPORTING__ = true;',
    })
    await cdp.send('Page.navigate', { url: 'file://' + resolve(HTML_PATH) })

    // Wait for MotionVideo ready
    for (let i = 0; i < 60; i++) {
      const r = await cdp.send('Runtime.evaluate', {
        expression: 'Boolean(window.MotionVideo && window.MotionVideo.ready)',
        returnByValue: true,
      })
      if (r.result?.value === true) break
      await new Promise((res) => setTimeout(res, 100))
    }

    const durRes = await cdp.send('Runtime.evaluate', {
      expression: 'window.MotionVideo.durationSec',
      returnByValue: true,
    })
    const durationSec = durRes.result.value
    const totalFrames = Math.ceil(durationSec * FPS)
    console.log(`Rendering ${durationSec}s @ ${FPS}fps (${totalFrames} frames) -> ${MP4_OUT}`)

    // Capture keyframe stills if requested (one clean peak moment per scene)
    const keyMoments = [
      { name: '01-hook.png', t: 4.8 },
      { name: '02-plugins.png', t: 14.5 },
      { name: '03-claude-install.png', t: 25.2 },
      { name: '04-antigravity-sync.png', t: 34.0 },
      { name: '05-workflow.png', t: 42.2 },
      { name: '06-outro.png', t: 49.8 },
    ]

    if (STILLS_DIR) {
      for (const km of keyMoments) {
        await cdp.send('Runtime.evaluate', {
          expression: `window.MotionVideo.seek(${km.t})`,
        })
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(join(STILLS_DIR, km.name), Buffer.from(shot.data, 'base64'))
      }
      console.log(`Saved ${keyMoments.length} keyframe stills to ${STILLS_DIR}`)
    }

    // Pipe PNG frames straight to FFmpeg for MP4 encode
    const ff = spawn(
      'ffmpeg',
      [
        '-y',
        '-f', 'image2pipe',
        '-vcodec', 'png',
        '-r', String(FPS),
        '-i', '-',
        '-c:v', 'libx264',
        '-preset', 'medium',
        '-crf', '18',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        MP4_OUT,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    )

    let ffErr = ''
    ff.stderr.on('data', (d) => { ffErr += d.toString() })

    const ffDone = new Promise((resolveDone, rejectDone) => {
      ff.on('close', (code) => {
        if (code === 0) resolveDone()
        else rejectDone(new Error(`ffmpeg mp4 exited ${code}: ${ffErr.slice(-800)}`))
      })
    })

    for (let f = 0; f < totalFrames; f++) {
      const t = f / FPS
      await cdp.send('Runtime.evaluate', {
        expression: `window.MotionVideo.seek(${t.toFixed(5)})`,
      })
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const buf = Buffer.from(shot.data, 'base64')
      if (!ff.stdin.write(buf)) {
        await new Promise((r) => ff.stdin.once('drain', r))
      }
      if ((f + 1) % 150 === 0 || f === totalFrames - 1) {
        console.log(`  frame ${f + 1}/${totalFrames} (${Math.round(((f + 1) / totalFrames) * 100)}%)`)
      }
    }
    ff.stdin.end()
    await ffDone

    // Build crisp, lightweight looping preview GIF (800px wide, 12fps, 2-pass palette)
    console.log(`Generating README preview GIF -> ${GIF_OUT}`)
    const palettePath = join(tmpdir(), `intro-palette-${process.pid}.png`)
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i', MP4_OUT,
        '-vf', 'fps=12,scale=840:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff',
        palettePath,
      ],
      { stdio: 'ignore' },
    )
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i', MP4_OUT,
        '-i', palettePath,
        '-lavfi', 'fps=12,scale=840:-1:flags=lanczos [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=4',
        '-loop', '0',
        GIF_OUT,
      ],
      { stdio: 'ignore' },
    )
    rmSync(palettePath, { force: true })
    console.log('Done!')
  } finally {
    if (cdp) cdp.close()
    chrome.kill('SIGTERM')
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
