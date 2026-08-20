/**
 * dsh-sound-alert — client 半区
 *
 * 在 DSH Web 设置里新增「声音提示」设置页：
 *   - 可视化配置各场景（review / done / failed / fallback）的 wav 路径
 *   - 选择本地 .wav 文件上传到 host（storages/sounds/）
 *   - 一键试听
 * 同时保留任务看板 localStorage 监听，状态变化时上报 host 播放声音。
 */
import React from 'react'

export const inject = ['slots']

type AnyTask = {
  id?: unknown
  taskId?: unknown
  title?: unknown
  name?: unknown
  prompt?: unknown
  status?: unknown
  column?: unknown
  state?: unknown
}

const STORAGE_KEYS = ['dsh.taskBoard.v1', 'dsh.taskBoard']
const API = '/api/sound-alert'

let configCache: any = {
  fallbackWav: '',
  reviewWav: '',
  doneWav: '',
  failedWav: '',
  fallbackVolume: 100,
  reviewVolume: 100,
  doneVolume: 100,
  failedVolume: 100,
}

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const styles = `
.dsh-sound-page{font-family:ui-monospace,monospace;font-size:12px;line-height:1.6;padding:14px 16px;max-width:760px}
.dsh-sound-page h3{margin:0 0 12px;font-size:14px}
.dsh-sound-row{display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap}
.dsh-sound-row label{min-width:130px;color:var(--theme-text-secondary,#999)}
.dsh-sound-input{flex:1;min-width:220px;background:var(--theme-input-bg,#111);color:var(--theme-text,#ddd);border:1px solid var(--theme-border,#333);border-radius:6px;padding:6px 8px;font-size:12px}
.dsh-sound-input[type=number]{max-width:120px;flex:0 0 120px}
.dsh-sound-btn{background:var(--theme-accent,#4a9eff);color:#fff;border:none;border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px;white-space:nowrap}
.dsh-sound-btn.ghost{background:transparent;border:1px solid var(--theme-border,#444);color:var(--theme-text,#ccc)}
.dsh-sound-btn.small{padding:4px 8px;font-size:11px}
.dsh-sound-msg{margin-top:12px;padding:8px 10px;border-radius:6px;background:var(--theme-input-bg,#111);border:1px solid var(--theme-border,#333);white-space:pre-wrap;font-size:11px;display:none}
.dsh-sound-msg.show{display:block}
.dsh-sound-note{color:var(--theme-text-secondary,#888);font-size:11px;margin:4px 0 12px}
`

function jsonFetch(path: string, init?: RequestInit): Promise<any> {
  return fetch(API + path, {
    headers: { 'content-type': 'application/json' },
    ...init,
  }).then((r) => r.json())
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => {
      const result = String(reader.result ?? '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.readAsDataURL(file)
  })
}

function extractTasks(raw: string | null): AnyTask[] {
  if (!raw) return []
  try {
    const data = JSON.parse(raw)
    const list = Array.isArray(data)
      ? data
      : Array.isArray((data as any)?.tasks)
        ? (data as any).tasks
        : Array.isArray((data as any)?.items)
          ? (data as any).items
          : []
    return (list as any[]).map((item: any) => ({
      id: item?.id ?? item?.taskId ?? item?.key,
      title: item?.title ?? item?.name ?? item?.prompt ?? '',
      status: item?.status ?? item?.column ?? item?.state ?? '',
    }))
  } catch {
    return []
  }
}

function normalizeStatus(status: unknown): string {
  return String(status ?? '').trim().toLowerCase()
}

function isManual(status: string): boolean {
  return /planning|待规划|todo|待办|backlog|needs.*selection|needs.*manual|manual/.test(status)
}

function isDone(status: string): boolean {
  return /done|completed|success|已完成/.test(status)
}

function isFailed(status: string): boolean {
  return /failed|error|cancelled|已失败|失败/.test(status)
}

function notifySound(kind: 'review' | 'done' | 'failed'): void {
  try {
    void fetch(`${API}/notify?kind=${kind}`).catch(() => { /* ignore */ })
  } catch {
    /* ignore */
  }
}

function browserBeep(kind: 'review' | 'done' | 'failed', volume = 100): void {
  try {
    const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext
    if (!Ctor) return
    const ctx = new Ctor()
    const seq = kind === 'review' ? [880, 660] : kind === 'done' ? [1046, 1318] : [330, 220]
    const peak = 0.25 * (Math.max(0, Math.min(100, Number(volume) || 100)) / 100)
    seq.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      osc.connect(gain)
      gain.connect(ctx.destination)
      const start = ctx.currentTime + i * 0.18
      const dur = 0.18
      gain.gain.setValueAtTime(peak, start)
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur)
      osc.start(start)
      osc.stop(start + dur)
    })
    setTimeout(() => void ctx.close().catch(() => { /* ignore */ }), 1200)
  } catch {
    /* ignore */
  }
}

function playClientSound(kind: 'review' | 'done' | 'failed', wavPath = '', volume = 100): void {
  const path = String(wavPath || '').trim()
  const vol = Math.max(0, Math.min(100, Number(volume) || 100)) / 100
  if (path) {
    try {
      const audio = new Audio(`${API}/file?path=${encodeURIComponent(path)}`)
      audio.volume = vol
      void audio.play().catch(() => browserBeep(kind, volume))
      return
    } catch {
      /* fallthrough to browser beep */
    }
  }
  browserBeep(kind, volume)
}

function refreshConfigCache(): void {
  jsonFetch('/config')
    .then((result) => { if (result?.config) configCache = result.config })
    .catch(() => { /* ignore */ })
}

function playConfiguredSound(kind: 'review' | 'done' | 'failed'): void {
  const wav = kind === 'review' ? configCache.reviewWav : kind === 'done' ? configCache.doneWav : configCache.failedWav
  const volume = configCache[`${kind}Volume`] ?? configCache.fallbackVolume ?? 100
  playClientSound(kind, wav || configCache.fallbackWav || '', volume)
}

function watchTaskBoard(ctx: any): void {
  const storage = (globalThis as any)?.localStorage as
    | { getItem(key: string): string | null }
    | undefined
  if (!storage) return

  const snapshot = new Map<string, string>()
  let initialized = false

  const scan = (): void => {
    const manualTitles: string[] = []
    const doneTitles: string[] = []
    const failedTitles: string[] = []

    for (const key of STORAGE_KEYS) {
      let raw: string | null = null
      try { raw = storage.getItem(key) } catch { continue }
      for (const task of extractTasks(raw)) {
        const id = String(task.id ?? task.title ?? '')
        const title = String(task.title ?? '')
        const status = normalizeStatus(task.status)
        if (!id) continue
        const prev = snapshot.get(id)
        snapshot.set(id, status)

        if (!initialized) {
          if (isManual(status) && !manualTitles.includes(title)) manualTitles.push(title)
          continue
        }
        if (isManual(status) && (!prev || !isManual(prev))) {
          if (!manualTitles.includes(title)) manualTitles.push(title)
        }
        if (isDone(status) && (!prev || !isDone(prev)) && !isFailed(prev ?? '')) {
          if (!doneTitles.includes(title)) doneTitles.push(title)
        }
        if (isFailed(status) && !isFailed(prev ?? '')) {
          if (!failedTitles.includes(title)) failedTitles.push(title)
        }
      }
    }

    initialized = true
    for (const title of manualTitles) playConfiguredSound('review')
    for (const title of doneTitles) playConfiguredSound('done')
    for (const title of failedTitles) playConfiguredSound('failed')
  }

  ctx.effect(() => {
    scan()
    const timer = setInterval(scan, 800)
    const onStorage = (event: any): void => {
      if (!event || event.key === null || STORAGE_KEYS.includes(event.key)) scan()
    }
    globalThis.addEventListener?.('storage', onStorage)
    return () => {
      clearInterval(timer)
      globalThis.removeEventListener?.('storage', onStorage)
    }
  }, 'dsh-sound-alert: task board watcher')
}

function mountSettingsPage(root: HTMLElement): void {
  const style = document.createElement('style')
  style.textContent = styles

  const page = el('div', 'dsh-sound-page')
  page.append(style)
  page.appendChild(el('h3', undefined, '声音提示设置'))

  const note = el('div', 'dsh-sound-note', '每个场景可设置自定义 .wav；留空则用系统蜂鸣。配置保存在本机，重启 DSH 后仍生效。')
  page.appendChild(note)

  const msg = el('div', 'dsh-sound-msg')
  page.appendChild(msg)

  const say = (text: string, isErr = false): void => {
    msg.textContent = text
    msg.classList.toggle('show', Boolean(text))
    msg.style.borderColor = isErr ? '#d33' : 'var(--theme-border,#333)'
  }

  // ── 控件 ──
  const enabled = el('input', 'dsh-sound-input') as HTMLInputElement
  enabled.type = 'checkbox'
  enabled.style.flex = '0 0 auto'
  const enabledWrap = el('div', 'dsh-sound-row')
  enabledWrap.append(el('label', undefined, '启用声音提示'), enabled)
  page.appendChild(enabledWrap)

  const cooldown = el('input', 'dsh-sound-input') as HTMLInputElement
  cooldown.type = 'number'
  cooldown.min = '0'
  cooldown.step = '100'
  const cooldownWrap = el('div', 'dsh-sound-row')
  cooldownWrap.append(el('label', undefined, '同事件冷却 (ms)'), cooldown)
  page.appendChild(cooldownWrap)

  type SoundField = {
    label: string
    input: HTMLInputElement
    volume: HTMLInputElement
    volumeLabel: HTMLElement
    kind: 'review' | 'done' | 'failed' | 'fallback'
  }
  const makeField = (label: string, kind: SoundField['kind']): SoundField => ({
    label,
    kind,
    input: el('input', 'dsh-sound-input') as HTMLInputElement,
    volume: el('input', 'dsh-sound-volume') as HTMLInputElement,
    volumeLabel: el('span', 'dsh-sound-volume-label'),
  })
  const fields: SoundField[] = [
    makeField('需要人工选择/审查', 'review'),
    makeField('任务完成', 'done'),
    makeField('任务失败', 'failed'),
    makeField('全局兜底音效', 'fallback'),
  ]

  for (const field of fields) {
    field.input.placeholder = '留空 = 系统蜂鸣，或 C:/path/to/sound.wav'

    field.volume.type = 'range'
    field.volume.min = '0'
    field.volume.max = '100'
    field.volume.step = '5'
    field.volume.value = '100'
    field.volumeLabel.textContent = '100%'
    field.volume.addEventListener('input', () => {
      field.volumeLabel.textContent = `${field.volume.value}%`
    })

    const hiddenFile = document.createElement('input')
    hiddenFile.type = 'file'
    hiddenFile.accept = 'audio/wav,.wav'
    hiddenFile.style.display = 'none'
    hiddenFile.addEventListener('change', async () => {
      const file = hiddenFile.files?.[0]
      if (!file) return
      try {
        say('上传中…')
        const dataBase64 = await fileToBase64(file)
        const result = await jsonFetch('/upload', {
          method: 'POST',
          body: JSON.stringify({ name: file.name, dataBase64 }),
        })
        if (!result?.ok) return say(result?.error ?? '上传失败', true)
        field.input.value = result.path ?? ''
        say(`已上传：${result.name ?? ''}`)
      } catch (error) {
        say('上传失败: ' + String(error), true)
      } finally {
        hiddenFile.value = ''
      }
    })

    const pickBtn = el('button', 'dsh-sound-btn ghost small', '选择音频…')
    pickBtn.addEventListener('click', () => hiddenFile.click())

    const testBtn = el('button', 'dsh-sound-btn ghost small', '试听')
    testBtn.addEventListener('click', () => {
      playClientSound(
        field.kind === 'fallback' ? 'review' : field.kind,
        field.input.value.trim(),
        Number(field.volume.value) || 100,
      )
    })

    const row = el('div', 'dsh-sound-row')
    row.append(
      el('label', undefined, field.label),
      field.input,
      pickBtn,
      hiddenFile,
      testBtn,
      field.volume,
      field.volumeLabel,
    )
    page.appendChild(row)
  }

  const manualTools = el('textarea', 'dsh-sound-input') as HTMLTextAreaElement
  manualTools.rows = 3
  manualTools.placeholder = 'ask_user_question, exit_plan_mode, my_confirm_tool'
  const toolsRow = el('div', 'dsh-sound-row')
  toolsRow.style.alignItems = 'flex-start'
  toolsRow.append(el('label', undefined, '额外“人工选择”工具'), manualTools)
  page.appendChild(toolsRow)

  const saveBtn = el('button', 'dsh-sound-btn', '保存设置')
  saveBtn.addEventListener('click', async () => {
    try {
      const manualList = manualTools.value
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
      const result = await jsonFetch('/config', {
        method: 'POST',
        body: JSON.stringify({
          enabled: enabled.checked,
          cooldownMs: Number(cooldown.value) || 1200,
          fallbackWav: fields.find((f) => f.kind === 'fallback')!.input.value.trim(),
          reviewWav: fields.find((f) => f.kind === 'review')!.input.value.trim(),
          doneWav: fields.find((f) => f.kind === 'done')!.input.value.trim(),
          failedWav: fields.find((f) => f.kind === 'failed')!.input.value.trim(),
          fallbackVolume: Number(fields.find((f) => f.kind === 'fallback')!.volume.value) || 100,
          reviewVolume: Number(fields.find((f) => f.kind === 'review')!.volume.value) || 100,
          doneVolume: Number(fields.find((f) => f.kind === 'done')!.volume.value) || 100,
          failedVolume: Number(fields.find((f) => f.kind === 'failed')!.volume.value) || 100,
          manualTools: manualList,
        }),
      })
      if (!result?.ok) return say(result?.error ?? '保存失败', true)
      if (result?.config) configCache = result.config
      say('已保存，实时生效')
    } catch (error) {
      say('保存失败: ' + String(error), true)
    }
  })
  page.appendChild(saveBtn)

  // ── 加载当前配置 ──
  jsonFetch('/config')
    .then((result) => {
      if (!result?.ok || !result.config) return say('读取配置失败', true)
      const cfg = result.config
      enabled.checked = cfg.enabled !== false
      cooldown.value = String(cfg.cooldownMs ?? 1200)
      fields.find((f) => f.kind === 'review')!.input.value = cfg.reviewWav ?? ''
      fields.find((f) => f.kind === 'done')!.input.value = cfg.doneWav ?? ''
      fields.find((f) => f.kind === 'failed')!.input.value = cfg.failedWav ?? ''
      fields.find((f) => f.kind === 'fallback')!.input.value = cfg.fallbackWav ?? ''
      for (const kind of ['review', 'done', 'failed', 'fallback'] as const) {
        const field = fields.find((f) => f.kind === kind)!
        const volume = cfg[`${kind}Volume`] ?? 100
        field.volume.value = String(volume)
        field.volumeLabel.textContent = `${volume}%`
      }
      manualTools.value = Array.isArray(cfg.manualTools) ? cfg.manualTools.join(', ') : ''
    })
    .catch((error) => say('读取配置失败: ' + String(error), true))

  root.appendChild(page)
}

function SoundSettingsPage(): any {
  const ref = React.useRef<HTMLDivElement | null>(null)
  React.useEffect(() => {
    if (ref.current) {
      mountSettingsPage(ref.current)
      return () => { if (ref.current) ref.current.replaceChildren() }
    }
  }, [])
  return React.createElement('div', { ref })
}

export function apply(ctx: any): void {
  // Web 设置页：DSH 当前 slots API 是两参 register(options, component)
  ctx.effect(() => ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'dsh-sound-alert-settings',
        order: 80,
        label: () => '声音提示',
      },
      SoundSettingsPage,
    ),
  ), 'dsh-sound-alert: settings section')

  // 加载当前音效配置 + 订阅 host 真实事件（SSE），在浏览器播放
  refreshConfigCache()
  ctx.effect(() => {
    const es = new EventSource(`${API}/events`)
    es.addEventListener('sound', (event: any) => {
      try {
        const data = JSON.parse(event.data)
        const kind = data.kind === 'failed' ? 'failed' : data.kind === 'done' ? 'done' : 'review'
        playConfiguredSound(kind)
      } catch {
        /* 忽略坏事件 */
      }
    })
    return () => es.close()
  }, 'dsh-sound-alert: sse listener')

  // 任务看板监听（后台）
  watchTaskBoard(ctx)
}