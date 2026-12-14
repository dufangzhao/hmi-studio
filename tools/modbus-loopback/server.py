#!/usr/bin/env python3
"""Local Modbus TCP loopback device for the Phase 6 read-only acceptance.

The process binds 127.0.0.1 only. It serves fixed synthetic values for the
four read function codes (01-04), rejects every write, records each request
and never opens an outbound connection. Standard library only.

This is a test tool. It is not referenced by the solution, the published HMI
or any project file, and it must not be used against field equipment.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import socket
import struct
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

HOST = "127.0.0.1"
UNIT_ID = 1
DEFAULT_PORTS = {"bench-1": 15020, "bench-2": 15021}
READ_LIMITS = {1: 2000, 2: 2000, 3: 125, 4: 125}
AREA_BY_FUNCTION = {
    1: "coil",
    2: "discreteInput",
    3: "holdingRegister",
    4: "inputRegister",
}
WRITE_AREA_BY_FUNCTION = {
    5: "coil",
    6: "holdingRegister",
    15: "coil",
    16: "holdingRegister",
}
FUNCTION_NAMES = {
    1: "readCoils",
    2: "readDiscreteInputs",
    3: "readHoldingRegisters",
    4: "readInputRegisters",
    5: "writeSingleCoil",
    6: "writeSingleRegister",
    15: "writeMultipleCoils",
    16: "writeMultipleRegisters",
}
MAX_MBAP_PDU = 253
HELP_TEXT = """commands:
  temp <25..90>          set bench-1 temperature (float32)
  run on|off             set bench-1 run bit
  speed <0..65535>       set bench-1 speed (uint16)
  count <0..4294967295>  set bench-1 count (uint32)
  ready on|off           set bench-1 ready coil
  scaled <0..65535>      set bench-1 scaled raw value (display = raw * 0.1)
  ref <0..65535>         set bench-2 reference speed
  no-response            keep connections open, stop replying
  disconnect             close connections and pause the listener
  resume                 resume serving
  status                 print current synthetic values and state
  help                   print this list
  quit                   exit"""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _check_int(value: int, minimum: int, maximum: int, label: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError(f"{label} must be an integer")
    if value < minimum or value > maximum:
        raise ValueError(f"{label} must be in {minimum}..{maximum}")
    return value


class SyntheticDevice:
    """Fixed register/bit map for one bench profile.

    Undefined addresses read as zero so a legal multi-address block that
    includes a gap still receives a well-formed response. Only 01-04 are
    exposed; writes are rejected before this class is reached.
    """

    def __init__(self, profile: str):
        if profile not in DEFAULT_PORTS:
            raise ValueError(f"unknown profile: {profile}")
        self.profile = profile
        self._lock = threading.RLock()
        self._bits = {"coil": {}, "discreteInput": {}}
        self._registers = {"holdingRegister": {}, "inputRegister": {}}
        if profile == "bench-1":
            self._bits["discreteInput"][32768] = False
            self._bits["coil"][32768] = True
            self._registers["holdingRegister"][32768] = 624
            self._set_float32(32768, 25.0)
            self._registers["inputRegister"][32770] = 1500
            self._set_uint32(32771, 123456)
        else:
            self._registers["inputRegister"][32770] = 1450

    # -- read path ---------------------------------------------------------
    def read_bytes(self, function: int, start: int, quantity: int) -> bytes:
        area = AREA_BY_FUNCTION[function]
        with self._lock:
            if function in (1, 2):
                data = bytearray((quantity + 7) // 8)
                for index in range(quantity):
                    if self._bits[area].get(start + index, False):
                        data[index // 8] |= 1 << (index % 8)
                return bytes(data)
            values = [self._registers[area].get(start + index, 0) for index in range(quantity)]
            return b"".join(struct.pack(">H", value & 0xFFFF) for value in values)

    def snapshot(self) -> dict:
        with self._lock:
            result = {"profile": self.profile, "unit": UNIT_ID}
            if self.profile == "bench-1":
                result.update({
                    "temperature": self._read_float32(32768),
                    "run": bool(self._bits["discreteInput"][32768]),
                    "speed": self._registers["inputRegister"][32770],
                    "count": self._read_uint32(32771),
                    "ready": bool(self._bits["coil"][32768]),
                    "scaledRaw": self._registers["holdingRegister"][32768],
                    "scaled": round(self._registers["holdingRegister"][32768] * 0.1, 1),
                })
            else:
                result["refSpeed"] = self._registers["inputRegister"][32770]
            return result

    # -- control path ------------------------------------------------------
    def set_temperature(self, value: float) -> float:
        if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
            raise ValueError("temperature must be a finite number")
        raw = struct.pack(">f", float(value))
        high, low = struct.unpack(">HH", raw)
        with self._lock:
            self._registers["inputRegister"][32768] = high
            self._registers["inputRegister"][32769] = low
        return struct.unpack(">f", raw)[0]

    def set_run(self, value: bool) -> bool:
        with self._lock:
            self._bits["discreteInput"][32768] = bool(value)
        return bool(value)

    def set_ready(self, value: bool) -> bool:
        with self._lock:
            self._bits["coil"][32768] = bool(value)
        return bool(value)

    def set_speed(self, value: int) -> int:
        value = _check_int(value, 0, 0xFFFF, "speed")
        with self._lock:
            self._registers["inputRegister"][32770] = value
        return value

    def set_count(self, value: int) -> int:
        value = _check_int(value, 0, 0xFFFFFFFF, "count")
        with self._lock:
            self._set_uint32(32771, value)
        return value

    def set_scaled_raw(self, value: int) -> int:
        value = _check_int(value, 0, 0xFFFF, "scaled raw")
        with self._lock:
            self._registers["holdingRegister"][32768] = value
        return value

    def set_ref_speed(self, value: int) -> int:
        value = _check_int(value, 0, 0xFFFF, "reference speed")
        with self._lock:
            self._registers["inputRegister"][32770] = value
        return value

    # -- helpers -----------------------------------------------------------
    def _set_float32(self, start: int, value: float) -> None:
        raw = struct.pack(">f", float(value))
        high, low = struct.unpack(">HH", raw)
        self._registers["inputRegister"][start] = high
        self._registers["inputRegister"][start + 1] = low

    def _read_float32(self, start: int) -> float:
        raw = struct.pack(
            ">HH",
            self._registers["inputRegister"][start],
            self._registers["inputRegister"][start + 1],
        )
        return struct.unpack(">f", raw)[0]

    def _set_uint32(self, start: int, value: int) -> None:
        self._registers["inputRegister"][start] = (value >> 16) & 0xFFFF
        self._registers["inputRegister"][start + 1] = value & 0xFFFF

    def _read_uint32(self, start: int) -> int:
        return (self._registers["inputRegister"][start] << 16) | self._registers["inputRegister"][start + 1]


def describe_pdu(pdu: bytes) -> dict:
    """Best-effort request description used for logging, never for execution."""
    info: dict = {
        "unit": None,
        "function": pdu[0] if pdu else None,
        "functionName": "malformed",
        "area": "unknown",
        "start": None,
        "quantity": None,
        "result": "malformed",
        "write": False,
        "executed": False,
    }
    if not pdu:
        return info
    function = pdu[0]
    info["function"] = function
    info["functionName"] = FUNCTION_NAMES.get(function, f"unsupported_{function:02d}")
    if function in WRITE_AREA_BY_FUNCTION:
        info["area"] = WRITE_AREA_BY_FUNCTION[function]
        info["write"] = True
        if len(pdu) >= 5:
            start = struct.unpack(">H", pdu[1:3])[0]
            info["start"] = start
            if function in (5, 6):
                info["quantity"] = 1
                info["value"] = struct.unpack(">H", pdu[3:5])[0]
            else:
                info["quantity"] = struct.unpack(">H", pdu[3:5])[0]
        return info
    if function in AREA_BY_FUNCTION:
        info["area"] = AREA_BY_FUNCTION[function]
        if len(pdu) == 5:
            info["start"], info["quantity"] = struct.unpack(">HH", pdu[1:5])
    return info


def handle_pdu(device: SyntheticDevice, unit: int, pdu: bytes) -> tuple[bytes | None, dict]:
    """Handle one PDU. Returns (response PDU or None, log fields)."""
    info = describe_pdu(pdu)
    info["unit"] = unit
    if not pdu:
        return None, info
    function = pdu[0]

    if function in WRITE_AREA_BY_FUNCTION:
        # Writes are never executed, even when the payload looks valid.
        info["result"] = "exception_01"
        info["exception"] = 1
        return bytes([function | 0x80, 1]), info
    if function not in AREA_BY_FUNCTION:
        info["result"] = "exception_01"
        info["exception"] = 1
        return bytes([function | 0x80, 1]), info
    if len(pdu) != 5:
        info["result"] = "exception_03"
        info["exception"] = 3
        return bytes([function | 0x80, 3]), info

    start, quantity = struct.unpack(">HH", pdu[1:5])
    info["start"], info["quantity"] = start, quantity
    if unit != UNIT_ID:
        info["result"] = "exception_0b"
        info["exception"] = 11
        return bytes([function | 0x80, 11]), info
    if quantity == 0 or quantity > READ_LIMITS[function]:
        info["result"] = "exception_03"
        info["exception"] = 3
        return bytes([function | 0x80, 3]), info
    if start + quantity - 1 > 0xFFFF:
        info["result"] = "exception_02"
        info["exception"] = 2
        return bytes([function | 0x80, 2]), info

    data = device.read_bytes(function, start, quantity)
    info["result"] = "ok"
    info["dataHex"] = data.hex(" ")
    return bytes([function, len(data)]) + data, info


def mbap_frame(transaction: int, unit: int, pdu: bytes) -> bytes:
    return struct.pack(">HHHB", transaction & 0xFFFF, 0, len(pdu) + 1, unit & 0xFF) + pdu


class EventLog:
    """Human-readable stdout plus an optional JSONL file (one object per line)."""

    def __init__(self, profile: str, path: Path | None, quiet: bool = False):
        self.profile = profile
        self.path = Path(path) if path is not None else None
        self.quiet = quiet
        self._lock = threading.Lock()
        self._file = None
        if self.path is not None:
            self._file = self.path.open("w", encoding="utf-8", newline="\n")

    def emit(self, event: str, **fields) -> None:
        record = {"ts": utc_now(), "event": event, "profile": self.profile, **fields}
        line = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
        human = self._human(record)
        with self._lock:
            if self._file is not None:
                self._file.write(line + "\n")
                self._file.flush()
            if not self.quiet:
                print(human, flush=True)

    def close(self) -> None:
        with self._lock:
            if self._file is not None:
                self._file.close()
                self._file = None

    @staticmethod
    def _human(record: dict) -> str:
        event = record.get("event")
        if event == "ready":
            text = (
                f"[READY] profile={record.get('profile')} host={record.get('host')} "
                f"port={record.get('port')} unit={record.get('unit')} pid={record.get('pid')}"
            )
            if record.get("log"):
                text += f" log={record.get('log')}"
            return text
        if event == "stop":
            return f"[STOP] profile={record.get('profile')} port={record.get('port')}"
        if event == "request":
            text = (
                f"[REQ] fc={record.get('function')} unit={record.get('unit')} "
                f"area={record.get('area')} start={record.get('start')} "
                f"quantity={record.get('quantity')} result={record.get('result')} "
                f"peer={record.get('peer')}"
            )
            if record.get("write"):
                text += " write=true executed=false"
            if record.get("exception"):
                text += f" exception={record.get('exception')}"
            if record.get("dataHex"):
                text += f" data={record.get('dataHex')}"
            return text
        if event == "protocol_error":
            return f"[PROTO] peer={record.get('peer')} result={record.get('result')} detail={record.get('detail')}"
        if event == "control":
            if record.get("action") == "help":
                return str(record.get("message"))
            body = " ".join(
                f"{key}={_human_value(value)}"
                for key, value in record.items()
                if key not in ("ts", "event", "profile")
            )
            return f"[CTRL] {body}"
        return f"[{str(event).upper()}] {record}"


def _human_value(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if value is None:
        return "null"
    return str(value)


class LoopbackServer:
    """Threaded Modbus TCP server with deterministic pause/freeze controls."""

    def __init__(self, profile: str, port: int | None = None, log_path: Path | None = None,
                 quiet: bool = False):
        self.profile = profile
        self.device = SyntheticDevice(profile)
        self.requested_port = DEFAULT_PORTS[profile] if port is None else port
        self.log = EventLog(profile, log_path, quiet=quiet)
        self._state = "serving"
        self._state_lock = threading.RLock()
        self._stop = threading.Event()
        self._listener: socket.socket | None = None
        self._accept_thread: threading.Thread | None = None
        self._connections: set[socket.socket] = set()
        self._threads: set[threading.Thread] = set()
        self._port: int | None = None
        self._control_seq = 0
        self._stopped = False

    @property
    def port(self) -> int | None:
        return self._port

    @property
    def state(self) -> str:
        with self._state_lock:
            return self._state

    def start(self) -> int:
        listener = self._bind(self.requested_port)
        self._listener = listener
        self._port = listener.getsockname()[1]
        self._accept_thread = threading.Thread(
            target=self._accept_loop, args=(listener,),
            name=f"modbus-loopback-{self.profile}", daemon=True,
        )
        self._accept_thread.start()
        self.log.emit(
            "ready", host=HOST, port=self._port, unit=UNIT_ID, pid=os.getpid(),
            log=str(self.log.path) if self.log.path is not None else None,
        )
        return self._port

    def stop(self) -> None:
        if self._stopped:
            return
        self._stopped = True
        self._stop.set()
        with self._state_lock:
            self._state = "stopped"
            listener = self._listener
            self._listener = None
            connections = list(self._connections)
            threads = list(self._threads)
        if listener is not None:
            self._close_socket(listener)
        for connection in connections:
            self._close_socket(connection)
        for thread in threads:
            if thread is not threading.current_thread():
                thread.join(timeout=1.0)
        if self._accept_thread is not None and self._accept_thread is not threading.current_thread():
            self._accept_thread.join(timeout=2.0)
        self.log.emit("stop", port=self._port)
        self.log.close()

    def execute(self, line: str) -> dict:
        """Apply one console command and return its structured result."""
        parts = line.strip().split()
        if not parts:
            return self._control("error", ok=False, command="", message="empty command")
        command = parts[0].lower()
        args = parts[1:]
        try:
            return self._dispatch(command, args)
        except ValueError as error:
            return self._control("error", ok=False, command=command, message=str(error))

    def no_response(self) -> dict:
        with self._state_lock:
            self._state = "frozen"
            active = len(self._connections)
        return self._control(
            "no-response", state="frozen", activeConnections=active,
            effective="next_frame",
        )

    def pause(self) -> dict:
        with self._state_lock:
            self._state = "paused"
            listener = self._listener
            self._listener = None
            connections = list(self._connections)
            accept_thread = self._accept_thread
            self._accept_thread = None
        if listener is not None:
            self._close_socket(listener)
        for connection in connections:
            self._close_socket(connection)
        if accept_thread is not None and accept_thread is not threading.current_thread():
            accept_thread.join(timeout=2.0)
        deadline = time.monotonic() + 1.0
        while time.monotonic() < deadline:
            with self._state_lock:
                if not self._connections:
                    break
            time.sleep(0.01)
        with self._state_lock:
            active = len(self._connections)
        return self._control(
            "disconnect", state="paused", listening=False,
            closedConnections=len(connections), activeConnections=active,
            effective="now",
        )

    def resume(self) -> dict:
        with self._state_lock:
            if self._state == "serving" and self._listener is not None:
                return self._control("resume", state="serving", listening=True,
                                     port=self._port, effective="already")
            self._state = "serving"
            listener = self._listener
        if listener is None:
            try:
                listener = self._bind(self._port if self._port is not None else self.requested_port)
            except OSError as error:
                with self._state_lock:
                    self._state = "paused"
                return self._control(
                    "resume", ok=False, state="paused", listening=False,
                    result="error", message=f"cannot bind {HOST}:{self._port}: {error}",
                )
            with self._state_lock:
                self._listener = listener
                self._port = listener.getsockname()[1]
            self._accept_thread = threading.Thread(
                target=self._accept_loop, args=(listener,),
                name=f"modbus-loopback-{self.profile}", daemon=True,
            )
            self._accept_thread.start()
        return self._control("resume", state="serving", listening=True,
                             port=self._port, effective="now")

    # -- internals ---------------------------------------------------------
    def _bind(self, port: int) -> socket.socket:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if os.name != "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((HOST, port))
        listener.listen(16)
        listener.settimeout(0.2)
        return listener

    def _accept_loop(self, listener: socket.socket) -> None:
        while not self._stop.is_set() and listener is self._listener:
            try:
                connection, peer = listener.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            with self._state_lock:
                if listener is not self._listener or self._state == "paused":
                    self._close_socket(connection)
                    continue
                self._connections.add(connection)
            thread = threading.Thread(
                target=self._client_loop, args=(connection, peer),
                name=f"modbus-client-{self.profile}", daemon=True,
            )
            with self._state_lock:
                self._threads.add(thread)
            thread.start()

    def _client_loop(self, connection: socket.socket, peer) -> None:
        connection.settimeout(0.25)
        peer_text = f"{peer[0]}:{peer[1]}"
        try:
            while not self._stop.is_set():
                with self._state_lock:
                    if self._state == "paused":
                        break
                header = self._recv_exact(connection, 7)
                if header is None:
                    break
                transaction, protocol, length, unit = struct.unpack(">HHHB", header)
                if protocol != 0 or length < 2 or length > MAX_MBAP_PDU + 1:
                    self.log.emit(
                        "protocol_error", peer=peer_text, transaction=transaction,
                        result="closed", detail=f"protocol={protocol} length={length}",
                    )
                    break
                pdu = self._recv_exact(connection, length - 1)
                if pdu is None:
                    break
                with self._state_lock:
                    state = self._state
                if state == "paused":
                    break
                if state == "frozen":
                    info = describe_pdu(pdu)
                    info["unit"] = unit
                    info["result"] = "no_response"
                    self.log.emit(
                        "request", peer=peer_text, transaction=transaction, **info,
                    )
                    continue
                response, info = handle_pdu(self.device, unit, pdu)
                with self._state_lock:
                    state = self._state
                    if state == "serving" and response is not None:
                        try:
                            connection.sendall(mbap_frame(transaction, unit, response))
                        except OSError:
                            info["result"] = "connection_closed"
                            self.log.emit("request", peer=peer_text,
                                          transaction=transaction, **info)
                            break
                    elif state == "frozen":
                        info["result"] = "no_response"
                    elif state == "paused":
                        info["result"] = "paused"
                self.log.emit("request", peer=peer_text, transaction=transaction, **info)
                if state == "paused":
                    break
        finally:
            self._close_socket(connection)
            with self._state_lock:
                self._connections.discard(connection)
                self._threads.discard(threading.current_thread())

    def _recv_exact(self, connection: socket.socket, size: int) -> bytes | None:
        data = bytearray()
        while len(data) < size:
            if self._stop.is_set():
                return None
            try:
                chunk = connection.recv(size - len(data))
            except socket.timeout:
                continue
            except OSError:
                return None
            if not chunk:
                return None
            data.extend(chunk)
        return bytes(data)

    @staticmethod
    def _close_socket(connection: socket.socket) -> None:
        try:
            connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            connection.close()
        except OSError:
            pass

    def _dispatch(self, command: str, args: list[str]) -> dict:
        if command in ("quit", "exit"):
            return self._control("quit", quit_=True, state="stopping")
        if command == "help":
            return self._control("help", message=HELP_TEXT)
        if command == "status":
            return self._control("status", **self.device.snapshot())
        if command in ("no-response", "freeze"):
            return self.no_response()
        if command in ("disconnect", "pause"):
            return self.pause()
        if command == "resume":
            return self.resume()
        if command == "temp":
            self._require_profile("bench-1", command)
            value = float(self._one_arg(command, args))
            if value < 25.0 or value > 90.0:
                raise ValueError("temperature must be in 25..90")
            readback = self.device.set_temperature(value)
            return self._control("temp", value=value, readback=readback,
                                 unit="C", state=self.state, effective="next_request")
        if command == "run":
            self._require_profile("bench-1", command)
            value = _parse_on_off(self._one_arg(command, args))
            readback = self.device.set_run(value)
            return self._control("run", value=readback, state=self.state,
                                 effective="next_request")
        if command == "ready":
            self._require_profile("bench-1", command)
            value = _parse_on_off(self._one_arg(command, args))
            readback = self.device.set_ready(value)
            return self._control("ready", value=readback, state=self.state,
                                 effective="next_request")
        if command == "speed":
            self._require_profile("bench-1", command)
            value = self.device.set_speed(_parse_int(self._one_arg(command, args), "speed"))
            return self._control("speed", value=value, unit="rpm", state=self.state,
                                 effective="next_request")
        if command == "count":
            self._require_profile("bench-1", command)
            value = self.device.set_count(_parse_int(self._one_arg(command, args), "count"))
            return self._control("count", value=value, unit="item", state=self.state,
                                 effective="next_request")
        if command == "scaled":
            self._require_profile("bench-1", command)
            value = self.device.set_scaled_raw(_parse_int(self._one_arg(command, args), "scaled raw"))
            return self._control("scaled", raw=value, display=round(value * 0.1, 1),
                                 unit="C", state=self.state, effective="next_request")
        if command == "ref":
            self._require_profile("bench-2", command)
            value = self.device.set_ref_speed(_parse_int(self._one_arg(command, args), "reference speed"))
            return self._control("ref", value=value, unit="rpm", state=self.state,
                                 effective="next_request")
        raise ValueError(f"unknown command: {command} (try help)")

    def _require_profile(self, profile: str, command: str) -> None:
        if self.profile != profile:
            raise ValueError(f"{command} is only available on profile {profile}")

    @staticmethod
    def _one_arg(command: str, args: list[str]) -> str:
        if len(args) != 1:
            raise ValueError(f"{command} requires exactly one argument")
        return args[0]

    def _control(self, action: str, *, ok: bool = True, quit_: bool = False, **fields) -> dict:
        self._control_seq += 1
        record = {"seq": self._control_seq, "action": action, **fields}
        self.log.emit("control", **record)
        return {"ok": ok, "action": action, "quit": quit_, **record}


def _parse_on_off(value: str) -> bool:
    lowered = value.lower()
    if lowered in ("on", "1", "true", "yes"):
        return True
    if lowered in ("off", "0", "false", "no"):
        return False
    raise ValueError("expected on|off")


def _parse_int(value: str, label: str) -> int:
    try:
        return int(value, 10)
    except ValueError as error:
        raise ValueError(f"{label} must be an integer") from error


def _port(value: str) -> int:
    try:
        number = int(value, 10)
    except ValueError as error:
        raise argparse.ArgumentTypeError("port must be an integer in 0..65535") from error
    if number < 0 or number > 65535:
        raise argparse.ArgumentTypeError("port must be in 0..65535")
    return number


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Local Modbus TCP loopback device (127.0.0.1 only, read-only).",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=HELP_TEXT,
    )
    parser.add_argument("--profile", choices=sorted(DEFAULT_PORTS), default="bench-1",
                        help="bench-1 serves six signals on 15020; bench-2 serves the reference speed on 15021")
    parser.add_argument("--port", type=_port, default=None,
                        help="local port; defaults to 15020/15021, 0 picks a free local port")
    parser.add_argument("--log", type=Path, default=None,
                        help="optional JSONL request log path (created or truncated)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    port = DEFAULT_PORTS[args.profile] if args.port is None else args.port
    try:
        server = LoopbackServer(args.profile, port=port, log_path=args.log)
    except OSError as error:
        print(f"[ERROR] cannot open log file: {error}", file=sys.stderr, flush=True)
        return 2
    try:
        server.start()
    except OSError as error:
        server.log.close()
        print(f"[ERROR] cannot bind {HOST}:{port}: {error}", file=sys.stderr, flush=True)
        return 2
    print("[INFO] type help for commands; all data is synthetic", flush=True)
    try:
        for line in sys.stdin:
            result = server.execute(line)
            if result.get("quit"):
                break
    except KeyboardInterrupt:
        pass
    finally:
        server.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
