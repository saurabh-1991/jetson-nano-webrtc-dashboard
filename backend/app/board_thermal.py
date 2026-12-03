"""Board chip temperature for the operator display.

Reads the Jetson thermal zones and keeps the highest reading on disk.
The record survives a software restart so the last hot reading is still
visible after the board comes back.
"""

import json
import os
import threading
import time
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

_THERMAL_ROOT = "/sys/devices/virtual/thermal"
_USB_STATE_PATH = "/mnt/usb_recordings/board_thermal_state.json"
_FALLBACK_STATE_PATH = "/tmp/jetson_dashboard_board_thermal.json"
_WRITE_INTERVAL_SECONDS = 60.0
_WARM_C = 70.0
_HOT_C = 80.0

_SESSION_ID = uuid.uuid4().hex
_STARTED_AT = datetime.now().isoformat(timespec="seconds")
_LOCK = threading.Lock()
_LOADED = False
_LAST_WRITE_MONO = 0.0
_WRITE_RUNNING = False
_PEAK_C: Optional[float] = None
_PEAK_AT: Optional[str] = None
_HIGHEST: Optional[Dict[str, Any]] = None
_PREVIOUS: Optional[Dict[str, Any]] = None


def _state_path() -> str:
    parent = os.path.dirname(_USB_STATE_PATH)
    if os.path.isdir(parent) and os.access(parent, os.W_OK):
        return _USB_STATE_PATH
    return _FALLBACK_STATE_PATH


def _read_json(path: str) -> Optional[Dict[str, Any]]:
    try:
        with open(path, "r") as handle:
            payload = json.load(handle)
    except Exception:
        return None
    return payload if isinstance(payload, dict) else None


def _load_saved_state() -> None:
    global _LOADED, _PEAK_C, _PEAK_AT, _HIGHEST, _PREVIOUS
    if _LOADED:
        return
    _LOADED = True

    saved = _read_json(_USB_STATE_PATH) or _read_json(_FALLBACK_STATE_PATH)
    if not saved:
        return

    highest = saved.get("highest")
    if isinstance(highest, dict) and isinstance(highest.get("c"), (int, float)):
        _HIGHEST = {
            "c": round(float(highest["c"]), 1),
            "at": highest.get("at"),
            "level": highest.get("level"),
            "software_uptime_seconds": highest.get("software_uptime_seconds"),
        }

    if saved.get("session_id") == _SESSION_ID:
        peak = saved.get("peak_c")
        if isinstance(peak, (int, float)):
            _PEAK_C = round(float(peak), 1)
            _PEAK_AT = saved.get("peak_at")
        return

    last = saved.get("last") if isinstance(saved.get("last"), dict) else {}
    peak = saved.get("peak_c")
    if not isinstance(peak, (int, float)):
        peak = last.get("hottest_c")
    if isinstance(peak, (int, float)):
        _PREVIOUS = {
            "peak_c": round(float(peak), 1),
            "peak_at": saved.get("peak_at") or last.get("reading_at"),
            "last_c": last.get("hottest_c"),
            "last_at": last.get("reading_at"),
            "level": last.get("level") or _level(float(peak)),
            "software_uptime_seconds": last.get("software_uptime_seconds"),
            "software_was_running": True,
        }


def _level(celsius: Optional[float]) -> str:
    if celsius is None:
        return "unknown"
    if celsius >= _HOT_C:
        return "hot"
    if celsius >= _WARM_C:
        return "warm"
    return "normal"


def _read_zones() -> List[Dict[str, Any]]:
    if not os.path.isdir(_THERMAL_ROOT):
        return []

    zones = []
    try:
        names = sorted(os.listdir(_THERMAL_ROOT))
    except Exception:
        return []

    for name in names:
        if not name.startswith("thermal_zone"):
            continue
        zone_dir = os.path.join(_THERMAL_ROOT, name)
        try:
            with open(os.path.join(zone_dir, "type"), "r") as handle:
                kind = handle.read().strip()
            with open(os.path.join(zone_dir, "temp"), "r") as handle:
                raw = handle.read().strip()
            celsius = int(raw) / 1000.0
        except Exception:
            continue
        if celsius < -20.0 or celsius > 150.0:
            continue
        zones.append({"zone": kind, "c": round(celsius, 1)})
    return zones


def _zone_c(zones: List[Dict[str, Any]], names: set) -> Optional[float]:
    for zone in zones:
        if str(zone.get("zone") or "").strip().lower() in names:
            return float(zone["c"])
    return None


def _summarize(zones: List[Dict[str, Any]]) -> Dict[str, Any]:
    cpu_c = _zone_c(zones, {"cpu-therm", "cpu"})
    gpu_c = _zone_c(zones, {"gpu-therm", "gpu"})
    chip_values = [value for value in (cpu_c, gpu_c) if value is not None]
    if chip_values:
        hottest_c = max(chip_values)
        hottest_zone = "CPU" if cpu_c == hottest_c else "GPU"
    else:
        usable = [
            zone for zone in zones
            if "fan" not in str(zone.get("zone") or "").lower()
        ]
        if not usable:
            return {
                "available": False,
                "level": "unknown",
                "cpu_c": None,
                "gpu_c": None,
                "hottest_c": None,
                "hottest_zone": None,
            }
        hottest = max(usable, key=lambda zone: float(zone["c"]))
        hottest_c = float(hottest["c"])
        hottest_zone = str(hottest.get("zone") or "Board")

    return {
        "available": True,
        "level": _level(hottest_c),
        "cpu_c": None if cpu_c is None else round(cpu_c, 1),
        "gpu_c": None if gpu_c is None else round(gpu_c, 1),
        "hottest_c": round(float(hottest_c), 1),
        "hottest_zone": hottest_zone,
    }


def _remember_peak(summary: Dict[str, Any], now_iso: str, uptime_seconds: float) -> None:
    global _PEAK_C, _PEAK_AT, _HIGHEST
    hottest = summary.get("hottest_c")
    if not isinstance(hottest, (int, float)):
        return
    hottest = round(float(hottest), 1)
    if _PEAK_C is None or hottest >= _PEAK_C:
        _PEAK_C = hottest
        _PEAK_AT = now_iso
    if _HIGHEST is None or hottest >= float(_HIGHEST.get("c") or -999):
        _HIGHEST = {
            "c": hottest,
            "at": now_iso,
            "level": summary.get("level"),
            "software_uptime_seconds": round(max(0.0, uptime_seconds), 0),
        }


def _write_state(payload: Dict[str, Any]) -> None:
    global _WRITE_RUNNING
    path = _state_path()
    tmp_path = path + ".tmp"
    try:
        parent = os.path.dirname(path)
        os.makedirs(parent, exist_ok=True)
        with open(tmp_path, "w") as handle:
            json.dump(payload, handle, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass
    finally:
        with _LOCK:
            _WRITE_RUNNING = False


def _schedule_write(payload: Dict[str, Any]) -> None:
    global _LAST_WRITE_MONO, _WRITE_RUNNING
    now_mono = time.monotonic()
    if _WRITE_RUNNING or (now_mono - _LAST_WRITE_MONO) < _WRITE_INTERVAL_SECONDS:
        return
    _LAST_WRITE_MONO = now_mono
    _WRITE_RUNNING = True
    thread = threading.Thread(target=_write_state, args=(payload,), name="board-thermal-save", daemon=True)
    thread.start()


def read_board_heat(uptime_seconds: float, heartbeat_age_seconds: Optional[float]) -> Dict[str, Any]:
    """Return the current chip temperature and the saved high readings."""
    try:
        zones = _read_zones()
        summary = _summarize(zones)
    except Exception:
        summary = {
            "available": False,
            "level": "unknown",
            "cpu_c": None,
            "gpu_c": None,
            "hottest_c": None,
            "hottest_zone": None,
        }

    now_iso = datetime.now().isoformat(timespec="seconds")
    with _LOCK:
        _load_saved_state()
        _remember_peak(summary, now_iso, uptime_seconds)
        summary.update({
            "software_running": True,
            "software_uptime_seconds": round(max(0.0, float(uptime_seconds)), 0),
            "page_heartbeat_age_seconds": None if heartbeat_age_seconds is None else round(max(0.0, float(heartbeat_age_seconds)), 1),
            "reading_at": now_iso,
            "warm_c": _WARM_C,
            "hot_c": _HOT_C,
            "peak_c": _PEAK_C,
            "peak_at": _PEAK_AT,
            "highest": _HIGHEST,
            "previous": _PREVIOUS,
        })
        _schedule_write({
            "session_id": _SESSION_ID,
            "started_at": _STARTED_AT,
            "peak_c": _PEAK_C,
            "peak_at": _PEAK_AT,
            "highest": _HIGHEST,
            "last": {
                "hottest_c": summary.get("hottest_c"),
                "level": summary.get("level"),
                "reading_at": now_iso,
                "cpu_c": summary.get("cpu_c"),
                "gpu_c": summary.get("gpu_c"),
                "software_uptime_seconds": summary.get("software_uptime_seconds"),
            },
        })
    return summary
