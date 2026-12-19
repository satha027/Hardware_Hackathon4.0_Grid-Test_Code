#!/usr/bin/env python3
"""
GridTest Local Python Server (Zero external dependencies)
- UDP Auto-Discovery Responder (port 8766): finds U1/U2/U3 across ANY Wi-Fi network change
- TCP Step & Motion Coordinator (port 8765): receives HELLO/PING/LID_EVENT, sends MOVE_AXIS/OTA_UPDATE/DRIVE_LOW
- HTTP OTA Firmware Server (port 8767): serves compiled PlatformIO .bin images to U1, U2, U3
"""

import http.server
import json
import os
import socket
import threading
import time
from pathlib import Path

TCP_PORT = 8765
UDP_DISCOVERY_PORT = 8766
HTTP_OTA_PORT = 8767

ROOT_DIR = Path(__file__).resolve().parent.parent
FIRMWARE_DIRS = {
    1: ROOT_DIR / "static" / "firmware" / "u1_carrier" / ".pio" / "build" / "glyph_c6_u1" / "firmware.bin",
    2: ROOT_DIR / "static" / "firmware" / "u2_i2c_servo" / ".pio" / "build" / "glyph_c6_u2" / "firmware.bin",
    3: ROOT_DIR / "static" / "firmware" / "u3_matrix" / ".pio" / "build" / "glyph_c6_u3" / "firmware.bin",
}

boards_lock = threading.Lock()
connected_boards = {}  # board_id -> { "sock": sock, "addr": (ip, port), "info": dict, "last_seen": float }


def get_local_ip_for_peer(peer_ip: str) -> str:
    """Determine the laptop's IP address on the exact subnet reaching peer_ip."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((peer_ip, 80))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def send_to_board(board_id: int, payload: dict) -> bool:
    line = (json.dumps(payload) + "\n").encode("utf-8")
    with boards_lock:
        entry = connected_boards.get(board_id)
        if not entry:
            return False
        sock = entry["sock"]
    try:
        sock.sendall(line)
        return True
    except OSError:
        return False


def broadcast_to_all_boards(payload: dict):
    with boards_lock:
        ids = list(connected_boards.keys())
    for bid in ids:
        send_to_board(bid, payload)


def udp_discovery_loop():
    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    udp.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    udp.bind(("0.0.0.0", UDP_DISCOVERY_PORT))
    print(f"[UDP] Auto-discovery listening on 0.0.0.0:{UDP_DISCOVERY_PORT}")

    while True:
        try:
            data, addr = udp.recvfrom(1024)
            msg = json.loads(data.decode("utf-8", errors="ignore").strip())
            if msg.get("type") == "DISCOVER":
                peer_ip = addr[0]
                local_ip = get_local_ip_for_peer(peer_ip)
                reply = json.dumps({
                    "type": "SERVER_HERE",
                    "server_ip": local_ip,
                    "tcp_port": TCP_PORT,
                    "ota_port": HTTP_OTA_PORT,
                }).encode("utf-8")
                udp.sendto(reply, (peer_ip, UDP_DISCOVERY_PORT))
        except Exception:
            pass


def handle_tcp_client(conn: socket.socket, addr):
    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    board_id = None
    buf = ""
    try:
        while True:
            chunk = conn.recv(2048)
            if not chunk:
                break
            buf += chunk.decode("utf-8", errors="ignore")
            while "\n" in buf:
                line, buf = buf.split("\n", 1)
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue

                mtype = msg.get("type")
                if mtype == "HELLO":
                    board_id = int(msg.get("board_id", 0))
                    with boards_lock:
                        connected_boards[board_id] = {
                            "sock": conn,
                            "addr": addr,
                            "info": msg,
                            "last_seen": time.time(),
                        }
                    print(f"[TCP] Board U{board_id} ({msg.get('role')}) connected from {addr[0]} fw={msg.get('fw')}")
                elif mtype == "PING" and board_id is not None:
                    with boards_lock:
                        if board_id in connected_boards:
                            connected_boards[board_id]["last_seen"] = time.time()
                elif mtype == "LID_EVENT":
                    print(f"[EVENT] Lid switch: closed={msg.get('lid_closed')} (u36={msg.get('u36')}, u37={msg.get('u37')})")
                elif mtype == "OTA_STATUS":
                    print(f"[OTA] Board U{board_id}: {msg.get('status')}")
                elif mtype in ("AXIS_DONE", "READ", "ACK"):
                    print(f"[U{board_id}] {msg}")
    finally:
        if board_id is not None:
            with boards_lock:
                if connected_boards.get(board_id, {}).get("sock") is conn:
                    connected_boards.pop(board_id, None)
            print(f"[TCP] Board U{board_id} disconnected")
        conn.close()


def tcp_server_loop():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("0.0.0.0", TCP_PORT))
    srv.listen(16)
    print(f"[TCP] Coordinator listening on 0.0.0.0:{TCP_PORT}")
    while True:
        conn, addr = srv.accept()
        threading.Thread(target=handle_tcp_client, args=(conn, addr), daemon=True).start()


class OtaHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        mapping = {
            "/firmware/u1.bin": FIRMWARE_DIRS[1],
            "/firmware/u2.bin": FIRMWARE_DIRS[2],
            "/firmware/u3.bin": FIRMWARE_DIRS[3],
        }
        target = mapping.get(self.path)
        if not target or not target.exists():
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b"Firmware binary not built yet. Run: node static/firmware/pio.js build all")
            return

        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format, *args):
        print(f"[OTA-HTTP] {self.address_string()} - {format % args}")


def ota_http_loop():
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", HTTP_OTA_PORT), OtaHandler)
    print(f"[OTA] HTTP firmware server listening on 0.0.0.0:{HTTP_OTA_PORT}")
    httpd.serve_forever()


def trigger_ota(target_arg: str):
    targets = [1, 2, 3] if target_arg == "all" else [int(target_arg.replace("u", ""))]
    for bid in targets:
        with boards_lock:
            entry = connected_boards.get(bid)
        if not entry:
            print(f"[OTA] Board U{bid} not connected.")
            continue
        bin_path = FIRMWARE_DIRS[bid]
        if not bin_path.exists():
            print(f"[OTA] Missing binary for U{bid}: {bin_path}")
            continue
        local_ip = get_local_ip_for_peer(entry["addr"][0])
        url = f"http://{local_ip}:{HTTP_OTA_PORT}/firmware/u{bid}.bin"
        print(f"[OTA] Sending OTA_UPDATE to U{bid} -> {url}")
        send_to_board(bid, {"cmd": "OTA_UPDATE", "url": url})


def main():
    threading.Thread(target=udp_discovery_loop, daemon=True).start()
    threading.Thread(target=tcp_server_loop, daemon=True).start()
    threading.Thread(target=ota_http_loop, daemon=True).start()

    print("\nGridTest Local Server Ready. Commands:")
    print("  status                     - show connected U1/U2/U3 boards")
    print("  move <z_mm> <y_mm> <deg>   - move Z (U1), Y (U3), Servo (U2)")
    print("  ota <u1|u2|u3|all>         - push local HTTP OTA update")
    print("  wifi <ssid> <pass>         - update Wi-Fi credentials on all boards (saved to NVS)")
    print("  pass | fail | home | estop - set result or home/stop all axes\n")

    while True:
        try:
            raw = input("gridtest> ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not raw:
            continue
        parts = raw.split()
        cmd = parts[0].lower()

        if cmd == "status":
            with boards_lock:
                if not connected_boards:
                    print("No Glyph-C6 boards connected yet.")
                for bid, info in sorted(connected_boards.items()):
                    age = time.time() - info["last_seen"]
                    print(f"  U{bid} | {info['info'].get('role')} | ip={info['addr'][0]} | fw={info['info'].get('fw')} | ping_age={age:.1f}s")
        elif cmd == "move" and len(parts) >= 4:
            z_mm, y_mm, deg = float(parts[1]), float(parts[2]), int(parts[3])
            send_to_board(1, {"cmd": "MOVE_Z", "z_mm": z_mm})
            send_to_board(3, {"cmd": "MOVE_Y", "y_mm": y_mm})
            send_to_board(2, {"cmd": "SET_SERVO", "servo_deg": deg})
        elif cmd == "ota" and len(parts) >= 2:
            trigger_ota(parts[1].lower())
        elif cmd == "wifi" and len(parts) >= 3:
            broadcast_to_all_boards({"cmd": "SET_WIFI", "ssid": parts[1], "pass": parts[2]})
        elif cmd == "pass":
            broadcast_to_all_boards({"cmd": "SET_RESULT", "result": "PASS"})
        elif cmd == "fail":
            broadcast_to_all_boards({"cmd": "SET_RESULT", "result": "FAIL"})
        elif cmd == "home":
            broadcast_to_all_boards({"cmd": "HOME"})
        elif cmd == "estop":
            broadcast_to_all_boards({"cmd": "E_STOP"})
        else:
            print("Unknown command.")


if __name__ == "__main__":
    main()
