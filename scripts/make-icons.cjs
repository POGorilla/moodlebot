// Draws every icon and the picture shown while Windows unpacks the app, from the same shapes. Run with: electron scripts/make-icons.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const folder = path.join(__dirname, '..', 'assets');
const LOOP = 'M8 78C30 78 50 66 58 46C64 30 54 18 44 24C32 32 40 62 62 74C72 79 82 78 92 74';

const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="512" height="512">
  <rect x="6" y="6" width="116" height="116" rx="26" fill="#fdfdfc"/>
  <path d="M48 6v116M70 6v116M92 6v116M6 40h116M6 62h116M6 84h116" stroke="#cfdaea" stroke-width="2"/>
  <path d="M29 6v116" stroke="#d9605a" stroke-width="5"/>
  <g transform="translate(26 14) scale(.94)"><path d="${LOOP}" fill="none" stroke="#1f4fc4" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/></g>
</svg>`;

// The tray can be dark or light, so its icons stand on their own small page.
const trayIcon = (mark) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <rect x="2" y="2" width="96" height="96" rx="20" fill="#fdfdfc"/>${mark}
</svg>`;
const stroke = (d, colour, width) => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round"/>`;

const TRAY_MARKS = {
  running: stroke(LOOP, '#1f4fc4', 13),
  paused: stroke('M34 26v48M66 26v48', '#565d6a', 16),
  error: stroke('M50 20v34M50 77v1', '#b3261e', 17),
};

const pictures = [['icon.png', 512, appIcon]];
for (const [state, mark] of Object.entries(TRAY_MARKS)) {
  pictures.push([`tray-${state}.png`, 16, trayIcon(mark)], [`tray-${state}@2x.png`, 32, trayIcon(mark)]);
}

const SPLASH = { width: 480, height: 240 };
const fontFile = path.join(__dirname, '..', 'src', 'renderer', 'fonts', 'bricolage-grotesque-latin-wght-normal.woff2');
const splash = `<style>
  @font-face { font-family: Bricolage; src: url(data:font/woff2;base64,${fs.readFileSync(fontFile).toString('base64')}); font-weight: 200 800; }
  body { margin: 0; height: ${SPLASH.height}px; position: relative; font: 15px/24px Bricolage; color: #565d6a; background: #fdfdfc;
    background-image: linear-gradient(#dfe7f1 1px, transparent 1px), linear-gradient(90deg, #dfe7f1 1px, transparent 1px); background-size: 24px 24px; }
  i { position: absolute; left: 96px; top: 0; bottom: 0; width: 2px; background: #e08a85; }
  b { position: absolute; left: 120px; top: 72px; font-size: 34px; line-height: 48px; font-weight: 750; color: #1a1d25; }
  span { position: absolute; left: 120px; top: 120px; }
  svg { position: absolute; left: 0; top: 168px; }
</style><i></i><b>MoodleBot</b><span>Opening / Se deschide</span>
<svg width="480" height="48"><path d="M0 24H190c14 0 12-12 22-12s14 24 24 24 14-24 24-24 8 12 22 12H480" fill="none" stroke="#1f4fc4" stroke-width="2.5"/></svg>`;

/** NSIS only reads BMP: rows from the bottom up, blue-green-red, each padded to 4 bytes. */
function toBitmap(pixels, { width, height }) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const bitmap = Buffer.alloc(54 + rowSize * height);
  bitmap.write('BM');
  bitmap.writeUInt32LE(bitmap.length, 2);
  bitmap.writeUInt32LE(54, 10);
  bitmap.writeUInt32LE(40, 14);
  bitmap.writeInt32LE(width, 18);
  bitmap.writeInt32LE(height, 22);
  bitmap.writeUInt16LE(1, 26);
  bitmap.writeUInt16LE(24, 28);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.copy(bitmap, 54 + (height - 1 - y) * rowSize + x * 3, (y * width + x) * 4, (y * width + x) * 4 + 3);
  }
  return bitmap;
}

app.commandLine.appendSwitch('force-device-scale-factor', '1');
void app.whenReady().then(async () => {
  fs.mkdirSync(folder, { recursive: true });
  const window = new BrowserWindow({ show: false });
  await window.loadURL('data:text/html,<canvas></canvas>');
  for (const [name, size, svg] of pictures) {
    const encoded = await window.webContents.executeJavaScript(`new Promise((resolve) => {
      const picture = new Image();
      picture.onload = () => {
        const canvas = document.querySelector('canvas');
        canvas.width = canvas.height = ${size};
        canvas.getContext('2d').drawImage(picture, 0, 0, ${size}, ${size});
        resolve(canvas.toDataURL('image/png').split(',')[1]);
      };
      picture.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
    })`);
    fs.writeFileSync(path.join(folder, name), Buffer.from(encoded, 'base64'));
  }
  const page = new BrowserWindow({ ...SPLASH, show: false, frame: false, webPreferences: { offscreen: true } });
  await page.loadURL(`data:text/html;base64,${Buffer.from(`<!doctype html><meta charset="utf-8">${splash}`).toString('base64')}`);
  await page.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise((resolve) => setTimeout(resolve, 200)))');
  const picture = await page.webContents.capturePage();
  if (process.env.PREVIEW) fs.writeFileSync(process.env.PREVIEW, picture.toPNG());
  fs.writeFileSync(path.join(folder, 'splash.bmp'), toBitmap(picture.toBitmap(), picture.getSize()));
  app.exit(0);
});
