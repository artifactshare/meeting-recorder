// Waits for a button in the window of the installed Windows app, and can press it.
// The app must run with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222.
// Usage: node scripts/window.mjs <text of the button> [--press]
const [text, press] = process.argv.slice(2)
const GIVE_UP_AFTER_MS = 120_000

const look = `(() => {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(text)})
  if (button && ${press === '--press'}) button.click()
  return button !== undefined
})()`

async function find() {
  const pages = await (await fetch('http://127.0.0.1:9222/json')).json()
  const page = pages.find((p) => p.type === 'page')
  if (!page) return false
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  try {
    return await new Promise((resolve, reject) => {
      socket.onerror = reject
      socket.onopen = () =>
        socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: look } }))
      socket.onmessage = ({ data }) => resolve(JSON.parse(data).result?.result?.value === true)
    })
  } finally {
    socket.close()
  }
}

const start = Date.now()
while (!(await find().catch(() => false))) {
  if (Date.now() - start > GIVE_UP_AFTER_MS) throw new Error(`no button "${text}"`)
  await new Promise((resolve) => setTimeout(resolve, 1000))
}
console.log(`found "${text}"`)
