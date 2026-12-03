#!/usr/bin/env python3
"""
Simple SNTP time server on mon-01, so lab devices without internet access
(like FW1) still have a correct clock.
"""

import ipaddress
import socket
import struct
import time

LISTEN = ('0.0.0.0', 123)
ALLOWED = ipaddress.ip_network('10.20.0.0/16')
NTP_EPOCH = 2208988800            # Seconds to 1970-01-01
STRATUM = 3
REFID = b'VMWT'                   # "VMware Tools": where this clock is set from

def ntp_ts(t):
    secs = int(t)
    frac = int((t - secs) * (1 << 32)) & 0xFFFFFFFF
    return struct.pack('!II', secs + NTP_EPOCH, frac)

def reply(req, recv_t):
    vn = (req[0] >> 3) & 0x07 or 4
    poll = req[2]
    head = struct.pack('!BBbb', (0 << 6) | (vn << 3) | 4, STRATUM, poll, -20)
    root_delay = struct.pack('!I', 0)
    root_disp = struct.pack('!I', int(0.01 * 65536))   # claim 10 ms, realistic for a VM clock
    origin = req[40:48]                                 # the client's transmit time
    now = time.time()
    return head + root_delay + root_disp + REFID + ntp_ts(now - 16) + origin + ntp_ts(recv_t) + ntp_ts(time.time())

def main():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(LISTEN)
    print('timeserver: listening on udp/123 for %s' % ALLOWED, flush=True)
    served = 0
    while True:
        data, addr = s.recvfrom(512)
        recv_t = time.time()
        try:
            if ipaddress.ip_address(addr[0]) not in ALLOWED:
                continue
        except ValueError:
            continue
        if len(data) < 48 or (data[0] & 0x07) != 3:
            continue
        s.sendto(reply(data, recv_t), addr)
        served += 1
        if served <= 5 or served % 100 == 0:
            print('timeserver: answered %s (%d so far)' % (addr[0], served), flush=True)

if __name__ == '__main__':
    main()
