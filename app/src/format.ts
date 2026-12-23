import type { Meeting, Segment } from './api'

const time = new Intl.DateTimeFormat('ja-JP', { hour: 'numeric', minute: '2-digit' })
const day = new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric' })
const year = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' })

/** 今日 14:00 */
export function startedAt(id: number, now = new Date()): string {
  const date = new Date(id)
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const daysAgo = Math.round((midnight(now) - midnight(date)) / 86_400_000)
  const sameYear = date.getFullYear() === now.getFullYear()
  const name = ['今日', '昨日'][daysAgo] ?? (sameYear ? day : year).format(date)
  return `${name} ${time.format(date)}`
}

export function titleOf(meeting: Pick<Meeting, 'id' | 'title'>): string {
  return meeting.title.trim() || `${day.format(meeting.id)} ${time.format(meeting.id)} の会議`
}

/** 42 分 */
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return `${Math.round(seconds)} 秒`
  return minutes < 60 ? `${minutes} 分` : `${Math.floor(minutes / 60)} 時間 ${minutes % 60} 分`
}

/** 12:31 or 1:02:31 */
export function clock(seconds: number): string {
  const s = Math.floor(seconds)
  const pad = (n: number) => String(n).padStart(2, '0')
  const minutes = Math.floor(s / 60) % 60
  const hours = Math.floor(s / 3600)
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(s % 60)}` : `${pad(minutes)}:${pad(s % 60)}`
}

export const speaker = (source: Segment['source']) => (source === 'mic' ? '自分' : '相手')

/** The transcript as text to paste elsewhere. */
export function plainText(title: string, segments: Segment[], memo: string): string {
  const lines = segments.map((s) => `${clock(s.start)} ${speaker(s.source)}: ${s.text}`)
  const parts = [title, lines.join('\n')]
  if (memo.trim()) parts.push(`メモ\n${memo.trim()}`)
  return parts.join('\n\n')
}
