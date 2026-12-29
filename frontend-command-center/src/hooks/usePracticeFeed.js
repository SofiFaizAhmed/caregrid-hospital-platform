import { useCallback, useEffect, useRef, useState } from 'react'

// An older request can never finish over a newer edit or a different session.
export function usePracticeFeed(load) {
  const [state, setState] = useState({ data: null, busy: true, error: false })
  const active = useRef(null)
  const refresh = useCallback(async (replace = false) => {
    if (active.current && !replace) return
    active.current?.abort()
    const request = new AbortController()
    active.current = request
    setState(s => ({ ...s, busy: true }))
    try {
      const data = await load(request.signal)
      if (active.current === request) {
        setState({ data, busy: false, error: false, checked: new Date() })
      }
    } catch {
      if (active.current === request) setState(s => ({ ...s, busy: false, error: true }))
    } finally {
      if (active.current === request) active.current = null
    }
  }, [load])
  useEffect(() => {
    const check = () => { if (!document.hidden) refresh() }
    check()
    const timer = setInterval(check, 15000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      active.current?.abort()
      active.current = null
    }
  }, [refresh])
  return { ...state, refresh }
}
