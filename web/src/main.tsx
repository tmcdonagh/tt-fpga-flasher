import { render } from 'solid-js/web';
import './style.css';
import { Board } from './board/board.ts';
import { App } from './ui/App.tsx';
import { EXAMPLE_GROUPS } from './ui/Examples.tsx';
import { serverApi } from './ui/api.ts';
import { Box } from './ui/Box.tsx';
import { Build } from './ui/Build.tsx';
import { Builder } from './build/builder.ts';

/** The USB id of MicroPython on the board's RP2040 or RP2350. */
const BOARD = { usbVendorId: 0x2e8a, usbProductId: 0x0005 };

const connect = 'serial' in navigator
  ? async () => Board.connect(await navigator.serial.requestPort({ filters: [BOARD] }))
  : null;

const root = document.getElementById('root')!;
const page = window.location.pathname.replace(/\/$/, '');
if (page === '/box') render(() => <Box />, root);
else if (page === '/testing') render(() => <Build api={serverApi} builder={new Builder()} connect={connect} />, root);
else render(() => <App api={serverApi} connect={connect} exampleGroups={EXAMPLE_GROUPS} />, root);
