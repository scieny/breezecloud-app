// Health endpoint + WebSocket relay to a local xray VLESS inbound.
// Credentials come from environment variables only.
const http = require('http');
const net = require('net');
const fs = require('fs');
const zlib = require('zlib');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 3000);
const XPORT = 10087;
const UUID = process.env.UUID || '';
const WS_PATH = process.env.WS_PATH || '/ws';
const BIN = '/tmp/xray-breeze';
const RELEASE = 'https://github.com/XTLS/Xray-core/releases/download/v25.8.3/Xray-linux-64.zip';

const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('ok\n');
});
srv.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith(WS_PATH)) { socket.destroy(); return; }
  const up = net.connect(XPORT, '127.0.0.1', () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    up.write(raw + '\r\n');
    if (head && head.length) up.write(head);
    socket.pipe(up);
    up.pipe(socket);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});
srv.listen(PORT, () => console.log('listening on', PORT));

function unzipEntry(buf, wanted) {
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const size = buf.readUInt32LE(off + 18);
    const nlen = buf.readUInt16LE(off + 26);
    const elen = buf.readUInt16LE(off + 28);
    const name = buf.toString('utf8', off + 30, off + 30 + nlen);
    const start = off + 30 + nlen + elen;
    if (name === wanted) {
      const data = buf.subarray(start, start + size);
      return method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data);
    }
    off = start + size;
  }
  throw new Error('entry missing: ' + wanted);
}

async function boot() {
  if (!UUID) throw new Error('UUID env missing');
  if (!fs.existsSync(BIN)) {
    const r = await fetch(RELEASE, { redirect: 'follow' });
    if (!r.ok) throw new Error('download failed ' + r.status);
    fs.writeFileSync(BIN, unzipEntry(Buffer.from(await r.arrayBuffer()), 'xray'), { mode: 0o755 });
  }
  const cfg = {
    log: { loglevel: 'warning' },
    inbounds: [{
      port: XPORT, listen: '127.0.0.1', protocol: 'vless',
      settings: { clients: [{ id: UUID }], decryption: 'none' },
      streamSettings: { network: 'ws', wsSettings: { path: WS_PATH } },
    }],
    outbounds: [{ protocol: 'freedom' }],
  };
  fs.writeFileSync('/tmp/breeze-config.json', JSON.stringify(cfg));
  const child = spawn(BIN, ['run', '-config', '/tmp/breeze-config.json'], { stdio: 'inherit' });
  child.on('exit', () => setTimeout(() => boot().catch(() => {}), 3000));
}
boot().catch((e) => { console.error(e.message); setTimeout(() => boot().catch(() => {}), 10000); });
