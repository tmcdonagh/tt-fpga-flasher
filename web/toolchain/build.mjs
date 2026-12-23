// Prepares the FPGA tools that run in the browser: downloads YoWASP's builds of
// yosys, nextpnr and icepack, keeps only what the board's iCE40UP5K needs, and
// compresses it. 302 MB becomes 24 MB. Takes about three minutes.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gunzipSync } from 'node:zlib';

const { folder, packages } = JSON.parse(await readFile(join(import.meta.dirname, 'toolchain.json'), 'utf8'));
const out = join(import.meta.dirname, 'dist', folder);
if (existsSync(out)) {
  console.log(`${folder} is already there.`);
  process.exit();
}

/** The records of a tar file: name, contents, and the raw bytes to copy it elsewhere. */
function* records(tar) {
  const field = (at, from, length) => tar.subarray(at + from, at + from + length).toString('latin1').replace(/\0.*$/s, '');
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = parseInt(field(at, 124, 12), 8) || 0;
    const end = at + 512 + Math.ceil(size / 512) * 512;
    yield { name: field(at, 0, 100), type: field(at, 156, 1), data: tar.subarray(at + 512, at + 512 + size), raw: tar.subarray(at, end) };
    at = end;
  }
}

async function download({ url, sha512 }) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const zipped = Buffer.from(await res.arrayBuffer());
  if (createHash('sha512').update(zipped).digest('base64') !== sha512) throw new Error(`${url} isn't the file we expected.`);
  const files = new Map();
  for (const { name, data } of records(gunzipSync(zipped))) files.set(name.replace(/^package\/gen\//, ''), data);
  return files;
}

/** Changes exactly one place, and stops if the package no longer looks the way we think. */
function change(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`Expected exactly one: ${from}`);
  return text.replace(from, () => to);
}

function pack(name, files, { keep, drop }) {
  const tars = [...files.keys()].filter((f) => f.endsWith('.tar')).sort();
  const kept = [...records(Buffer.concat(tars.map((f) => files.get(f))))].filter((r) => keep(r.name.replace(/\/$/, '')));
  const share = Buffer.concat([...kept.map((r) => r.raw), Buffer.alloc(1024)]);
  const wasm = [...files.keys()].filter((f) => f.endsWith('.wasm') && !drop.test(f));

  let code = files.get('bundle.js').toString();
  for (const f of tars.slice(1)) {
    code = change(code, `  chunks.push(await fetch3(new URL("./${f}", import.meta.url)).then((resp) => resp.arrayBuffer()));\n`, '');
  }
  code = change(code, `./${tars[0]}`, `./${name}-share.tar`);
  code = code.replace(/^ {2}"([^"]+\.wasm)": await fetch3\(.*\n/gm, (line, f) => (wasm.includes(f) ? line : ''));
  const size = share.length + wasm.reduce((sum, f) => sum + files.get(f).length, 0);
  code = change(code, code.match(/^var totalSize = \d+;$/m)[0], `var totalSize = ${size};`);
  // nextpnr and icepack come from the same package and would each fetch and unpack everything.
  for (const part of ['modules', 'filesystem']) {
    code = change(code, `var ${part} = async (fetch3) => `, `var ${part} = (fetch3) => (${part}.once ??= ${part}Fetch(fetch3));\nvar ${part}Fetch = async (fetch3) => `);
  }
  // Every write copied the whole file, which took 85 of the 100 seconds a big design needed.
  code = change(code, `    const newData = new Uint8Array(Math.max(this.file.data.length, offset + contents.length));
    newData.set(this.file.data);
    newData.subarray(offset).set(contents);
    this.file.data = newData;
`, `    const f = this.file, need = Math.max(f.data.length, offset + contents.length);
    if (!f.own || f.data.buffer !== f.own.buffer || f.own.length < need) {
      f.own = new Uint8Array(Math.max(need * 2, 65536));
      f.own.set(f.data);
    }
    f.data = f.own.subarray(0, need);
    f.data.set(contents, offset);
`);
  return [[`${name}.js`, Buffer.from(code)], [`${name}-share.tar`, share], ...wasm.map((f) => [f, files.get(f)])];
}

const [yosys, nextpnr] = await Promise.all([download(packages.yosys), download(packages.nextpnr)]);
const files = [
  // The files at the top level are shared by all chips; folders belong to other chips.
  ...pack('yosys', yosys, { keep: (f) => !f.includes('/') && /\.v$/.test(f) || /^ice40(\/|$)/.test(f), drop: /^$/ }),
  ...pack('nextpnr', nextpnr, { keep: (f) => f === 'ice40' || f === 'ice40/chipdb-5k.bin', drop: /^(icebram|icemulti|icepll)\./ }),
];
const part = `${out}.part`;
await rm(part, { recursive: true, force: true });
await mkdir(part, { recursive: true });
const compress = promisify(brotliCompress);
let total = 0;
await Promise.all(files.map(async ([name, data]) => {
  const small = await compress(data, { params: {
    [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
  total += small.length;
  await writeFile(join(part, `${name}.br`), small);
  console.log(`${name}: ${data.length} -> ${small.length}`);
}));
await rename(part, out);
console.log(`${folder}: ${(total / 1e6).toFixed(1)} MB`);
