#!/usr/bin/env python3
"""Read battery levels from supported 2.4 GHz HID receivers.

Only documented, read-only battery queries are sent. The JSON result goes to
stdout so the QML widget can merge it with UPower, BlueZ and sysfs readings.

Supported receivers:
  3554:fa09 / 3554:fb40  Compx keyboard receiver (AULA, MCHOSE, Redragon, ...)
                          report 0x13, command 0x4A on usage page 0xFF02
  a8a5:2255              AJAZZ/YJX mouse receiver (AJ139 V2 and siblings)
                          command 0x30 on usage page 0xFF01, usage 0x10

Access to /dev/hidraw* is granted by the udev rule in udev/.
"""

import glob
import json
import os
import select
import sys
import time
from pathlib import Path

SYS_HIDRAW_DIR = "/sys/class/hidraw"

SUPPORTED = {
    ("3554", "fa09"): {
        "protocol": "compx",
        "kind": "keyboard",
        "name": "Wireless keyboard",
    },
    ("3554", "fb40"): {
        "protocol": "compx",
        "kind": "keyboard",
        "name": "Wireless keyboard",
    },
    ("a8a5", "2255"): {
        "protocol": "yjx",
        "kind": "mouse",
        "name": "AJAZZ wireless mouse",
    },
}

COMPX_REPORT_ID = 0x13
COMPX_CMD_BATTERY = 0x4A
COMPX_LEN = 20
COMPX_DEADLINE_S = 3.9
COMPX_RESEND_S = 1.3

YJX_CMD_BATTERY = 0x30
YJX_LEN = 64
YJX_ATTEMPT_S = 0.7
YJX_DEADLINE_S = YJX_ATTEMPT_S * 2

DRAIN_LIMIT_BYTES = 4096


# ---- protocol frames -------------------------------------------------------

def compx_request(packet=0):
    """20-byte Compx battery query: 13 4A 00/01 ... checksum."""
    frame = bytearray(COMPX_LEN)
    frame[0] = COMPX_REPORT_ID
    frame[1] = COMPX_CMD_BATTERY
    frame[2] = packet & 1
    frame[COMPX_LEN - 1] = sum(frame[:COMPX_LEN - 1]) & 0xFF
    return bytes(frame)


def compx_decode(frame):
    """Decode a 20-byte Compx reply, or return None for anything else."""
    if frame is None or len(frame) < COMPX_LEN:
        return None
    frame = frame[:COMPX_LEN]
    if frame[0] != COMPX_REPORT_ID:
        return None
    if (frame[1] & 0x7F) != COMPX_CMD_BATTERY:
        return None
    # A request echoed back has a zero payload.
    if all(b == 0 for b in frame[4:COMPX_LEN - 1]):
        return None
    checksum_ok = frame[COMPX_LEN - 1] == (sum(frame[:COMPX_LEN - 1]) & 0xFF)
    mchose_ok = frame[COMPX_LEN - 1] == 0 and frame[2] == 1 and frame[3] == 0
    if not (checksum_ok or mchose_ok):
        return None
    level = frame[5]
    if not 1 <= level <= 100:
        return None
    state = frame[6]
    charging = (state & 0xF0) == 0x10
    if charging:
        # With the cable in the receiver pins the level at 100, so do not
        # present it as a real percentage; the widget shows "Charging".
        return {
            "percent": -1,
            "charging": True,
            "chargingOnly": True,
            "rawPercent": level,
            "state": state,
        }
    return {
        "percent": level,
        "charging": False,
        "chargingOnly": False,
        "rawPercent": level,
        "state": state,
    }


def yjx_request(variant=0):
    """65-byte hidraw write: report ID 0 followed by a 64-byte request."""
    payload = bytearray(YJX_LEN)
    if variant == 0:
        payload[:5] = bytes([0x55, YJX_CMD_BATTERY, 0xA5, 0x00, 0x2E])
    else:
        payload[:7] = bytes([0x55, YJX_CMD_BATTERY, 0xA5, 0x00, 0x2E, 0x01, 0x01])
    payload[3] = sum(payload[4:]) & 0xFF
    return b"\x00" + bytes(payload)


def yjx_decode(frame):
    """Decode a 64-byte reply from the AJAZZ/YJX FF01:0010 collection."""
    if frame is None:
        return None
    if len(frame) == 65 and frame[0] == 0 and frame[1] == 0xAA:
        frame = frame[1:]
    if len(frame) < 10:
        return None
    if frame[0] != 0xAA or frame[1] != YJX_CMD_BATTERY:
        return None
    level = frame[8]
    if level == 0 or level > 100:
        # 0 means the mouse is asleep/off or the link is not ready yet.
        return None
    return {
        "percent": level,
        "charging": frame[9] != 0,
        "chargingOnly": False,
    }


# ---- HID descriptor discovery ---------------------------------------------

def parse_hid_id(uevent_text):
    for line in uevent_text.splitlines():
        if line.startswith("HID_ID="):
            parts = line.split("=", 1)[1].strip().split(":")
            if len(parts) == 3:
                return parts[1][-4:].lower(), parts[2][-4:].lower()
    return None


def is_compx_descriptor(desc):
    return b"\x06\x02\xff" in desc and b"\x85\x13" in desc and b"\x95\x13" in desc


def is_yjx_descriptor(desc):
    return (
        b"\x06\x01\xff" in desc
        and b"\x09\x10" in desc
        and b"\x95\x40" in desc
        and b"\x81\x02" in desc
        and b"\x91\x02" in desc
    )


def descriptor_matches(protocol, desc):
    if protocol == "compx":
        return is_compx_descriptor(desc)
    if protocol == "yjx":
        return is_yjx_descriptor(desc)
    return False


def find_receivers(sys_hidraw_dir=SYS_HIDRAW_DIR):
    """Return [(vid, pid, spec, hidraw_path)] for supported receivers."""
    found = []
    seen = set()
    for sys_path in sorted(glob.glob(os.path.join(sys_hidraw_dir, "hidraw*"))):
        node = os.path.basename(sys_path)
        try:
            device_dir = (Path(sys_path) / "device").resolve()
            identity = parse_hid_id((device_dir / "uevent").read_text(errors="replace"))
            descriptor = (device_dir / "report_descriptor").read_bytes()
        except OSError:
            continue
        if not identity or identity not in SUPPORTED:
            continue
        spec = SUPPORTED[identity]
        if not descriptor_matches(spec["protocol"], descriptor):
            continue
        path = os.path.join("/dev", node)
        if not os.path.exists(path):
            continue
        if identity in seen:
            continue
        seen.add(identity)
        found.append((identity[0], identity[1], spec, path))
    return found


# ---- hidraw I/O ------------------------------------------------------------

def _drain(fd, deadline, limit=DRAIN_LIMIT_BYTES):
    """Discard stale input without letting a chatty device keep us here."""
    drained = 0
    while drained < limit:
        if time.monotonic() >= deadline:
            return
        try:
            ready, _, _ = select.select([fd], [], [], 0)
            if not ready:
                return
            data = os.read(fd, min(256, limit - drained))
            if not data:
                return
        except (BlockingIOError, InterruptedError, OSError):
            return
        drained += len(data)


def _read_frame(fd, timeout):
    timeout = max(0.0, timeout)
    try:
        ready, _, _ = select.select([fd], [], [], timeout)
    except InterruptedError:
        return None
    if not ready:
        return None
    try:
        return os.read(fd, 256)
    except (BlockingIOError, InterruptedError):
        return None


def query_compx(path):
    fd = os.open(path, os.O_RDWR | os.O_NONBLOCK)
    try:
        deadline = time.monotonic() + COMPX_DEADLINE_S
        _drain(fd, deadline)
        next_send = time.monotonic()
        sent = 0
        while True:
            now = time.monotonic()
            if now >= deadline:
                return None
            if now >= next_send:
                os.write(fd, compx_request(sent))
                sent += 1
                next_send = now + COMPX_RESEND_S
            wait = max(0.0, min(deadline, next_send) - time.monotonic())
            frame = _read_frame(fd, wait)
            if frame:
                decoded = compx_decode(frame)
                if decoded is not None:
                    return decoded
    finally:
        os.close(fd)


def query_yjx(path):
    fd = os.open(path, os.O_RDWR | os.O_NONBLOCK)
    try:
        deadline = time.monotonic() + YJX_DEADLINE_S
        _drain(fd, deadline)
        for variant in (0, 1):
            now = time.monotonic()
            if now >= deadline:
                break
            os.write(fd, yjx_request(variant))
            attempt_deadline = min(deadline, now + YJX_ATTEMPT_S)
            while True:
                remaining = attempt_deadline - time.monotonic()
                if remaining <= 0:
                    break
                frame = _read_frame(fd, remaining)
                if frame:
                    decoded = yjx_decode(frame)
                    if decoded is not None:
                        return decoded
        return None
    finally:
        os.close(fd)


def probe_receiver(vid, pid, spec, path):
    base = {
        "key": "dongle:%s:%s" % (vid, pid),
        "vid": vid,
        "pid": pid,
        "kind": spec["kind"],
        "name": spec["name"],
        "path": path,
    }
    try:
        if spec["protocol"] == "compx":
            reading = query_compx(path)
        else:
            reading = query_yjx(path)
    except PermissionError:
        base.update({"ok": False, "reason": "permission-denied"})
        return base, True
    except OSError as exc:
        base.update({"ok": False, "reason": "io-error: %s" % exc.strerror})
        return base, False
    if not reading:
        base.update({"ok": False, "reason": "no-reply"})
        return base, False
    base.update(reading)
    base["ok"] = True
    return base, False


def collect(sys_hidraw_dir=SYS_HIDRAW_DIR):
    devices = []
    permission_denied = False
    for vid, pid, spec, path in find_receivers(sys_hidraw_dir):
        result, denied = probe_receiver(vid, pid, spec, path)
        devices.append(result)
        permission_denied = permission_denied or denied
    return {"devices": devices, "permissionDenied": permission_denied}


def main():
    try:
        result = collect()
    except Exception as exc:  # keep stdout valid JSON on unexpected errors
        result = {"devices": [], "permissionDenied": False, "error": str(exc)[:200]}
    sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
