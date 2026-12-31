import { useCallback, useEffect, useRef, useState } from 'react'

import { API_BASE_URL } from '../services/api.js'
import { localPractice, hostedPortfolio } from '../utils/practice.js'
import { watchChanges, watchServer } from '../utils/feedChanges.js'

// An older request can never finish over a newer edit or a different session.
export function usePracticeFeed(load, intervalMs = 15000, scope = 'all') {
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
    if (!load) return
    const check = () => { if (!document.hidden) refresh() }
    const stopServer = scope !== 'trips' && (localPractice || hostedPortfolio) ? watchServer(API_BASE_URL) : null
    const unwatch = watchChanges(() => refresh(true), topic =>
      scope === 'trips' ? topic === 'trips' : scope === 'directory' ? topic !== 'trips' : true)
    check()
    const timer = setInterval(check, intervalMs)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      stopServer?.()
      unwatch()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      active.current?.abort()
      active.current = null
    }
  }, [refresh, load, intervalMs, scope])
  return { ...state, refresh }
}
