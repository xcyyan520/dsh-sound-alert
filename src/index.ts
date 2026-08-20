/**
 * dsh-sound-alert — host 半区
 *
 * 两类触发源：
 *  1. 会话级（session/event）：
 *     - `tool/call` 命中 ask_user_question / exit_plan_mode（以及配置的
 *       其它“需要人工选择”工具）→ review 提示音；
 *     - `approval/asked`（权限/沙箱审批弹窗）→ review 提示音；
 *     - `turn/end` → done / failed 提示音。
 *  2. 客户端上报（/api/sound-alert/notify?kind=review|done|failed）：
 *     任务看板等浏览器端状态变化。
 *
 * 声音：默认 Windows 系统蜂鸣；可在 Web 设置页里给不同场景配置 wav，
 * 配置保存在 $DSH_HOME/storages/dsh-sound-alert.json。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import type { Context } from 'cordis'
import z from 'schemastery'

type AnyCtx = Context & {
  webServer: any
  logger?: any
  on(name: string, listener: (...args: any[]) => void): any
  effect(execute: () => (() => void) | void, label?: string): any
}

export const name = 'dsh-sound-alert'
export const inject = ['webServer']

export interface Config {
  /** 总开关，默认开启 */
  enabled: boolean
  /** 同一种事件的最短间隔，默认 1200ms，防止连续触发刷屏 */
  cooldownMs: number
  /** 所有事件共用的自定义 wav（可选） */
  fallbackWav: string
  /** 手动选择/审查事件的专属 wav（可选） */
  reviewWav: string
  /** 完成事件的专属 wav（可选） */
  doneWav: string
  /** 失败事件的专属 wav（可选） */
  failedWav: string
  /** 全局兜底音效音量 0-100 */
  fallbackVolume: number
  /** 手动选择/审查音量 0-100 */
  reviewVolume: number
  /** 完成音量 0-100 */
  doneVolume: number
  /** 失败音量 0-100 */
  failedVolume: number
  /** 额外视为“需要人工选择”的工具名（默认已含 ask_user_question / exit_plan_mode） */
  manualTools: string[]
}

export const Config = z.object({
  enabled: z.boolean().default(true),
  cooldownMs: z.number().min(0).default(1200),
  fallbackWav: z.string().default(''),
  reviewWav: z.string().default(''),
  doneWav: z.string().default(''),
  failedWav: z.string().default(''),
  fallbackVolume: z.number().min(0).max(100).default(100),
  reviewVolume: z.number().min(0).max(100).default(100),
  doneVolume: z.number().min(0).max(100).default(100),
  failedVolume: z.number().min(0).max(100).default(100),
  manualTools: z.array(z.string()).default([]),
})

const DEFAULT_MANUAL_TOOLS = new Set(['ask_user_question', 'exit_plan_mode'])
const STATE_FILE = 'dsh-sound-alert.json'
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

function json(res: any, payload: unknown, code = 200): void {
  try {
    res.statusCode = code
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(payload))
  } catch {
    /* 响应已结束/远端断开时忽略 */
  }
}

async function readBody(req: any): Promise<string> {
  let raw = ''
  for await (const chunk of req) raw += chunk
  return raw
}

function statePath(ctx: AnyCtx): string {
  let storages: string
  const homeFn = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : undefined
  if (typeof homeFn === 'function') {
    storages = homeFn('storages')
  } else if (process.env.DSH_HOME) {
    storages = join(process.env.DSH_HOME, 'storages')
  } else {
    storages = join(homedir(), '.dsh', 'storages')
  }
  return join(storages, STATE_FILE)
}

function readStoredConfig(ctx: AnyCtx): Partial<Config> | null {
  try {
    const parsed = JSON.parse(readFileSync(statePath(ctx), 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writeStoredConfig(ctx: AnyCtx, config: Config): void {
  const path = statePath(ctx)
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8')
  try { /* 保持本地敏感配置最小权限 */ } catch { /* ignore */ }
  renameSync(tmp, path)
}

function normalizeConfig(raw?: Partial<Config> | null): Config {
  const source = raw ?? {}
  const volume = (value: unknown, fallback = 100): number => {
    const n = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback
  }
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : true,
    cooldownMs: Number.isFinite(source.cooldownMs) ? Math.max(0, Math.floor(source.cooldownMs!)) : 1200,
    fallbackWav: typeof source.fallbackWav === 'string' ? source.fallbackWav : '',
    reviewWav: typeof source.reviewWav === 'string' ? source.reviewWav : '',
    doneWav: typeof source.doneWav === 'string' ? source.doneWav : '',
    failedWav: typeof source.failedWav === 'string' ? source.failedWav : '',
    fallbackVolume: volume(source.fallbackVolume, 100),
    reviewVolume: volume(source.reviewVolume, 100),
    doneVolume: volume(source.doneVolume, 100),
    failedVolume: volume(source.failedVolume, 100),
    manualTools: Array.isArray(source.manualTools)
      ? source.manualTools.map((t) => String(t).trim()).filter(Boolean)
      : [],
  }
}

function runPowerShell(script: string): void {
  const command = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
  try {
    const child = spawn(command, ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: 'ignore',
      windowsHide: true,
      detached: true,
    })
    child.unref()
  } catch {
    /* 声音播放失败不影响主流程 */
  }
}

function playWav(path: string): boolean {
  if (!path.trim()) return false
  try {
    const absolute = resolvePath(path)
    if (!existsSync(absolute)) return false
    const escaped = absolute.replace(/'/g, "''")
    runPowerShell(`(New-Object Media.SoundPlayer '${escaped}').PlaySync()`)
    return true
  } catch {
    return false
  }
}

function playSystemBeep(kind: 'review' | 'done' | 'failed'): void {
  if (process.platform !== 'win32') {
    // 非 Windows 最低限度：终端 BEL（若主机声音未映射则可能无声）
    try {
      const child = spawn('sh', ['-c', "printf '\\a'"], { stdio: 'ignore', detached: true })
      child.unref()
    } catch { /* ignore */ }
    return
  }

  // SystemSounds.Play() 是异步的；用 Start-Sleep 保活，避免进程退出前声音还没播完。
  const sound = kind === 'review' ? 'Asterisk' : kind === 'done' ? 'Exclamation' : 'Hand'
  runPowerShell(`[System.Media.SystemSounds]::${sound}.Play(); Start-Sleep -Milliseconds 900`)
}

export function apply(ctx: AnyCtx, rawConfig?: Partial<Config>): void {
  // 优先级：settings.yaml 初始值 → UI/storage 里的用户配置（后者覆盖）
  const stored = readStoredConfig(ctx)
  let config = normalizeConfig({ ...(rawConfig ?? {}), ...(stored ?? {}) })
  let manualTools = new Set([...DEFAULT_MANUAL_TOOLS, ...config.manualTools])
  const lastPlayed = new Map<string, number>()
  const sseClients = new Set<any>()

  const saveConfig = (patch: Partial<Config>): Config => {
    const next = normalizeConfig({ ...config, ...patch })
    try { writeStoredConfig(ctx, next) } catch (error) {
      ctx.logger?.warn?.(`[dsh-sound-alert] 保存配置失败: ${String(error)}`)
    }
    config = next
    manualTools = new Set([...DEFAULT_MANUAL_TOOLS, ...config.manualTools])
    return config
  }

  const broadcastSound = (kind: 'review' | 'done' | 'failed'): void => {
    const payload = JSON.stringify({ kind })
    for (const res of sseClients) {
      try {
        res.write(`event: sound\ndata: ${payload}\n\n`)
      } catch {
        sseClients.delete(res)
      }
    }
  }

  const notify = (kind: 'review' | 'done' | 'failed', title = ''): void => {
    if (!config.enabled) return
    const now = Date.now()
    const prev = lastPlayed.get(kind) ?? 0
    if (now - prev < config.cooldownMs) return
    lastPlayed.set(kind, now)
    broadcastSound(kind)

    const wav =
      kind === 'review' ? config.reviewWav
      : kind === 'done' ? config.doneWav
      : config.failedWav

    if (wav.trim() && !playWav(wav)) {
      ctx.logger?.warn?.(`[dsh-sound-alert] wav 不存在或播放失败: ${wav}`)
    } else if (wav.trim()) {
      return
    } else if (config.fallbackWav.trim() && playWav(config.fallbackWav)) {
      return
    }
    playSystemBeep(kind)
    ctx.logger?.debug?.(
      `[dsh-sound-alert] ${kind}${title ? `: ${title}` : ''} @ ${new Date().toISOString()}`,
    )
  }

  // ── 会话级：人工选择/审查 + 完成/失败 ──
  ctx.on('session/event', (_session: any, event: any) => {
    if (!event || typeof event.type !== 'string') return

    if (event.type === 'tool/call') {
      const tool = String(event.data?.name ?? event.data?.tool ?? event.data?.toolName ?? '')
      if (tool && manualTools.has(tool)) {
        notify('review', `需要手动选择/审查：${tool}`)
      }
      return
    }

    // 权限审批（dsh-user-approval 写入的审计事件）
    if (event.type === 'approval/asked') {
      notify('review', `需要审批：${event.data?.toolName ?? '工具调用'}`)
      return
    }

    if (event.type === 'activity/status') {
      const status = String(event.data?.status ?? event.data?.state ?? '')
      if (/review|approval|question|manual|人工|选择|审查/i.test(status)) {
        notify('review', status)
      } else if (/^complete|done|finished|成功|完成/i.test(status)) {
        notify('done', status)
      } else if (/^fail|error|abort|失败|错误/i.test(status)) {
        notify('failed', status)
      }
      return
    }

    if (event.type === 'turn/end') {
      const kind = event.data?.reason?.kind
      const failed =
        kind === 'error' || kind === 'aborted' || kind === 'interrupted' || kind === 'blocked'
      const done = kind === 'completed' || kind === 'max-tokens'
      if (!failed && !done) return
      notify(failed ? 'failed' : 'done', failed ? '任务失败' : '任务完成')
    }
  })

  // ── HTTP：配置读写 + 上传 wav + 浏览器端上报触发 ──
  if (ctx.webServer) {
    ctx.effect(() => {
      const cleanups: Array<() => void> = []
      // 配置读写
      cleanups.push(ctx.webServer.register({
        kind: 'exact',
        path: '/api/sound-alert/config',
        handler: async (req: any, res: any) => {
          try {
            if (req.method === 'POST') {
              let body: any = {}
              try { body = JSON.parse((await readBody(req)) || '{}') } catch { /* 非法 JSON 忽略 */ }
              const next = saveConfig({
                enabled: body.enabled,
                cooldownMs: body.cooldownMs,
                fallbackWav: body.fallbackWav,
                reviewWav: body.reviewWav,
                doneWav: body.doneWav,
                failedWav: body.failedWav,
                fallbackVolume: body.fallbackVolume,
                reviewVolume: body.reviewVolume,
                doneVolume: body.doneVolume,
                failedVolume: body.failedVolume,
                manualTools: body.manualTools,
              })
              json(res, { ok: true, config: next })
            } else {
              json(res, { ok: true, config })
            }
          } catch (error) {
            json(res, { ok: false, error: String(error) }, 500)
          }
        },
      }))

      // 上传 wav：JSON { name, dataBase64 }，保存到 storages/sounds/<name>
      cleanups.push(ctx.webServer.register({
        kind: 'exact',
        path: '/api/sound-alert/upload',
        handler: async (req: any, res: any) => {
          try {
            const body = JSON.parse((await readBody(req)) || '{}')
            const b64 = String(body.dataBase64 ?? body.data ?? '')
            const buffer = Buffer.from(b64, 'base64')
            if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
              json(res, { ok: false, error: '音频为空或超过 20MB' }, 400)
              return
            }
            const original = String(body.name ?? 'sound.wav').trim()
            const ext = basename(original).toLowerCase().endsWith('.wav') ? '.wav' : ''
            if (!ext) {
              json(res, { ok: false, error: '仅支持 .wav 文件' }, 400)
              return
            }
            const safeBase = basename(original).replace(/[^\w.\-]/g, '_').replace(/\.wav$/i, '').slice(0, 40) || 'sound'
            const fileName = `${Date.now()}-${safeBase}${ext}`
            const soundsDir = join(dirname(statePath(ctx)), 'sounds')
            mkdirSync(soundsDir, { recursive: true })
            const target = join(soundsDir, fileName)
            writeFileSync(target, buffer)
            json(res, { ok: true, path: target, name: fileName })
          } catch (error) {
            json(res, { ok: false, error: String(error) }, 500)
          }
        },
      }))

      // 提供已上传 wav 给浏览器试听（只允许 storages/sounds 下的文件）
      cleanups.push(ctx.webServer.register({
        kind: 'exact',
        path: '/api/sound-alert/file',
        handler: async (req: any, res: any) => {
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            const target = url.searchParams.get('path') ?? ''
            if (!target) {
              json(res, { ok: false, error: 'missing path' }, 400)
              return
            }
            const file = resolvePath(target)
            const soundsDir = resolvePath(join(dirname(statePath(ctx)), 'sounds'))
            const fileNorm = file.toLowerCase()
            const dirNorm = soundsDir.toLowerCase()
            if (!fileNorm.startsWith(dirNorm + '\\') && fileNorm !== dirNorm) {
              json(res, { ok: false, error: 'path not allowed' }, 400)
              return
            }
            if (!existsSync(file)) {
              json(res, { ok: false, error: 'not found' }, 404)
              return
            }
            res.statusCode = 200
            res.setHeader('Content-Type', 'audio/wav')
            res.setHeader('Cache-Control', 'no-store')
            res.end(readFileSync(file))
          } catch (error) {
            json(res, { ok: false, error: String(error) }, 500)
          }
        },
      }))

      // SSE：把 host 侧真实会话事件推给浏览器播放
      cleanups.push(ctx.webServer.register({
        kind: 'exact',
        path: '/api/sound-alert/events',
        handler: (req: any, res: any) => {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          })
          res.write(': connected\n\n')
          sseClients.add(res)
          const remove = (): void => { sseClients.delete(res) }
          req.on('close', remove)
          res.on('error', remove)
        },
      }))

      // 浏览器端上报声音事件（任务看板等）
      cleanups.push(ctx.webServer.register({
        kind: 'exact',
        path: '/api/sound-alert/notify',
        handler: async (req: any, res: any) => {
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            const rawKind = url.searchParams.get('kind') ?? ''
            const kind = rawKind === 'failed' ? 'failed' : rawKind === 'done' ? 'done' : 'review'
            const title = url.searchParams.get('title') ?? ''
            notify(kind, title)
            json(res, { ok: true })
          } catch (error) {
            json(res, { ok: false, error: String(error) }, 500)
          }
        },
      }))

      return () => {
        for (const dispose of cleanups) {
          try { dispose() } catch { /* 忽略单个清理失败 */ }
        }
        for (const res of sseClients) {
          try { res.end() } catch { /* ignore */ }
        }
        sseClients.clear()
      }
    })
  }

  ctx.logger?.info?.('[dsh-sound-alert] host 已启动：review/done/failed 声音提示')
}