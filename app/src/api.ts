import { convertFileSrc, invoke } from '@tauri-apps/api/core'

export type Status =
  | { state: 'empty' | 'interrupted' | 'recorded' | 'transcribed' }
  | { state: 'recording'; seconds: number; mic_level: number; system_level: number }
  | { state: 'transcribing'; progress: number }

export type Meeting = {
  /** When it started, in milliseconds since 1970. */
  id: number
  title: string
  seconds: number | null
  status: Status
  remaining_seconds: number | null
  failure: string | null
}

export type Setup = {
  model: { state: 'downloading' | 'waiting'; share: number } | { state: 'ready' }
  mic_heard: boolean
  /** A newer version was downloaded, and nothing would be interrupted by it. */
  update_ready: boolean
}

export type Notes = { title: string; memo: string }

export type Segment = { source: 'mic' | 'system'; start: number; end: number; text: string }

export type Detail = { notes: Notes; segments: Segment[]; audio: [string, string] }

export const listMeetings = () => invoke<Meeting[]>('meetings')
export const loadSetup = () => invoke<Setup>('setup')
/** Answers whether the microphone delivers sound. */
export const tryRecording = () => invoke<boolean>('try_recording')
/** Does not return when it worked, because the new version starts. */
export const updateApp = () => invoke<void>('update')
export const startMeeting = () => invoke<number>('start')
export const stopMeeting = (id: number) => invoke<void>('stop', { id })
export const loadNotes = (id: number) => invoke<Notes>('notes', { id })
export const saveNotes = (id: number, notes: Notes) => invoke<void>('save_notes', { id, notes })
export const retryTranscript = (id: number) => invoke<void>('retry', { id })
export const deleteMeeting = (id: number) => invoke<void>('delete', { id })

export async function loadDetail(id: number): Promise<Detail> {
  const { audio, ...rest } = await invoke<Detail>('detail', { id })
  return { ...rest, audio: [convertFileSrc(audio[0]), convertFileSrc(audio[1])] }
}
