#!/usr/bin/env python3
"""Protocol frame tests for hidraw_battery.py (no hardware required)."""

import importlib.util
import os
import select
import sys
import time
import unittest
from pathlib import Path
from unittest import mock


def load_helper():
    path = Path(__file__).resolve().parent.parent / "hidraw_battery.py"
    spec = importlib.util.spec_from_file_location("hidraw_battery", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


H = load_helper()


def frame(hex_text):
    return bytes.fromhex(hex_text.replace(" ", ""))


class CompxFrames(unittest.TestCase):
    def test_requests_alternate_packet_and_checksum(self):
        self.assertEqual(
            H.compx_request(0).hex(),
            "134a00000000000000000000000000000000005d",
        )
        self.assertEqual(
            H.compx_request(1).hex(),
            "134a01000000000000000000000000000000005e",
        )

    def test_decodes_discharge_reply(self):
        decoded = H.compx_decode(frame(
            "134a0100026401000000000000000000000000c5"
        ))
        self.assertEqual(decoded["percent"], 100)
        self.assertTrue(decoded["charging"] is False)
        self.assertTrue(decoded["chargingOnly"] is False)

    def test_decodes_charging_state_without_fabricating_percent(self):
        packet = bytearray(H.compx_request(0))
        packet[4] = 0x02
        packet[5] = 0x64
        packet[6] = 0x10
        packet[19] = sum(packet[:19]) & 0xFF
        decoded = H.compx_decode(bytes(packet))
        self.assertEqual(decoded["percent"], -1)
        self.assertTrue(decoded["charging"])
        self.assertTrue(decoded["chargingOnly"])
        self.assertEqual(decoded["rawPercent"], 100)

    def test_accepts_mchose_zero_checksum_variant(self):
        decoded = H.compx_decode(frame(
            "134a010002630100000000000000000000000000"
        ))
        self.assertEqual(decoded["percent"], 99)
        self.assertFalse(decoded["charging"])

    def test_rejects_echo_bad_checksum_and_bad_level(self):
        self.assertIsNone(H.compx_decode(H.compx_request(0)))
        bad = bytearray(frame("134a0100026401000000000000000000000000c5"))
        bad[5] = 0x50
        self.assertIsNone(H.compx_decode(bytes(bad)))
        zero = bytearray(frame("134a0100026401000000000000000000000000c5"))
        zero[5] = 0
        zero[19] = sum(zero[:19]) & 0xFF
        self.assertIsNone(H.compx_decode(bytes(zero)))
        over = bytearray(zero)
        over[5] = 101
        over[19] = sum(over[:19]) & 0xFF
        self.assertIsNone(H.compx_decode(bytes(over)))


class YjxFrames(unittest.TestCase):
    def test_request_is_prefixed_with_zero_report_id(self):
        req = H.yjx_request(0)
        self.assertEqual(len(req), 65)
        self.assertEqual(req[0], 0x00)
        self.assertEqual(req[1:6].hex(), "5530a52e2e")
        self.assertEqual(sum(req[5:]) & 0xFF, req[4])

    def test_alternate_request_checksum(self):
        req = H.yjx_request(1)
        self.assertEqual(len(req), 65)
        self.assertEqual(req[1:8].hex(), "5530a5302e0101")
        self.assertEqual(req[4], sum(req[5:]) & 0xFF)

    def test_decodes_reply(self):
        decoded = H.yjx_decode(frame(
            "aa30a52e0a0000002600000000000000000000000000000000000000"
            "000000000000000000000000000000000000000000000000000000000000"
        ))
        self.assertEqual(decoded, {"percent": 38, "charging": False, "chargingOnly": False})

    def test_accepts_prefixed_reply_and_charging_flag(self):
        reply = bytearray(64)
        reply[:10] = frame("aa30a52e0a0000002b01")
        decoded = H.yjx_decode(b"\x00" + bytes(reply))
        self.assertEqual(decoded["percent"], 43)
        self.assertTrue(decoded["charging"])

    def test_ignores_other_frames_and_off_level(self):
        self.assertIsNone(H.yjx_decode(frame("aafa30a50100000064")))
        self.assertIsNone(H.yjx_decode(frame("aa30a52e0a00000000")))
        self.assertIsNone(H.yjx_decode(frame("aa30a52e0a00000065")))
        self.assertIsNone(H.yjx_decode(b""))


class DrainBound(unittest.TestCase):
    def test_stops_at_byte_limit_on_a_chatty_device(self):
        read_fd, write_fd = os.pipe()
        try:
            os.write(write_fd, b"x" * (H.DRAIN_LIMIT_BYTES + 512))
            os.set_blocking(read_fd, False)
            H._drain(read_fd, time.monotonic() + 5)
            ready, _, _ = select.select([read_fd], [], [], 0)
            self.assertTrue(ready)
        finally:
            os.close(read_fd)
            os.close(write_fd)

    def test_checks_deadline_before_reading(self):
        with mock.patch.object(H.select, "select", return_value=([0], [], [])), \
                mock.patch.object(H.os, "read", return_value=b"x" * 256) as read:
            H._drain(0, time.monotonic() - 1)
        read.assert_not_called()

    def test_deadline_bounds_constant_reads(self):
        # A device that stays readable forever is cut off at the deadline,
        # long before the byte limit.
        with mock.patch.object(H.select, "select", return_value=([0], [], [])), \
                mock.patch.object(H.os, "read", return_value=b"x" * 256) as read, \
                mock.patch.object(H.time, "monotonic", side_effect=[0.0, 0.25, 0.5, 0.75, 1.0]):
            H._drain(0, 1.0, limit=100000)
        self.assertEqual(read.call_count, 4)


if __name__ == "__main__":
    sys.exit(0 if unittest.main(exit=False).result.wasSuccessful() else 1)
