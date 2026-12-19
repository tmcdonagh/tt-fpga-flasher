"""Stands in for fpgas-tt with a board behind it. Usage: fake_pi.py PORT TYPE_OF_SHUTTLE"""
import sys
from aiohttp import web

port, shuttle = int(sys.argv[1]), sys.argv[2]
started = shuttle != "late"


async def health(_):
    return web.json_response({"board": {"present": True, "usb_serial": "abc123"}, "kind": "unknown"})


async def serial(request):
    global started
    ws = web.WebSocketResponse()
    await ws.prepare(request)
    async for msg in ws:
        data = msg.data
        if data == b"\x02\x04":
            started = True
            await ws.send_bytes(b"MPY: soft reboot\r\nstarting\r\n>>> ")
        elif data.endswith(b"\x01"):
            await ws.send_bytes(b"\r\n>>> \r\nraw REPL; CTRL-B to exit\r\n>")
        elif data.endswith(b"\x04"):
            name = ("FPGAMux" if shuttle == "late" else shuttle) if started else "none"
            await ws.send_bytes(b"OKnoise\r\n@@[5, 3]\r\n@@box:" + name.encode() + b"\r\n\x04\x04>")
    return ws


app = web.Application()
app.add_routes([web.get("/health", health), web.get("/serial", serial)])
web.run_app(app, host="127.0.0.1", port=port, print=None)
