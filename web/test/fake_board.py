"""A stand-in for the Tiny Tapeout FPGA board: a MicroPython-like raw REPL on
stdin/stdout, running the real on-board code against a pretend `ttboard`.
Usage: fake_board.py <folder used as the board's storage> <options as JSON>"""
import builtins, hashlib, io, json, os as real_os, sys, traceback, types

ROOT, OPT = sys.argv[1], json.loads(sys.argv[2])
inp, out = sys.stdin.buffer, sys.stdout.buffer


def path(p):
    return real_os.path.join(ROOT, str(p).lstrip('/'))


def log(*what):
    with builtins.open(path('log.txt'), 'a') as f:
        f.write(json.dumps(what) + '\n')


class FileWrap:
    def __init__(self, f, name):
        self.f, self.name = f, name

    def write(self, data):
        if OPT.get('full') and self.name.endswith('.part'):
            raise OSError(28, 'ENOSPC')
        if OPT.get('corrupt') and 'web_flasher' in self.name:
            data = bytes([data[0] ^ 1]) + data[1:]
        if OPT.get('corruptConfig') and 'config.ini.part' in self.name:
            data = data[:-1] + b'?'
        return self.f.write(data)

    def __enter__(self): return self
    def __exit__(self, *a): self.f.close()
    def __getattr__(self, n): return getattr(self.f, n)


def board_open(name, mode='r'):
    return FileWrap(builtins.open(path(name), mode), str(name))


fake_os = types.ModuleType('os')
fake_os.listdir = lambda p='/': real_os.listdir(path(p))
fake_os.mkdir = lambda p: real_os.mkdir(path(p))
fake_os.remove = lambda p: real_os.remove(path(p))
fake_os.stat = lambda p: real_os.stat(path(p))
def rename(a, b):
    log('rename', a, b)
    real_os.replace(path(a), path(b))
fake_os.rename = rename

MANUAL, RP = 0, 1


class PWM:
    def __init__(self, hz): self.hz = hz
    def freq(self): return self.hz


class Pins:
    def project_clk_driven_by_RP2040(self, on): TT.clk_driven = on


class Port:
    def __init__(self, get, set_=None): self.get, self.set = get, set_
    @property
    def value(self): return self.get()
    @value.setter
    def value(self, v): self.set(v)


class FPGAMux:
    enabled = None
    def enable(self, design, force=False):
        with board_open(design.file, 'rb') as f:
            log('load', design.name, hashlib.sha256(f.read()).hexdigest())
        self.enabled = design
        if TT.apply_configs:
            log('applied stale settings')
        TT.ui = 0


class ProjectMux:
    enabled = None


class Board:
    version = 'ttdbv3'
    def __init__(self):
        self.shuttle = ProjectMux() if OPT.get('kind') == 'asic' else FPGAMux()
        self.pins, self.apply_configs, self.clk_driven = Pins(), True, False
        self._mode, self._pwm, self.ui, self.clocks = MANUAL, None, 0, 0
        self.ui_in = Port(lambda: self.ui if self._mode == RP else OPT.get('switches', 0), self.set_ui)
        self.uo_out = Port(lambda: (self.ui_in.value + self.clocks) & 255)
        self.uio_oe_pico = Port(lambda: 0, lambda v: None)

    def set_ui(self, v):
        if self._mode != RP: raise RuntimeError('switches are in control')
        self.ui = v

    @property
    def mode(self): return self._mode
    @mode.setter
    def mode(self, m):
        if m != self._mode: self.clock_project_stop()
        self._mode = m

    def clock_project_PWM(self, hz):
        print('\x1b[33mINFO clocking\x1b[0m')
        actual = hz
        if OPT.get('clock') == 'steps':  # like the real divider: only 133 MHz / n, rounded up
            actual = 133_000_000 // max(1, 133_000_000 // hz)
        self.clk_driven = True
        if hz < 3:
            self._pwm = PWM(hz)
            return None
        self._pwm = PWM(actual)
        log('clock', hz, actual)
        return self._pwm

    def clock_project_stop(self):
        self._pwm, self.clk_driven = None, False

    @property
    def is_auto_clocking(self): return self._pwm is not None
    @property
    def auto_clocking_freq(self): return self._pwm.hz if self._pwm else 0

    def clock_project_once(self, ms=0):
        if not self.clk_driven: raise RuntimeError('clock pin is not driven')
        self.clocks += 1

    def reset_project(self, on):
        log('reset', on)
        if on: self.clocks = 0


class DemoBoard:
    @staticmethod
    def get(): return TT


mode_module = types.ModuleType('ttboard.mode')
mode_module.RPMode = types.SimpleNamespace(ASIC_RP_CONTROL=RP, ASIC_MANUAL_INPUTS=MANUAL)
sys.modules.update({'ttboard': types.ModuleType('ttboard'), 'ttboard.mode': mode_module})
ubin = __import__('binascii')


def fresh_globals():
    return {'__name__': '__main__', 'open': board_open}


def boot():
    """Starts up the way the firmware does: the configured project, if its file is there."""
    global TT, env
    TT, env = Board(), fresh_globals()
    if OPT.get('noTT'): return
    env['tt'] = TT
    if OPT.get('interruptedOnce') and not real_os.path.exists(path('booted')):
        builtins.open(path('booted'), 'w').close()
        del env['tt']
        return
    section, conf = None, {}
    try:
        text = builtins.open(path('config.ini'), newline='').read()
    except OSError:
        text = ''
    for line in text.split('\n'):
        if line.startswith('[') and line.endswith(']'):
            section = line[1:-1]
        elif '=' in line and not line.strip().startswith('#'):
            k, v = line.split('=', 1)
            conf[(section, k.strip())] = v.split('#')[0].strip()
    name = conf.get(('DEFAULT', 'project'))
    if name and real_os.path.exists(path(f'/bitstreams/{name}.bin')):
        data = builtins.open(path(f'/bitstreams/{name}.bin'), 'rb').read()
        log('boot', name, hashlib.sha256(data).hexdigest(), conf.get((name, 'clock_frequency')))


def send(data):
    """Splits replies at awkward places, as USB does."""
    for i in range(0, len(data), 7):
        out.write(data[i:i + 7]); out.flush()


def run(code):
    real_out, said, err = sys.stdout, io.StringIO(), b''
    sys.stdout = said
    sys.modules['os'] = fake_os
    try:
        exec(compile(code, '<stdin>', 'exec'), env)
    except Exception:
        err = traceback.format_exc().replace('\n', '\r\n').encode()
    finally:
        sys.stdout = real_out
        sys.modules['os'] = real_os
    return said.getvalue().replace('\n', '\r\n').encode(), err


def main():
    boot()
    raw, line = False, bytearray()
    BANNER = b'raw REPL; CTRL-B to exit\r\n>'
    if OPT.get('silent'):
        while inp.read(1): pass
        return
    while True:
        ch = inp.read(1)
        if not ch: return
        if ch == b'\x01':
            raw, line = True, bytearray()
            send(BANNER)
        elif ch == b'\x02':
            raw = False
            send(b'\r\nMicroPython 07540a8fd1 on 2026-01-13; RP2350\r\n>>> ')
        elif ch == b'\x03':
            line = bytearray()
            if not raw: send(b'\r\n>>> ')
        elif ch == b'\x04':
            if not raw or not line:
                send(b'\r\nMPY: soft reboot\r\n' if not raw else b'OK\r\nMPY: soft reboot\r\n')
                boot()
                send(BANNER if raw else b'BOOT: Tiny Tapeout\r\n>>> ')
                continue
            said, err = run(bytes(line).decode())
            line = bytearray()
            send(b'OK' + said + b'\x04' + err + b'\x04>')
        elif raw:
            line += ch


main()
