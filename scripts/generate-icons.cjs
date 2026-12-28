const { app, BrowserWindow } = require('electron');
const { copyFile, mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

function bitmapIcon(size, pixels) {
  const rowMaskBytes = Math.ceil(size / 32) * 4;
  const bitmap = Buffer.alloc(40 + size * size * 4 + rowMaskBytes * size);
  bitmap.writeUInt32LE(40, 0);
  bitmap.writeInt32LE(size, 4);
  bitmap.writeInt32LE(size * 2, 8);
  bitmap.writeUInt16LE(1, 12);
  bitmap.writeUInt16LE(32, 14);

  for (let y = 0; y < size; y++) {
    const bottomUp = size - y - 1;
    for (let x = 0; x < size; x++) {
      const source = (y * size + x) * 4;
      const target = 40 + (bottomUp * size + x) * 4;
      bitmap[target] = pixels[source + 2];
      bitmap[target + 1] = pixels[source + 1];
      bitmap[target + 2] = pixels[source];
      bitmap[target + 3] = pixels[source + 3];
      if (pixels[source + 3] === 0) {
        const mask = 40 + size * size * 4 + bottomUp * rowMaskBytes + (x >> 3);
        bitmap[mask] |= 0x80 >> (x % 8);
      }
    }
  }
  return bitmap;
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const output = path.join(root, 'host', 'build');
  const source = await readFile(path.join(root, 'host/assets/reflex.svg'), 'utf8');
  const renderer = new BrowserWindow({ show: false });
  await renderer.loadURL('data:text/html,<meta charset=utf-8>');

  await mkdir(path.join(output, 'icons'), { recursive: true });
  const icoImages = new Map();
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const svg = source.replace('width="256" height="256"', `width="${size}" height="${size}"`);
    const uri = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
    const rendered = await renderer.webContents.executeJavaScript(`(async () => {
      const icon = new Image();
      icon.src = ${JSON.stringify(uri)};
      await icon.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = ${size};
      const context = canvas.getContext('2d');
      context.drawImage(icon, 0, 0);
      return {
        png: canvas.toDataURL('image/png').split(',')[1],
        pixels: ${size} < 256 ? Array.from(context.getImageData(0, 0, ${size}, ${size}).data) : null
      };
    })()`);
    const png = Buffer.from(rendered.png, 'base64');
    if (rendered.pixels) icoImages.set(size, bitmapIcon(size, rendered.pixels));
    else if (size === 256) icoImages.set(size, png);
    await writeFile(path.join(output, 'icons', `${size}x${size}.png`), png);
    if (size === 32 || size === 256) {
      await copyFile(path.join(output, 'icons', `${size}x${size}.png`), path.join(root, 'host/assets', `app-icon-${size}.png`));
    }
  }

  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const directory = Buffer.alloc(6 + icoSizes.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(icoSizes.length, 4);
  const images = [];
  let offset = directory.length;
  for (const [index, size] of icoSizes.entries()) {
    const data = icoImages.get(size);
    const entry = 6 + index * 16;
    directory.writeUInt8(size === 256 ? 0 : size, entry);
    directory.writeUInt8(size === 256 ? 0 : size, entry + 1);
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(data.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    images.push(data);
    offset += data.length;
  }

  await writeFile(path.join(output, 'icon.ico'), Buffer.concat([directory, ...images]));
  renderer.destroy();
  console.log(`Generated ${icoSizes.length} Windows icon sizes and 8 Linux PNG sizes.`);
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
