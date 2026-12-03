import React, { useEffect, useState } from 'react'
import { systemClockAPI } from '../services/api'
import './BoardClock.css'

function formatClock(value) {
  if (!value) return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return String(value)
  return parsed.toLocaleString()
}

export default function BoardClock() {
  const [value, setValue] = useState('')
  const [status, setStatus] = useState({ set: false, now: null, anchor: null })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const refresh = async () => {
    try {
      const response = await systemClockAPI.get({ timeout: 8000 })
      const next = response?.data || { set: false, now: null, anchor: null }
      setStatus(next)
      setError('')
      if (next.set && next.anchor) {
        setValue(String(next.anchor).slice(0, 16))
      }
    } catch (_err) {
      setError('Board clock unavailable')
    }
  }

  useEffect(() => {
    let mounted = true
    const tick = async () => {
      if (!mounted) return
      await refresh()
    }
    tick()
    const timer = setInterval(tick, 15000)
    return () => {
      mounted = false
      clearInterval(timer)
    }
  }, [])

  const handleSet = async () => {
    if (!value) {
      setError('Choose a date and time first')
      return
    }
    try {
      setBusy(true)
      setError('')
      const response = await systemClockAPI.set(value)
      setStatus(response?.data || { set: true, disabled: true, anchor: value })
      setMessage('Saved for this power cycle')
    } catch (err) {
      const detail = err?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Could not save the board time')
    } finally {
      setBusy(false)
    }
  }

  const locked = !!status?.set

  return (
    <section className="board-clock" aria-label="Board date and time">
      <div className="board-clock-top">
        <span className="board-clock-title">Board date and time</span>
        <span className={`board-clock-state ${locked ? 'locked' : 'open'}`}>
          {locked ? 'Locked' : 'Optional'}
        </span>
      </div>
      <div className="board-clock-controls">
        <input
          type="datetime-local"
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setMessage('')
            setError('')
          }}
          disabled={locked || busy}
          aria-label="Board date and time"
        />
        <button type="button" onClick={handleSet} disabled={locked || busy}>
          {busy ? 'Saving' : 'Set'}
        </button>
      </div>
      <p className="board-clock-note">
        {error || message || (locked
          ? `In use until the next power-on. Now ${formatClock(status.now)}`
          : 'Set once after power-on. A run still needs its own date and time.')}
      </p>
    </section>
  )
}
