# Runs on the board (MicroPython). Sent once after connecting.
# Every function prints one line starting with @@ that holds its answer.
import os, json, hashlib, binascii
from ttboard.mode import RPMode as _ff_modes


class _FF:
    name = 'tt_um_web_flasher'
    part = '/bitstreams/tt_um_web_flasher.part'
    kept = '/bitstreams/tt_um_web_flasher.bin'
    config = '/config.ini'
    backup = '/config.ini.flasher-bak'
    file = None
    checked = False  # the .part file is complete, checked and running
    hz = 0
    limit = 0


class _FFDesign:
    # What the firmware expects of an entry in its design list.
    name = _FF.name
    file = _FF.part
    clock_hz = 0
    project_index = 0


def _ff_say(answer):
    print('\n@@' + json.dumps(answer))


def _ff_exists(path):
    try:
        os.stat(path)
        return True
    except OSError:
        return False


def _ff_begin(path):
    if not _ff_exists('/bitstreams'):
        os.mkdir('/bitstreams')
    if _FF.file:
        _FF.file.close()
    if path == _FF.part:
        _FF.checked = False
    _FF.file = open(path, 'wb')


def _ff_add(text):
    _FF.file.write(binascii.a2b_base64(text))


def _ff_sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while True:
            piece = f.read(4096)
            if not piece:
                break
            h.update(piece)
    return binascii.hexlify(h.digest()).decode()


def _ff_end(path):
    _FF.file.close()
    _FF.file = None
    _ff_say(_ff_sha(path))


def _ff_load(hz, limit):
    tt.clock_project_stop()
    tt.mode = _ff_modes.ASIC_MANUAL_INPUTS
    # Otherwise the firmware applies settings saved for the previous design.
    tt.apply_configs = False
    tt.shuttle.enable(_FFDesign)
    tt.uio_oe_pico.value = 0
    _FF.checked = True
    _FF.hz, _FF.limit = hz, limit
    _ff_reset()


def _ff_run_clock():
    # The board can only make certain frequencies and may round up, so step
    # down until what comes out is within the FPGA's limit.
    want = _FF.hz
    if want <= 0:
        tt.clock_project_stop()
        return 0, 0
    for _ in range(200):
        pwm = tt.clock_project_PWM(want)
        real = pwm.freq() if pwm else want
        if not _FF.limit or real <= _FF.limit:
            return want, real
        want = min(want - 1, want * 98 // 100)
    tt.clock_project_stop()
    raise ValueError('no clock within the limit')


def _ff_clock(hz, limit):
    _FF.hz, _FF.limit = hz, limit
    _ff_say(_ff_run_clock())


def _ff_reset():
    tt.clock_project_stop()
    tt.reset_project(True)
    tt.pins.project_clk_driven_by_RP2040(True)
    for _ in range(10):
        tt.clock_project_once()
        tt.clock_project_once()
    tt.reset_project(False)
    _ff_say(_ff_run_clock())


def _ff_step():
    tt.pins.project_clk_driven_by_RP2040(True)
    tt.clock_project_once()


def _ff_inputs(page):
    now = int(tt.ui_in.value)
    # Changing mode stops the clock.
    tt.mode = _ff_modes.ASIC_RP_CONTROL if page else _ff_modes.ASIC_MANUAL_INPUTS
    if page:
        tt.ui_in.value = now
    _ff_run_clock()


def _ff_pins():
    _ff_say([int(tt.ui_in.value), int(tt.uo_out.value)])


def _ff_read_config():
    if not _ff_exists(_FF.config):
        return _ff_say(None)
    with open(_FF.config, 'rb') as f:
        _ff_say(binascii.b2a_base64(f.read()).decode().strip())


def _ff_keep():
    if _ff_exists(_FF.config) and not _ff_exists(_FF.backup):
        with open(_FF.config, 'rb') as a:
            with open(_FF.backup + '.part', 'wb') as b:
                b.write(a.read())
        os.rename(_FF.backup + '.part', _FF.backup)
    # Both files are complete and checked. Renaming replaces the old ones at once.
    # When only the clock of a kept design changes, there is no new design to move.
    if _FF.checked:
        os.rename(_FF.part, _FF.kept)
        _FF.checked = False
    elif not _ff_exists(_FF.kept):
        raise ValueError('no design to keep')
    os.rename(_FF.config + '.part', _FF.config)
