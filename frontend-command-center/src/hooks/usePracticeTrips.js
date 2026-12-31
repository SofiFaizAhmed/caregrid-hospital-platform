import { useCallback, useRef, useState } from 'react'
import { useStore } from 'react-redux'
import { changePracticeTrip, fetchPracticeTrips } from '../services/api.js'
import { executeWithAuthRefresh } from '../store/authRefresh.js'
import { usePracticeFeed } from './usePracticeFeed.js'

export function usePracticeTrips(hospitalCode, enabled = true) {
  const store = useStore()
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const pending = useRef(false)
  const load = useCallback(signal => executeWithAuthRefresh(store,
    token => fetchPracticeTrips(token, hospitalCode, signal)), [store, hospitalCode])
  const { data, error, refresh } = usePracticeFeed(enabled ? load : null, 5000, 'trips')

  async function submit(action, fields) {
    if (!enabled || pending.current || !data || error) return false
    pending.current = true
    setSaving(true)
    setMessage('')
    try {
      await executeWithAuthRefresh(store, token =>
        changePracticeTrip(token, { action, hospitalCode, ...fields }))
      return true
    } catch (err) {
      setMessage(err.message || 'Unable to update the practice request. Check its current status.')
      return false
    } finally {
      await refresh(true)
      pending.current = false
      setSaving(false)
    }
  }

  function retry() {
    setMessage('')
    refresh()
  }

  return { data, submit, retry, disabled: saving || !data || error,
    message: error ? 'Practice status unavailable. Refresh to check before retrying.' : message }
}
