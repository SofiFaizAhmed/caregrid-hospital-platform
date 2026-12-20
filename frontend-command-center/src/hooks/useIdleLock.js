import { useCallback, useEffect, useRef, useState } from 'react'
import { useDispatch } from 'react-redux'
import { lockSession } from '../store/authSlice.js'
import { computeIdleState, parseIdleConfig } from '../utils/idleLock.js'

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll']
const ACTIVITY_THROTTLE_MS = 1000
const CHECK_INTERVAL_MS = 1000

const IDLE_CONFIG = parseIdleConfig({
  timeoutMs: import.meta.env.VITE_IDLE_TIMEOUT_MS,
  warningMs: import.meta.env.VITE_IDLE_WARNING_MS,
})

/**
 * Shared-workstation client-side idle lock hook.
 * Clears in-memory JWTs and Redux hospital data after timeoutMs of inactivity.
 * Note: server-side JWT revocation is a separate future step.
 */
export function useIdleLock(isAuthenticated) {
  const dispatch = useDispatch()
  const [isWarning, setIsWarning] = useState(false)
  const [remainingSeconds, setRemainingSeconds] = useState(
    Math.ceil(IDLE_CONFIG.timeoutMs / 1000)
  )

  const lastActivityAtRef = useRef(0)
  const lastThrottleAtRef = useRef(0)
  const lockedRef = useRef(false)

  const resetActivity = useCallback(() => {
    const now = Date.now()
    lastActivityAtRef.current = now
    lastThrottleAtRef.current = now
    lockedRef.current = false
    setIsWarning(false)
    setRemainingSeconds(Math.ceil(IDLE_CONFIG.timeoutMs / 1000))
  }, [])

  useEffect(() => {
    if (!isAuthenticated) {
      lockedRef.current = false
      return undefined
    }

    const startNow = Date.now()
    lastActivityAtRef.current = startNow
    lastThrottleAtRef.current = startNow
    lockedRef.current = false

    function checkIdleState() {
      if (lockedRef.current) {
        return
      }

      const next = computeIdleState({
        nowMs: Date.now(),
        lastActivityAt: lastActivityAtRef.current,
        timeoutMs: IDLE_CONFIG.timeoutMs,
        warningMs: IDLE_CONFIG.warningMs,
      })

      if (next.isLocked) {
        lockedRef.current = true
        setIsWarning(false)
        setRemainingSeconds(0)
        dispatch(lockSession())
        return
      }

      setIsWarning(next.isWarning)
      setRemainingSeconds(next.remainingSeconds)
    }

    function handleActivity() {
      if (lockedRef.current) {
        return
      }
      const now = Date.now()
      // Check first so activity after a sleeping tab still locks instead of silently extending.
      const before = computeIdleState({
        nowMs: now,
        lastActivityAt: lastActivityAtRef.current,
        timeoutMs: IDLE_CONFIG.timeoutMs,
        warningMs: IDLE_CONFIG.warningMs,
      })
      if (before.isLocked) {
        checkIdleState()
        return
      }
      if (now - lastThrottleAtRef.current < ACTIVITY_THROTTLE_MS) {
        return
      }
      lastThrottleAtRef.current = now
      lastActivityAtRef.current = now
      setIsWarning(false)
      setRemainingSeconds(Math.ceil(IDLE_CONFIG.timeoutMs / 1000))
    }

    function handleVisibilityOrFocus() {
      checkIdleState()
    }

    const intervalId = window.setInterval(checkIdleState, CHECK_INTERVAL_MS)

    ACTIVITY_EVENTS.forEach((eventName) => {
      window.addEventListener(eventName, handleActivity, { passive: true })
    })
    document.addEventListener('visibilitychange', handleVisibilityOrFocus)
    window.addEventListener('focus', handleVisibilityOrFocus)

    return () => {
      window.clearInterval(intervalId)
      ACTIVITY_EVENTS.forEach((eventName) => {
        window.removeEventListener(eventName, handleActivity)
      })
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus)
      window.removeEventListener('focus', handleVisibilityOrFocus)
    }
  }, [isAuthenticated, dispatch])

  return {
    isWarning: isAuthenticated && isWarning,
    remainingSeconds,
    resetActivity,
  }
}
