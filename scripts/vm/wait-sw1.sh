# Wait until SW1 (Arista vEOS, console 5000) reaches its login prompt.
# Prints "SW1 READY" or "SW1 NOT READY". Read-only: only presses Enter.
python3 - <<'PY'
import socket, time
deadline = time.time() + 480
while time.time() < deadline:
    try:
        s = socket.create_connection(("127.0.0.1", 5000), timeout=5)
        s.settimeout(1.0)
        buf = b""; end = time.time() + 6
        s.sendall(b"\r\n")
        while time.time() < end:
            try:
                d = s.recv(4096)
                if d: buf += d
            except socket.timeout:
                pass
        s.close()
        if b"login:" in buf:
            print("SW1 READY"); raise SystemExit(0)
    except (OSError, ConnectionError):
        pass
    time.sleep(15)
print("SW1 NOT READY")
PY
