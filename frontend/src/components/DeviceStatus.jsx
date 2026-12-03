import React, { useState, useEffect, useRef } from 'react'
import { cameraAPI, gpioAPI, systemAPI } from '../services/api'
import { getApiCooldownState } from '../services/api'
import { shouldThrottleClientNoise } from '../services/api'
import './DeviceStatus.css'

const STATUS_BASE_MS = 7000
const STATUS_MAX_MS = 25000
const CAMERA_BASE_MS = 5000
const CAMERA_MAX_MS = 20000
const CAMERA_INFO_TIMEOUT_MIN_MS = 4500
const GPIO_BASE_MS = 900
const GPIO_MAX_MS = 3500

function getBackoffDelay(baseMs, maxMs, failureCount) {
  const step = Math.max(0, Math.min(4, Number(failureCount || 0)))
  return Math.min(maxMs, baseMs * (2 ** step))
}

function formatTemperature(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '--'
  return `${number.toFixed(1)}°C`
}

function formatTimestamp(value) {
  if (!value) return '--'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return String(value)
  return parsed.toLocaleString()
}

function heatBadgeClass(level) {
  if (level === 'hot') return 'degraded'
  if (level === 'warm') return 'warning'
  if (level === 'normal') return 'healthy'
  return 'warning'
}

function previousWasHot(previous) {
  const peak = Number(previous?.peak_c)
  return previous?.level === 'hot' || previous?.level === 'warm' || (Number.isFinite(peak) && peak >= 70)
}

function boardHeatNote(heat, softwareAnswering) {
  const last = formatTemperature(heat?.hottest_c)
  const when = formatTimestamp(heat?.reading_at)
  const earlier = heat?.previous
  if (!softwareAnswering) {
    if (heat?.level === 'hot' || heat?.level === 'warm') {
      return `The page is open, but the board software has stopped answering. The last reading while it was still running was ${last} at ${when}.`
    }
    if (heat?.available) {
      return `The page is open, but the board software has stopped answering. The last reading was ${last} at ${when}, which is not a hot chip.`
    }
    return 'The page is open, but the board software has stopped answering. No chip temperature was saved.'
  }
  if (earlier && previousWasHot(earlier)) {
    const peak = formatTemperature(earlier.peak_c)
    const peakWhen = formatTimestamp(earlier.peak_at || earlier.last_at)
    return `Before this software start, the chip reached ${peak} at ${peakWhen} while the software was still running. If the website would not load after that, the board was already hot. This page cannot show a warning during the time it is unable to load.`
  }
  if (!heat?.available) {
    return 'Software is answering. The chip temperature sensor is not visible, so heat cannot be shown from this page.'
  }
  if (heat.level === 'hot') {
    return 'Software is answering. The board chip is hot. If the website then stops loading, the saved reading shows the chip was hot while the software was still running.'
  }
  if (heat.level === 'warm') {
    return 'Software is answering. The board chip is warm. Warm starts at 70°C and hot starts at 80°C on the chip sensor.'
  }
  if (earlier?.peak_c != null) {
    return `Software is answering and the chip is normal now. Before this start, the last saved chip temperature was ${formatTemperature(earlier.peak_c)} at ${formatTimestamp(earlier.peak_at || earlier.last_at)}, which is not a hot chip.`
  }
  return 'Software is answering. The board chip is in the normal range. The temperature is saved on the board even when the website cannot be opened.'
}

export const DeviceStatus = () => {
  const [status, setStatus] = useState(null)
  const [cameraIds, setCameraIds] = useState(['cam1'])
  const cameraIdsRef = useRef(['cam1'])
  const [cameras, setCameras] = useState({ cam1: null })
  const [cameraLastUpdatedAt, setCameraLastUpdatedAt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isRecoveringCamera, setIsRecoveringCamera] = useState({ cam1: false, cam2: false })
  const [recoverMessage, setRecoverMessage] = useState({ cam1: '', cam2: '' })
  const [error, setError] = useState(null)
  const [isCameraRefreshing, setIsCameraRefreshing] = useState(false)
  const [statusFailures, setStatusFailures] = useState(0)
  const [cameraFailures, setCameraFailures] = useState(0)
  const [liveGpio, setLiveGpio] = useState(null)
  const statusFailuresRef = useRef(0)
  const cameraFailuresRef = useRef(0)
  const gpioFailuresRef = useRef(0)

  const fetchStatus = async () => {
    const cooldown = getApiCooldownState()
    if (cooldown.active) {
      return false
    }

    try {
      setIsRefreshing(true)
      const response = await systemAPI.getStatus()
      setStatus(response.data)
      const ids = Object.keys(response?.data?.cameras || {})
      if (ids.length > 0) {
        cameraIdsRef.current = ids
        setCameraIds(ids)
      }
      statusFailuresRef.current = 0
      setStatusFailures(0)
      setError(null)
      return true
    } catch (err) {
      if (!shouldThrottleClientNoise('device_status_fetch_failed')) {
        console.error('Failed to fetch device status:', err)
      }
      statusFailuresRef.current += 1
      setStatusFailures(statusFailuresRef.current)
      setError((prev) => {
        if (status) {
          // Keep stale status visible and rely on warning banner instead of hard error card.
          return null
        }
        return prev || 'Waiting for device status… network unstable, retrying.'
      })
      return false
    } finally {
      setIsRefreshing(false)
      setLoading(false)
    }
  }

  const fetchCameras = async () => {
    const cooldown = getApiCooldownState()
    if (cooldown.active) {
      return false
    }

    try {
      const ids = cameraIdsRef.current && cameraIdsRef.current.length > 0
        ? cameraIdsRef.current
        : ['cam1']
      const cameraInfoTimeoutMs = Math.max(
        CAMERA_INFO_TIMEOUT_MIN_MS,
        getBackoffDelay(CAMERA_BASE_MS, CAMERA_MAX_MS, cameraFailuresRef.current)
      )

      const responses = await Promise.allSettled(
        ids.map((id) => cameraAPI.getInfo(id, { timeout: cameraInfoTimeoutMs }))
      )

      setCameras((prev) => {
        const next = { ...prev }
        responses.forEach((result, index) => {
          const id = ids[index]
          if (result.status === 'fulfilled') {
            next[id] = result.value?.data || null
          }
        })
        return next
      })

      if (responses.some((result) => result.status === 'fulfilled')) {
        setCameraLastUpdatedAt(Date.now())
        cameraFailuresRef.current = 0
        setCameraFailures(0)
        return true
      }
      cameraFailuresRef.current += 1
      setCameraFailures(cameraFailuresRef.current)
      return false
    } catch (_err) {
      // Ignore - keep last known camera state to avoid UI flicker.
      cameraFailuresRef.current += 1
      setCameraFailures(cameraFailuresRef.current)
      return false
    }
  }

  const fetchGpioLive = async () => {
    try {
      // Keep GPIO live updates independent from heavy system/sensor status calls.
      const response = await gpioAPI.getStatus()
      const gpioState = response?.data?.gpio || null
      if (gpioState) {
        setLiveGpio(gpioState)
        setStatus((prev) => (prev ? { ...prev, gpio: gpioState } : prev))
        gpioFailuresRef.current = 0
        return true
      }
      gpioFailuresRef.current += 1
      return false
    } catch (_err) {
      gpioFailuresRef.current += 1
      return false
    }
  }

  useEffect(() => {
    let mounted = true
    let statusTimer = null
    let cameraTimer = null
    let gpioTimer = null
    let statusInFlight = false
    let cameraInFlight = false
    let gpioInFlight = false

    const scheduleStatus = (delayMs = STATUS_BASE_MS) => {
      if (!mounted) return
      statusTimer = setTimeout(async () => {
        const cooldown = getApiCooldownState()
        if (cooldown.active) {
          scheduleStatus(Math.max(STATUS_BASE_MS, cooldown.remainingMs + 300))
          return
        }

        if (!statusInFlight) {
          statusInFlight = true
          const ok = await fetchStatus()
          statusInFlight = false
          const nextMs = ok
            ? STATUS_BASE_MS
            : getBackoffDelay(STATUS_BASE_MS, STATUS_MAX_MS, statusFailuresRef.current)
          scheduleStatus(nextMs)
          return
        }
        scheduleStatus(STATUS_BASE_MS)
      }, delayMs)
    }

    const scheduleCamera = (delayMs = CAMERA_BASE_MS) => {
      if (!mounted) return
      cameraTimer = setTimeout(async () => {
        const cooldown = getApiCooldownState()
        if (cooldown.active) {
          scheduleCamera(Math.max(CAMERA_BASE_MS, cooldown.remainingMs + 300))
          return
        }

        if (!cameraInFlight) {
          cameraInFlight = true
          setIsCameraRefreshing(true)
          const ok = await fetchCameras()
          setIsCameraRefreshing(false)
          cameraInFlight = false
          const nextMs = ok
            ? CAMERA_BASE_MS
            : getBackoffDelay(CAMERA_BASE_MS, CAMERA_MAX_MS, cameraFailuresRef.current)
          scheduleCamera(nextMs)
          return
        }
        scheduleCamera(CAMERA_BASE_MS)
      }, delayMs)
    }

    const scheduleGpio = (delayMs = GPIO_BASE_MS) => {
      if (!mounted) return
      gpioTimer = setTimeout(async () => {
        if (!gpioInFlight) {
          gpioInFlight = true
          const ok = await fetchGpioLive()
          gpioInFlight = false
          const nextMs = ok
            ? GPIO_BASE_MS
            : getBackoffDelay(GPIO_BASE_MS, GPIO_MAX_MS, gpioFailuresRef.current)
          scheduleGpio(nextMs)
          return
        }
        scheduleGpio(GPIO_BASE_MS)
      }, delayMs)
    }

    scheduleStatus(0)
    scheduleCamera(0)
    scheduleGpio(0)

    return () => {
      mounted = false
      if (statusTimer) clearTimeout(statusTimer)
      if (cameraTimer) clearTimeout(cameraTimer)
      if (gpioTimer) clearTimeout(gpioTimer)
    }
  }, [])

  const handleManualRecoverCamera = async (cameraId) => {
    if (isRecoveringCamera?.[cameraId]) {
      return
    }

    const camera = cameras?.[cameraId]

    if (camera?.is_open) {
      const confirmed = window.confirm(
        'Camera appears active. Resetting it may briefly interrupt the live stream. Continue?'
      )
      if (!confirmed) {
        return
      }
    }

    try {
      setIsRecoveringCamera((prev) => ({ ...prev, [cameraId]: true }))
      setRecoverMessage((prev) => ({ ...prev, [cameraId]: 'Recovering camera...' }))
      const response = await cameraAPI.recover('manual_operator_button', cameraId)
      const ok = !!response?.data?.success
      setRecoverMessage((prev) => ({
        ...prev,
        [cameraId]: ok ? 'Camera recovery completed.' : 'Camera recovery attempted (still unavailable).',
      }))
      await Promise.all([fetchStatus(), fetchCameras()])
    } catch (recoverError) {
      if (!shouldThrottleClientNoise(`recover_camera_failed_${cameraId}`)) {
        console.error('Failed to recover camera:', recoverError)
      }
      setRecoverMessage((prev) => ({ ...prev, [cameraId]: 'Camera recovery request failed.' }))
    } finally {
      setIsRecoveringCamera((prev) => ({ ...prev, [cameraId]: false }))
      setTimeout(() => {
        setRecoverMessage((prev) => ({ ...prev, [cameraId]: '' }))
      }, 4500)
    }
  }

  if (loading && !status) {
    return <div className="device-status-container">Loading...</div>
  }

  if (!status) {
    return <div className="device-status-container error">{error}</div>
  }

  const getCameraLabel = (id) => {
    if (id === 'cam1') return 'Camera 1 (Main)'
    if (id === 'cam2') return 'Camera 2 (IR)'
    return `Camera ${id}`
  }

  const cameraEntries = cameraIds.map((id) => ({ id, label: getCameraLabel(id) }))

  const cameraStatusFresh = cameraLastUpdatedAt > 0 && (Date.now() - cameraLastUpdatedAt) <= 9000
  const hasDegradedSync = statusFailures >= 2 || cameraFailures >= 3

  const gpioDisplay = liveGpio || status?.gpio
  const heat = status?.board_heat || null
  const softwareAnswering = statusFailures < 2
  const heatLevel = heat?.level || 'unknown'
  const heatText = formatTemperature(heat?.hottest_c)
  const cpuText = formatTemperature(heat?.cpu_c)
  const gpuText = formatTemperature(heat?.gpu_c)

  return (
    <div className="device-status-container">
      <h2>Status / Indicator</h2>

      {hasDegradedSync && (
        <div className="status-warning-banner">
          Network jitter detected. Device status is using last known values while retrying.
        </div>
      )}

      <div className="status-grid">
        <div className={`status-card board-heat-card ${heatLevel}`}>
          <div className="board-heat-top">
            <div className="card-title">Board temperature</div>
            <span className={`health-badge ${heatBadgeClass(heatLevel)}`}>
              {heatLevel === 'hot' ? 'Hot' : heatLevel === 'warm' ? 'Warm' : heatLevel === 'normal' ? 'Normal' : 'No sensor'}
            </span>
          </div>
          <div className="board-heat-reading">
            <span className="board-heat-value">{heatText}</span>
            <span className="board-heat-zone">{heat?.available ? `${heat.hottest_zone || 'Board'} chip` : 'Sensor not visible'}</span>
          </div>
          <div className="board-heat-zones">
            <span>CPU {cpuText}</span>
            <span>GPU {gpuText}</span>
            <span>Software {softwareAnswering ? 'answering' : 'not answering'}</span>
          </div>
          <p className="board-heat-note">{boardHeatNote(heat, softwareAnswering)}</p>
          {heat?.previous?.peak_c != null && (
            <div className="board-heat-record">
              Before this start, while the software was running: {formatTemperature(heat.previous.peak_c)} at {formatTimestamp(heat.previous.peak_at || heat.previous.last_at)}
            </div>
          )}
          {heat?.highest?.c != null && (
            <div className="board-heat-record">
              Highest saved while the software was running: {formatTemperature(heat.highest.c)} at {formatTimestamp(heat.highest.at)}
            </div>
          )}
        </div>

        <div className="status-card">
          <div className="card-title">Cameras</div>
          <div className="camera-status-freshness-row">
            <span className={`refresh-indicator ${isRefreshing ? 'active' : ''}`}>
              {(isRefreshing || isCameraRefreshing) ? 'Refreshing…' : 'Auto-refresh'}
            </span>
            <span className={`health-badge ${cameraStatusFresh ? 'healthy' : 'warning'}`}>
              {cameraStatusFresh ? 'Live' : 'Delayed'}
            </span>
          </div>
          <div className="camera-cards-grid">
            {cameraEntries.map(({ id, label }) => {
              const camera = cameras?.[id] || {}
              const recovery = camera?.pipeline_diagnostics?.recovery || {}
              const recoveryFailures = Number(recovery?.failures || 0)
              const consecutiveRecoveryFailures = Number(recovery?.consecutive_failures || 0)
              const recoveryState = consecutiveRecoveryFailures > 0
                ? 'degraded'
                : recoveryFailures > 0
                  ? 'warning'
                  : 'healthy'

              const recoveryStateText = recoveryState === 'degraded'
                ? 'Degraded'
                : recoveryState === 'warning'
                  ? 'Recovered'
                  : 'Healthy'

              return (
                <div key={id} className="camera-subcard">
                  <div className="camera-subcard-title">{label}</div>
                  <div className="camera-primary-stats">
                    <span className={`camera-stat-chip ${camera?.is_open ? 'ok' : 'bad'}`}>
                      {camera?.is_open ? 'Active' : 'Inactive'}
                    </span>
                    <span className={`health-badge ${recoveryState}`}>{recoveryStateText}</span>
                    <span className="camera-stat-chip neutral">Frames: {Number(camera?.frame_count || 0)}</span>
                    <button
                      type="button"
                      className="camera-recover-btn"
                      onClick={() => handleManualRecoverCamera(id)}
                      disabled={!!isRecoveringCamera?.[id]}
                      title="Manual camera recovery if auto-recovery does not restore stream"
                    >
                      {isRecoveringCamera?.[id] ? 'Recovering…' : 'Reset'}
                    </button>
                  </div>

                  {recoverMessage?.[id] && (
                    <div className="camera-recover-feedback">{recoverMessage[id]}</div>
                  )}

                  <div className="camera-meta-line">
                    <span className="label">Active Device:</span>
                    <span className="value value-small">
                      {camera?.pipeline_diagnostics?.selected_pipeline_source || 'Not selected yet'}
                    </span>
                  </div>

                  <div className="camera-recovery-grid">
                    <div className="camera-recovery-item">
                      <span className="label">Attempts</span>
                      <span className="value">{Number(recovery?.attempts || 0)}</span>
                    </div>
                    <div className="camera-recovery-item">
                      <span className="label">Successes</span>
                      <span className="value">{Number(recovery?.successes || 0)}</span>
                    </div>
                    <div className="camera-recovery-item">
                      <span className="label">Failures</span>
                      <span className={`value ${recoveryFailures > 0 ? 'inactive' : 'active'}`}>{recoveryFailures}</span>
                    </div>
                  </div>

                  {recovery?.last_recovery_reason && (
                    <div className="camera-meta-line">
                      <span className="label">Last Recovery:</span>
                      <span className="value value-small">{recovery.last_recovery_reason}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Input Signal Indicators */}
        {gpioDisplay?.inputs && (
          <div className="status-card">
            <div className="card-title">Input Signals</div>
            <div className="card-content">
              {Object.entries(gpioDisplay.inputs).map(([key, input]) => {
                const pin = input?.pin
                const rawLevel = input?.raw_gpio_level
                const activeLow = !!input?.active_low
                const rawHigh = rawLevel === 'HIGH'
                const rawLow = rawLevel === 'LOW'
                const signalOn = rawHigh || rawLow
                  ? (activeLow ? rawLow : rawHigh)
                  : !!input?.signal
                const behaviorText = activeLow ? 'Active LOW · Default HIGH' : 'Active HIGH · Default LOW'
                return (
                  <div className="status-item" key={key}>
                    <div className="input-meta">
                      <div className="input-title">{input?.label || key}</div>
                      <div className="input-subtitle">
                        {typeof pin === 'number'
                          ? `BOARD Pin ${pin}${rawLevel ? ` · Raw ${rawLevel}` : ''} · ${behaviorText}`
                          : 'Pin not configured'}
                      </div>
                    </div>
                    <span className="indicator-wrap">
                      <span
                        className={`input-led ${signalOn ? 'on' : 'off'}`}
                        aria-label={`${input?.label || key} ${signalOn ? 'active' : 'inactive'}`}
                      ></span>
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

    </div>
  )
}

export default DeviceStatus
