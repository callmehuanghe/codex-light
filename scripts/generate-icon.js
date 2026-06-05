const fs = require('fs');
const path = require('path');
const { app, nativeImage } = require('electron');

const root = path.join(__dirname, '..');
const buildDir = path.join(root, 'build');
const iconsetDir = path.join(buildDir, 'icon.iconset');
const sourcePng = path.join(buildDir, 'icon-source.png');
const outputs = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024]
];

app.whenReady().then(() => {
  fs.mkdirSync(iconsetDir, { recursive: true });

  const source = nativeImage.createFromPath(sourcePng);
  if (source.isEmpty()) {
    throw new Error('Failed to read icon source PNG');
  }

  outputs.forEach(([name, size]) => {
    const resized = source.resize({ width: size, height: size, quality: 'best' });
    const canvas = nativeImage.createEmpty();
    canvas.addRepresentation({
      scaleFactor: 1,
      width: size,
      height: size,
      buffer: resized.toPNG()
    });
    fs.writeFileSync(path.join(iconsetDir, name), canvas.toPNG());
  });

  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
