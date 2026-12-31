// A hint only. Never pass an API result, record ID, receipt or credential between tabs.
const topics = new Set(['beds', 'queue', 'capacity', 'trips'])
const channelName = 'caregrid-refresh-v1'

export function writeTopic(path, method, data) {
  if (!['POST', 'PATCH'].includes(method)) return null
  if (path === '/api/core/practice/ambulance') return 'trips'
  if (path === '/api/core/city/capacity') return 'capacity'
  if (/^\/api\/core\/(?:opd-(queues|tokens)\/|hospitals\/[^/]+\/opd-queues)/.test(path)) return 'queue'
  if (data?.proposedBedNumbers || data?.replayed) return null
  return /^\/api\/core\/(beds\/|admissions$|hospitals\/[^/]+\/(wards\/|public-visibility$|confirm-beds$))/.test(path)
    ? 'beds' : null
}

export function publishChange(topic) {
  if (typeof window === 'undefined' || !topics.has(topic)) return
  window.dispatchEvent(new CustomEvent(channelName, { detail: topic }))
  try {
    const channel = new BroadcastChannel(channelName)
    channel.postMessage(topic)
    channel.close()
  } catch {
    // Private browsing may block channels. Focus and the normal timer still refresh.
  }
}

export function changedTopics(previous, next) {
  return ['beds', 'queue', 'capacity'].filter(key =>
    typeof previous?.[key] === 'string' && typeof next?.[key] === 'string' && previous[key] !== next[key])
}

// One lightweight read per visible practice dashboard, even with multiple panels.
export function watchServer(base) {
  let previous, current
  async function check() {
    if (document.hidden || current) return
    const request = new AbortController()
    current = request
    const timeout = setTimeout(() => request.abort(), 2900)
    try {
      const response = await fetch(base + '/api/core/practice/changes', {
        cache: 'no-store', signal: request.signal,
      })
      if (!response.ok) return
      const next = await response.json()
      if (request.signal.aborted) return
      for (const key of changedTopics(previous, next)) {
        window.dispatchEvent(new CustomEvent(channelName, { detail: key }))
      }
      previous = next
    } catch {
      // Normal dashboard fetches own the connection and retry UI.
    } finally {
      clearTimeout(timeout)
      current = null
    }
  }
  check()
  const timer = setInterval(check, 3000)
  return () => {
    clearInterval(timer)
    current?.abort()
  }
}

export function watchChanges(refresh, accepts = () => true) {
  let timer, channel
  function receive(topic) {
    if (!topics.has(topic) || !accepts(topic) || timer) return
    timer = setTimeout(() => {
      timer = null
      if (!document.hidden) refresh()
    }, 120)
  }
  const local = event => receive(event.detail)
  window.addEventListener(channelName, local)
  try {
    channel = new BroadcastChannel(channelName)
    channel.onmessage = event => receive(event.data)
  } catch { /* Same-page notifications still work. */ }
  return () => {
    clearTimeout(timer)
    channel?.close()
    window.removeEventListener(channelName, local)
  }
}
