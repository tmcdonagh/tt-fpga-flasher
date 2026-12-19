import { render } from 'solid-js/web';
import './style.css';
import { Board } from './board/board.ts';
import { App } from './ui/App.tsx';
import { serverApi } from './ui/api.ts';

/** The USB id of MicroPython on the board's RP2040 or RP2350. */
const BOARD = { usbVendorId: 0x2e8a, usbProductId: 0x0005 };

const connect = 'serial' in navigator
  ? async () => Board.connect(await navigator.serial.requestPort({ filters: [BOARD] }))
  : null;

render(() => <App api={serverApi} connect={connect} />, document.getElementById('root')!);
