// Waits for a button in the window of the installed Windows app, and can press it.
// The app must run with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222.
// Usage: node scripts/window.mjs <text of the button> [--press]
const [text, press] = process.argv.slice(2)
const GIVE_UP_AFTER_MS = 120_000

const look = `(() => {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(text)})
  if (button && ${press === '--press'}) button.click()
  return button ? 'found' : document.body.innerText
})()`

/** Answers "found" or what the window shows instead. */
async function find() {
  const pages = await (await fetch('http://127.0.0.1:9222/json')).json()
  const page = pages.find((p) => p.type === 'page')
  if (!page) return 'no page'
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  try {
    return await new Promise((resolve, reject) => {
      socket.onerror = (event) => reject(event.error ?? new Error('the socket failed'))
      socket.onopen = () =>
        socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: look } }))
      socket.onmessage = ({ data }) => resolve(String(JSON.parse(data).result?.result?.value ?? data))
    })
  } finally {
    socket.close()
  }
}

const start = Date.now()
for (;;) {
  const seen = await find().catch((error) => `${error} ${error.cause ?? ''}`)
  if (seen === 'found') break
  if (Date.now() - start > GIVE_UP_AFTER_MS) throw new Error(`no button "${text}", but: ${seen}`)
  await new Promise((resolve) => setTimeout(resolve, 1000))
}
console.log(`found "${text}"`)
