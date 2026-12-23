import { render } from 'solid-js/web';
import './style.css';
import { Board } from './board/board.ts';
import { App } from './ui/App.tsx';
import { EXAMPLE_GROUPS } from './ui/Examples.tsx';
import { serverApi } from './ui/api.ts';
import { Box } from './ui/Box.tsx';

/** The USB id of MicroPython on the board's RP2040 or RP2350. */
const BOARD = { usbVendorId: 0x2e8a, usbProductId: 0x0005 };

const connect = 'serial' in navigator
  ? async () => Board.connect(await navigator.serial.requestPort({ filters: [BOARD] }))
  : null;

const root = document.getElementById('root')!;
if (window.location.pathname === '/box') render(() => <Box />, root);
else if (/^\/testing\/?$/.test(window.location.pathname)) {
  render(() => <App api={serverApi} connect={connect} exampleGroups={EXAMPLE_GROUPS} />, root);
} else render(() => <App api={serverApi} connect={connect} />, root);
