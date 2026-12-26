import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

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
  /** The transcript is being made anew, and the previous one can be taken back. */
  has_previous: boolean
  upload: Upload | null
}

/** Where the page of the meeting on Artifact Share stands. `old` means that the texts on this PC changed
 * since, `gone` that the user deleted it there or gave it away. */
export type Upload = { on: boolean; page: 'none' | 'old' | 'current' | 'gone'; stamp: string }

export type Setup = {
  model: { state: 'downloading' | 'waiting'; share: number } | { state: 'ready' }
  mic_heard: boolean
  /** A newer version was downloaded, and nothing would be interrupted by it. */
  update_ready: boolean
  /** The app may save transcripts to Artifact Share. */
  signed_in: boolean
  /** Meetings get pages on Artifact Share by themselves. */
  has_pages: boolean
}

export type Notes = {
  title: string
  memo: string
  /** The names of the voices in the system audio, by their number. Empty where there is none. */
  speakers: string[]
  /** The meeting that this one continues. */
  follows: number | null
  /** The meeting goes to its page on Artifact Share. */
  uploads: boolean
}

export type Segment = {
  source: 'mic' | 'system'
  start: number
  end: number
  /** The number of the voice, from 0, if it was told apart. */
  speaker?: number | null
  text: string
}

export type Detail = { notes: Notes; segments: Segment[]; audio: [string, string]; transcript_shared: boolean; minutes_shared: boolean }

export type Assistant = 'claude' | 'chatgpt'
export type SharedText = 'transcript' | 'minutes'

/** `since` is the earlier meeting that it comes from, if it was carried over. */
export type Todo = { what: string; who: string; due: string; at: string | null; done: boolean; since: number | null }

/** `at` is the time in the recording as the transcript writes it. */
export type Minutes = {
  overview: string
  decisions: { text: string; at: string | null }[]
  todos: Todo[]
  topics: { title: string; points: string[]; at: string | null }[]
  /** The user changed what the assistant wrote. */
  edited: boolean
}
export type MinutesView = {
  work: { state: 'idle' } | { state: 'writing' | 'failed'; assistant: Assistant }
  minutes: Minutes | null
}

/** What the small window over a meeting asks. */
export type Notice = { kind: 'started'; app: 'zoom' | 'teams' | 'browser' } | { kind: 'ending' }

export const loadNotice = () => invoke<Notice | null>('notice')
export const answerNotice = (accept: boolean) => invoke<void>('answer_notice', { accept })
export const listMeetings = () => invoke<Meeting[]>('meetings')
export const loadSetup = () => invoke<Setup>('setup')
/** Answers whether the microphone delivers sound. */
export const tryRecording = () => invoke<boolean>('try_recording')
/** Does not return when it worked, because the new version starts. */
export const updateApp = () => invoke<void>('update')
/** Calls `show` when a web page asks for a new meeting. Answers how to stop that. */
export function onNewMeeting(show: () => void) {
  const stop = listen('new-meeting', show)
  return () => void stop.then((unlisten) => unlisten())
}
export const startMeeting = () => invoke<number>('start')
export const stopMeeting = (id: number) => invoke<void>('stop', { id })
export const loadNotes = (id: number) => invoke<Notes>('notes', { id })
export const saveNotes = (id: number, notes: Notes) => invoke<void>('save_notes', { id, notes })
export const retryTranscript = (id: number) => invoke<void>('retry', { id })
/** Makes the transcript anew. The previous one stays until that is done. */
export const redoTranscript = (id: number) => invoke<void>('redo', { id })
export const takeBackTranscript = (id: number) => invoke<void>('go_back', { id })
export const deleteMeeting = (id: number) => invoke<void>('delete', { id })

/** Opens the browser. Answers the code that it shows too. */
export const startSignIn = () => invoke<string>('start_sign_in')
/** Returns once the user has agreed in the browser. */
export const finishSignIn = () => invoke<void>('finish_sign_in')
export const cancelSignIn = () => invoke<void>('cancel_sign_in')
/** Saves the text where only the user can open it, and answers its address. */
export const saveShared = (id: number, text: SharedText, markdown: string) =>
  invoke<string>('save_shared', { id, text, markdown })
/** What `savePage` puts beside the minutes, where only the user sees it. */
type PageMeeting = {
  started_at: string
  seconds: number
  transcript: { start: number; speaker: string; text: string }[]
  notes: string
}
export const loadPageStamp = (id: number) => invoke<string>('page_stamp', { id })
export const savePage = (page: { id: number; markdown: string; meeting: PageMeeting; stamp: string; again: boolean }) =>
  invoke<void>('save_page', page)
/** Opens the browser. A meeting without minutes shows its transcript there. */
export const openShared = (id: number, text: SharedText) => invoke<void>('open_shared', { id, text })

/** The assistants on this PC that the user is signed in to. */
export const loadAssistants = () => invoke<Assistant[]>('assistants')
export const loadMinutes = (id: number) => invoke<MinutesView>('minutes', { id })
/** Returns at once. The minutes show up in `loadMinutes`. */
export const writeMinutes = (id: number, assistant: Assistant, request: string, carried: Todo[]) =>
  invoke<void>('write_minutes', { id, assistant, request, carried })
/** What a meeting that continues this one takes over. */
export const openTodos = (id: number) => invoke<Todo[]>('open_todos', { id })
export const saveMinutes = (id: number, minutes: Minutes) => invoke<void>('save_minutes', { id, minutes })
export const stopMinutes = (id: number) => invoke<void>('stop_minutes', { id })

/** The AI agents on this PC, and whether they know how to read the meetings. */
export type AgentSkill = { agents: string[]; installed: boolean }
export const loadAgentSkill = () => invoke<AgentSkill>('agent_skill')
export const installAgentSkill = () => invoke<void>('install_agent_skill')
export const removeAgentSkill = () => invoke<void>('remove_agent_skill')

/** Opens a chat in the browser with `prompt` in its input field. */
export const askAssistant = (assistant: Assistant, prompt: string) => invoke<void>('ask_assistant', { assistant, prompt })

export async function loadDetail(id: number): Promise<Detail> {
  const { audio, ...rest } = await invoke<Detail>('detail', { id })
  return { ...rest, audio: [convertFileSrc(audio[0]), convertFileSrc(audio[1])] }
}
