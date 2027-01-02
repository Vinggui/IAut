type Context = CanvasRenderingContext2D;
type Points = [x: number, y: number][];

const around = Math.PI * 2;

function sky(c: Context, ...colors: string[]): void {
  const gradient = c.createLinearGradient(0, 0, 0, 288);
  colors.forEach((color, i) => gradient.addColorStop(i / Math.max(1, colors.length - 1), color));
  c.fillStyle = gradient;
  c.fillRect(0, 0, 512, 288);
}
function rect(c: Context, color: string, x: number, y: number, width: number, height: number): void {
  c.fillStyle = color;
  c.fillRect(x, y, width, height);
}
function shape(c: Context, color: string, points: Points): void {
  c.fillStyle = color;
  c.beginPath();
  for (const [x, y] of points) c.lineTo(x, y);
  c.fill();
}
function oval(c: Context, color: string, x: number, y: number, width: number, height = width, turn = 0): void {
  c.fillStyle = color;
  c.beginPath();
  c.ellipse(x, y, width, height, turn, 0, around);
  c.fill();
}
function line(c: Context, color: string, width: number, points: Points): void {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = c.lineJoin = 'round';
  c.beginPath();
  for (const [x, y] of points) c.lineTo(x, y);
  c.stroke();
}
function cloud(c: Context, x: number, y: number, size: number, color = '#ffffff'): void {
  for (const [dx, dy, r] of [[-0.9, 0.1, 0.5], [-0.2, -0.25, 0.75], [0.6, 0, 0.6]]) oval(c, color, x + dx * size, y + dy * size, r * size);
  rect(c, color, x - size * 0.9, y + size * 0.1, size * 1.5, size * 0.5);
}
function pine(c: Context, x: number, y: number, size: number, color: string): void {
  for (const [up, wide] of [[0, 0.3], [0.28, 0.24], [0.55, 0.17]]) shape(c, color, [[x - size * wide, y - size * up], [x, y - size * (up + 0.45)], [x + size * wide, y - size * up]]);
}

/** The same sprinkle of points every time, from 0 to 1. */
const scattered = (i: number) => Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;

/** The sun sets behind mountains and a lake. */
function sunset(c: Context): void {
  sky(c, '#3b4fa0', '#c9688e', '#ffc65c', '#ffc65c');
  oval(c, '#fff3b8', 330, 132, 34);
  shape(c, '#7a4f8f', [[0, 150], [70, 92], [130, 140], [205, 70], [290, 160], [370, 118], [440, 156], [512, 104], [512, 200], [0, 200]]);
  shape(c, '#f7e4ea', [[184, 90], [205, 70], [227, 93], [212, 88], [203, 98]]);
  shape(c, '#3f3566', [[0, 176], [90, 140], [180, 186], [300, 166], [400, 190], [512, 158], [512, 206], [0, 206]]);
  rect(c, '#2c7c9c', 0, 200, 512, 88);
  for (let i = 0; i < 6; i++) rect(c, '#ffd98a', 284 + i * 7, 208 + i * 13, 92 - i * 14, 5);
  shape(c, '#1d4a3a', [[0, 236], [90, 250], [190, 288], [0, 288]]);
  for (const [x, y, size] of [[34, 246, 92], [82, 262, 70], [472, 290, 104]]) pine(c, x, y, size, '#143a30');
}

/** A player shoots at the goal. */
function football(c: Context): void {
  rect(c, '#35506b', 0, 0, 512, 110);
  const crowd = ['#e8574a', '#f4d35e', '#f5f1e6', '#4aa3df', '#d9895b'];
  for (let row = 0; row < 5; row++) for (let i = 0; i < 27; i++) oval(c, crowd[(i * 7 + row * 3) % 5], i * 20 + row % 2 * 10, 14 + row * 19, 7);
  for (let i = 0; i < 8; i++) rect(c, i % 2 ? '#3f9d4b' : '#4bb058', i * 64, 104, 64, 184);
  rect(c, '#ffffff', 0, 104, 512, 5);
  line(c, '#ffffff', 5, [[300, 106], [250, 236], [512, 236]]);
  for (let i = 0; i <= 8; i++) line(c, '#dce6e8', 1.5, [[350 + i * 16, 62], [350 + i * 16, 168]]);
  for (let i = 0; i <= 6; i++) line(c, '#dce6e8', 1.5, [[350, 62 + i * 17], [478, 62 + i * 17]]);
  line(c, '#ffffff', 8, [[350, 168], [350, 60], [478, 60], [478, 168]]);
  // The player.
  line(c, '#8a5a3c', 15, [[120, 190], [98, 216], [74, 240]]);
  line(c, '#8a5a3c', 15, [[132, 190], [160, 208], [188, 226]]);
  line(c, '#ffffff', 16, [[88, 227], [74, 240]]);
  line(c, '#ffffff', 16, [[174, 217], [188, 226]]);
  line(c, '#8a5a3c', 12, [[112, 128], [80, 150], [70, 128]]);
  line(c, '#8a5a3c', 12, [[140, 128], [172, 140], [190, 122]]);
  line(c, '#e23f3a', 42, [[126, 134], [124, 162]]);
  line(c, '#f5f1e6', 30, [[116, 184], [136, 184]]);
  oval(c, '#8a5a3c', 132, 92, 20);
  oval(c, '#2a1c16', 129, 80, 19, 12);
  oval(c, '#ffffff', 250, 190, 18);
  oval(c, '#22282c', 250, 190, 6.5);
  for (let i = 0; i < 5; i++) oval(c, '#22282c', 250 + Math.cos(i * around / 5) * 15, 190 + Math.sin(i * around / 5) * 15, 3.5);
}

/** Fish swim over a coral reef. */
function reef(c: Context): void {
  sky(c, '#3cc3d9', '#1787b8', '#0c4a86');
  for (const x of [60, 200, 340]) shape(c, 'rgba(255, 255, 255, 0.13)', [[x, 0], [x + 50, 0], [x + 150, 288], [x + 30, 288]]);
  shape(c, '#e3c98d', [[0, 250], [130, 238], [280, 256], [400, 240], [512, 252], [512, 288], [0, 288]]);
  const fish = (x: number, y: number, size: number, body: string, stripe: string) => {
    shape(c, stripe, [[x + size * 0.8, y], [x + size * 1.6, y - size * 0.55], [x + size * 1.45, y], [x + size * 1.6, y + size * 0.55]]);
    shape(c, stripe, [[x - size * 0.3, y - size * 0.5], [x + size * 0.1, y - size], [x + size * 0.5, y - size * 0.4]]);
    oval(c, body, x, y, size, size * 0.6);
    line(c, stripe, size * 0.2, [[x - size * 0.2, y - size * 0.45], [x - size * 0.2, y + size * 0.45]]);
    line(c, stripe, size * 0.16, [[x + size * 0.35, y - size * 0.38], [x + size * 0.35, y + size * 0.38]]);
    oval(c, '#ffffff', x - size * 0.6, y - size * 0.12, size * 0.16);
    oval(c, '#16242c', x - size * 0.64, y - size * 0.12, size * 0.08);
  };
  fish(170, 120, 62, '#ff8a2b', '#fff6e4');
  fish(360, 76, 34, '#ffd83d', '#2b57c4');
  fish(420, 168, 40, '#ef5d8f', '#ffd3e0');
  for (const [x, size, color] of [[50, 1, '#e8476a'], [300, 0.8, '#c65bd0'], [470, 1.1, '#ff7a4d']] as const) {
    line(c, color, 13 * size, [[x, 268], [x, 200]]);
    line(c, color, 11 * size, [[x, 236], [x - 26 * size, 216], [x - 28 * size, 188]]);
    line(c, color, 11 * size, [[x, 226], [x + 24 * size, 208], [x + 26 * size, 176]]);
  }
  for (const x of [108, 128, 384]) line(c, '#2fa36b', 8, [[x, 266], [x + 10, 236], [x - 4, 208], [x + 8, 180]]);
  c.strokeStyle = '#d8f6ff';
  c.lineWidth = 3;
  for (const [x, y, r] of [[92, 96, 9], [78, 66, 6], [98, 40, 11], [268, 150, 6]]) {
    c.beginPath();
    c.arc(x, y, r, 0, around);
    c.stroke();
  }
}

/** A rocket flies past a planet with a ring. */
function space(c: Context): void {
  sky(c, '#0d0b2b', '#2a1a5e', '#4b2677');
  for (let i = 0; i < 70; i++) oval(c, i % 5 ? '#ffffff' : '#ffe08a', scattered(i) * 512, scattered(i + 100) * 288, 1 + i % 3);
  // The planet hides the far half of its ring.
  const ring = (until: number) => {
    c.strokeStyle = '#f7dfb5';
    c.lineWidth = 11;
    c.beginPath();
    c.ellipse(372, 108, 116, 26, -0.3, 0, until);
    c.stroke();
  };
  ring(around);
  oval(c, '#f2a65a', 372, 108, 66);
  c.save();
  c.beginPath();
  c.arc(372, 108, 66, 0, around);
  c.clip();
  for (const [y, color] of [[64, '#ffc98a'], [100, '#d9773f'], [136, '#ffc98a']] as const) rect(c, color, 300, y, 150, 13);
  c.restore();
  ring(Math.PI);
  oval(c, '#9aa3b8', 60, 264, 90, 60);
  for (const [x, y, r] of [[40, 232, 12], [92, 244, 9], [60, 266, 15]]) oval(c, '#7c859c', x, y, r, r * 0.7);
  c.save();
  c.translate(176, 148);
  c.rotate(0.85);
  shape(c, '#ffb02e', [[-20, 56], [0, 122], [20, 56]]);
  shape(c, '#fff0a0', [[-10, 56], [0, 92], [10, 56]]);
  shape(c, '#e0453e', [[-24, 16], [-50, 62], [-20, 54]]);
  shape(c, '#e0453e', [[24, 16], [50, 62], [20, 54]]);
  oval(c, '#f3f4f7', 0, 0, 28, 66);
  c.beginPath();
  c.rect(-40, -80, 80, 44);
  c.clip();
  oval(c, '#e0453e', 0, 0, 28, 66);
  c.restore();
  oval(c, '#35506b', 183, 142, 14);
  oval(c, '#8fd8f2', 183, 142, 9);
}

/** A big city at night, with its lights in the water. */
function city(c: Context): void {
  sky(c, '#101a45', '#3a2b6e', '#a0457d');
  oval(c, '#fdf3cf', 420, 52, 28);
  oval(c, '#1d2050', 408, 46, 25);
  for (let i = 0; i < 24; i++) oval(c, '#ffffff', scattered(i) * 390, scattered(i + 100) * 90, 1.5);
  const towers = (color: string, lights: string, heights: number[], width: number) => heights.forEach((height, i) => {
    rect(c, color, i * width, 220 - height, width - 4, height);
    for (let y = 228 - height; y < 208; y += 15) for (let x = 7; x < width - 12; x += 13) if ((i * 5 + y + x * 3) % 7 > 2) rect(c, lights, i * width + x, y, 6, 8);
  });
  towers('#2b2f6b', '#8c86c9', [92, 130, 104, 150, 118, 88, 136, 100, 124], 58);
  towers('#151a3d', '#ffd566', [70, 120, 84, 168, 96, 60, 140], 74);
  line(c, '#151a3d', 5, [[257, 54], [257, 22]]);
  oval(c, '#ff5a5a', 257, 21, 5);
  rect(c, '#12285a', 0, 218, 512, 70);
  for (let i = 0; i < 20; i++) rect(c, i % 3 ? '#ffd566' : '#ff8fb0', i * 67 % 500, 228 + i * 29 % 54, 20 + i % 4 * 7, 3);
}

/** A sports car on a road through the desert. */
function racing(c: Context): void {
  sky(c, '#4db7e8', '#bfe8f5', '#ffe9bd');
  oval(c, '#ffe169', 86, 56, 28);
  shape(c, '#c9673d', [[0, 172], [0, 112], [66, 112], [82, 150], [150, 150], [164, 84], [256, 84], [274, 156], [380, 156], [396, 122], [474, 122], [490, 152], [512, 152], [512, 172]]);
  rect(c, '#e9b36a', 0, 166, 512, 122);
  for (const [x, y] of [[36, 190], [452, 186]]) {
    line(c, '#3c8f58', 15, [[x, y], [x, y - 62]]);
    line(c, '#3c8f58', 10, [[x, y - 24], [x + 22, y - 24], [x + 22, y - 46]]);
    line(c, '#3c8f58', 10, [[x, y - 16], [x - 20, y - 16], [x - 20, y - 36]]);
  }
  rect(c, '#4a4f58', 0, 202, 512, 66);
  for (let x = 10; x < 512; x += 84) rect(c, '#ffffff', x, 232, 46, 6);
  for (const [x, y, width] of [[20, 192, 80], [4, 214, 92], [32, 236, 62]]) line(c, '#ffffff', 4, [[x, y], [x + width, y]]);
  oval(c, 'rgba(0, 0, 0, 0.35)', 268, 251, 142, 9);
  shape(c, '#b81f2d', [[120, 178], [152, 178], [152, 198], [134, 198]]);
  shape(c, '#b81f2d', [[116, 168], [166, 168], [166, 178], [116, 178]]);
  shape(c, '#e62e3c', [[134, 244], [134, 198], [196, 190], [228, 156], [296, 156], [338, 192], [392, 204], [408, 224], [408, 244]]);
  shape(c, '#23333f', [[210, 190], [236, 164], [258, 164], [258, 190]]);
  shape(c, '#23333f', [[266, 190], [266, 164], [292, 164], [324, 190]]);
  shape(c, '#ffffff', [[140, 212], [386, 212], [392, 220], [140, 220]]);
  oval(c, '#fff3b0', 394, 214, 9, 6);
  for (const x of [190, 352]) {
    oval(c, '#1d2126', x, 240, 27);
    oval(c, '#c9d0d6', x, 240, 14);
    oval(c, '#5c646c', x, 240, 5);
  }
}

/** A cartoon cat with a ball of wool. */
function cat(c: Context): void {
  rect(c, '#ffd35c', 0, 0, 512, 288);
  for (let i = 0; i < 12; i++) {
    const angle = i * around / 12;
    shape(c, '#ffc02e', [[236, 150], [236 + Math.cos(angle) * 420, 150 + Math.sin(angle) * 420], [236 + Math.cos(angle + 0.26) * 420, 150 + Math.sin(angle + 0.26) * 420]]);
  }
  rect(c, '#4f9d8f', 0, 244, 512, 44);
  line(c, '#e9772e', 25, [[290, 244], [356, 236], [368, 192], [340, 168]]);
  oval(c, '#f58a3c', 236, 242, 74, 58);
  for (const side of [-1, 1]) {
    const x = (dx: number) => 236 + side * dx;
    shape(c, '#f58a3c', [[x(26), 82], [x(78), 26], [x(84), 116]]);
    shape(c, '#ffc0b0', [[x(44), 78], [x(70), 48], [x(72), 96]]);
  }
  oval(c, '#f58a3c', 236, 126, 88, 72);
  for (const dx of [-20, 0, 20]) line(c, '#c9591b', 8, [[236 + dx, 60], [236 + dx * 0.8, 84]]);
  oval(c, '#fff3e2', 236, 156, 42, 29);
  for (const side of [-1, 1]) {
    oval(c, '#ffffff', 236 + side * 38, 118, 22, 25);
    oval(c, '#2b7a4b', 242 + side * 38, 122, 13, 16);
    oval(c, '#14231c', 243 + side * 38, 123, 6, 12);
    oval(c, '#ffffff', 247 + side * 38, 116, 4);
    for (const dy of [-8, 6]) line(c, '#8a4a22', 3, [[236 + side * 44, 156 + dy / 2], [236 + side * 102, 152 + dy * 2]]);
  }
  shape(c, '#e4607a', [[226, 142], [246, 142], [236, 153]]);
  line(c, '#8a4a22', 4, [[218, 164], [228, 168], [236, 155], [244, 168], [254, 164]]);
  for (const x of [198, 274]) oval(c, '#fff3e2', x, 264, 25, 16);
  oval(c, '#d6457c', 430, 230, 42);
  c.strokeStyle = '#f48fb4';
  c.lineWidth = 4;
  for (const [turn, high] of [[0.5, 14], [0.5, 29], [-0.7, 14], [-0.7, 29]]) {
    c.beginPath();
    c.ellipse(430, 230, 40, high, turn, 0, around);
    c.stroke();
  }
  line(c, '#d6457c', 5, [[400, 260], [360, 274], [310, 268]]);
}

/** Hot-air balloons over green hills. */
function balloons(c: Context): void {
  sky(c, '#58b7ec', '#b9e6f7', '#fdf1d4');
  cloud(c, 90, 66, 30);
  cloud(c, 420, 150, 26);
  cloud(c, 270, 40, 20);
  shape(c, '#8cc47a', [[0, 214], [110, 176], [230, 216], [370, 170], [512, 212], [512, 288], [0, 288]]);
  shape(c, '#5aa35b', [[0, 250], [160, 220], [300, 256], [440, 222], [512, 240], [512, 288], [0, 288]]);
  for (const [x, size] of [[40, 38], [70, 30], [470, 42], [330, 28]]) pine(c, x, 262, size, '#35764a');
  const balloon = (x: number, y: number, size: number, colors: string[]) => {
    for (const side of [-1, 1]) line(c, '#7a5b3d', size * 0.035, [[x + side * size * 0.45, y + size * 0.8], [x + side * size * 0.18, y + size * 1.5]]);
    shape(c, colors[0], [[x - size * 0.88, y + size * 0.45], [x - size * 0.25, y + size * 1.25], [x + size * 0.25, y + size * 1.25], [x + size * 0.88, y + size * 0.45]]);
    oval(c, colors[0], x, y, size);
    shape(c, colors[1], [[x - size * 0.55, y + size * 0.45], [x - size * 0.15, y + size * 1.25], [x + size * 0.15, y + size * 1.25], [x + size * 0.55, y + size * 0.45]]);
    oval(c, colors[1], x, y, size * 0.64, size);
    shape(c, colors[2], [[x - size * 0.2, y + size * 0.45], [x - size * 0.06, y + size * 1.25], [x + size * 0.06, y + size * 1.25], [x + size * 0.2, y + size * 0.45]]);
    oval(c, colors[2], x, y, size * 0.25, size);
    rect(c, '#9a6637', x - size * 0.22, y + size * 1.48, size * 0.44, size * 0.3);
  };
  balloon(180, 92, 62, ['#e84a4a', '#ffd24a', '#ffffff']);
  balloon(372, 76, 40, ['#3f63c9', '#63c7d8', '#f5f1e6']);
  balloon(470, 62, 22, ['#8c4ac2', '#f08bc0', '#ffd24a']);
}

/** A beach with a palm tree. */
function beach(c: Context): void {
  sky(c, '#2ea8e5', '#a5e3f5', '#a5e3f5');
  oval(c, '#fff2a0', 410, 60, 32);
  cloud(c, 270, 56, 24);
  rect(c, '#1c93bf', 0, 146, 512, 90);
  rect(c, '#3cc4cf', 0, 184, 512, 50);
  shape(c, '#ffffff', [[306, 150], [306, 92], [352, 150]]);
  shape(c, '#ff7a5c', [[300, 150], [300, 102], [268, 150]]);
  shape(c, '#7a4a2c', [[262, 154], [360, 154], [344, 170], [278, 170]]);
  for (const [x, y] of [[40, 166], [196, 196], [420, 176], [460, 204]]) line(c, '#d9f7f7', 4, [[x, y], [x + 34, y]]);
  shape(c, '#fff6dc', [[0, 222], [140, 230], [320, 214], [512, 234], [512, 288], [0, 288]]);
  shape(c, '#f5d592', [[0, 232], [140, 239], [320, 224], [512, 244], [512, 288], [0, 288]]);
  line(c, '#9a6a3c', 17, [[92, 262], [98, 210], [114, 150], [140, 92]]);
  for (const [dx, dy] of [[-92, 14], [-70, -34], [-8, -58], [66, -36], [92, 12], [-56, 48], [62, 50]]) {
    shape(c, dx % 4 ? '#2f9e57' : '#237d45', [[140, 92], [140 + dx * 0.5 - dy * 0.16, 92 + dy * 0.5 - 17], [140 + dx, 92 + dy + 14], [140 + dx * 0.5, 92 + dy * 0.5 + 9]]);
  }
  for (const [x, y] of [[132, 100], [148, 104]]) oval(c, '#6b4425', x, y, 9);
  line(c, '#f5f1e6', 6, [[396, 270], [384, 186]]);
  c.save();
  c.translate(384, 192);
  c.rotate(-0.14);
  for (const [width, color] of [[68, '#ea4f5e'], [43, '#ffffff'], [16, '#ea4f5e']] as const) {
    c.fillStyle = color;
    c.beginPath();
    c.ellipse(0, 0, width, 50, 0, Math.PI, around);
    c.fill();
  }
  c.restore();
  shape(c, '#4a7fd6', [[412, 262], [486, 254], [500, 270], [422, 279]]);
}

/** The weather forecast, with a map and the coming days. */
function weather(c: Context): void {
  sky(c, '#1b4f9c', '#2f7dd0');
  shape(c, '#5fb36a', [[40, 72], [96, 40], [164, 54], [230, 38], [286, 70], [276, 118], [300, 160], [248, 186], [212, 176], [176, 206], [128, 184], [84, 192], [48, 148], [62, 110]]);
  for (const border of [[[130, 48], [140, 110], [84, 192]], [[140, 110], [212, 116], [212, 176]], [[212, 116], [286, 92]]] as Points[]) line(c, '#9ad49c', 3, border);
  oval(c, '#ffd23f', 98, 92, 17);
  for (let i = 0; i < 8; i++) {
    const x = Math.cos(i * around / 8), y = Math.sin(i * around / 8);
    line(c, '#ffd23f', 4, [[98 + x * 22, 92 + y * 22], [98 + x * 29, 92 + y * 29]]);
  }
  cloud(c, 224, 82, 20);
  cloud(c, 178, 144, 20, '#dfe7ee');
  for (const x of [162, 176, 190]) line(c, '#bfe6ff', 4, [[x, 162], [x - 5, 174]]);
  // The presenter points at the map.
  line(c, '#e6ae8a', 12, [[372, 138], [334, 126], [304, 110]]);
  shape(c, '#8c2f5b', [[362, 220], [364, 126], [388, 114], [432, 114], [456, 126], [460, 220]]);
  line(c, '#8c2f5b', 18, [[372, 132], [346, 126]]);
  shape(c, '#ffffff', [[396, 112], [424, 112], [410, 142]]);
  oval(c, '#3b2418', 410, 78, 33, 36);
  oval(c, '#e6ae8a', 410, 84, 24, 29);
  shape(c, '#3b2418', [[384, 76], [390, 52], [430, 50], [436, 76], [414, 62]]);
  for (const x of [401, 419]) oval(c, '#33241c', x, 83, 3);
  line(c, '#a8403f', 3.5, [[401, 97], [410, 101], [419, 97]]);
  rect(c, '#123a78', 0, 216, 512, 72);
  for (let i = 0; i < 5; i++) {
    const x = 54 + i * 101;
    rect(c, '#2a62b4', x - 44, 224, 88, 56);
    if (i % 3 !== 2) oval(c, '#ffd23f', x - (i % 3 ? 10 : 0), 246, 15);
    if (i % 3) cloud(c, x + 2, 250, 14);
    if (i % 3 === 2) for (const dx of [-10, 2, 14]) line(c, '#8fd3ff', 3.5, [[x + dx, 264], [x + dx - 4, 272]]);
  }
}

/** A cabin in the snow under northern lights. */
function winter(c: Context): void {
  sky(c, '#0c1c40', '#1d4268', '#3d7590');
  for (let i = 0; i < 30; i++) oval(c, '#ffffff', scattered(i) * 512, scattered(i + 100) * 120, 1.5);
  for (const [y, color] of [[30, 'rgba(90, 240, 170, 0.45)'], [56, 'rgba(120, 220, 230, 0.35)']] as const) {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, y + 40);
    c.bezierCurveTo(140, y - 50, 260, y + 90, 512, y - 20);
    c.lineTo(512, y + 30);
    c.bezierCurveTo(280, y + 130, 150, y + 10, 0, y + 82);
    c.fill();
  }
  shape(c, '#aecbe0', [[0, 190], [96, 118], [170, 176], [280, 104], [380, 178], [450, 132], [512, 170], [512, 230], [0, 230]]);
  shape(c, '#f4f9fd', [[0, 218], [150, 196], [330, 212], [512, 192], [512, 288], [0, 288]]);
  for (const [x, y, size] of [[46, 240, 116], [104, 228, 84], [438, 232, 112], [488, 252, 128]]) {
    pine(c, x, y, size, '#1f5a50');
    shape(c, '#ffffff', [[x - size * 0.07, y - size * 0.82], [x, y - size], [x + size * 0.07, y - size * 0.82]]);
  }
  rect(c, '#6d4630', 322, 128, 20, 44);
  rect(c, '#8c5a3a', 206, 176, 152, 76);
  for (let y = 190; y < 250; y += 15) line(c, '#6d4630', 2.5, [[208, y], [356, y]]);
  shape(c, '#ffffff', [[184, 184], [282, 116], [380, 184], [366, 192], [282, 138], [198, 192]]);
  shape(c, '#8c5a3a', [[206, 186], [282, 138], [358, 186]]);
  rect(c, '#55321f', 264, 200, 36, 52);
  for (const x of [220, 312]) {
    rect(c, '#ffd765', x, 200, 32, 26);
    line(c, '#55321f', 3, [[x + 16, 200], [x + 16, 226]]);
    line(c, '#55321f', 3, [[x, 213], [x + 32, 213]]);
  }
  for (const [x, y, r] of [[336, 108, 9], [346, 88, 12], [338, 62, 15]]) oval(c, 'rgba(230, 240, 248, 0.6)', x, y, r);
  shape(c, '#ffe9a8', [[264, 254], [300, 254], [326, 288], [240, 288]]);
  for (const [y, r] of [[250, 21], [222, 15]]) oval(c, '#ffffff', 152, y, r);
  for (const x of [147, 157]) oval(c, '#22303a', x, 219, 2);
  shape(c, '#f08030', [[152, 223], [172, 226], [152, 228]]);
  for (let i = 0; i < 40; i++) oval(c, '#ffffff', scattered(i + 200) * 512, scattered(i + 300) * 288, 1.5 + i % 3);
}

/** What can be on television, each drawn on a canvas of 512 by 288. */
export const televisionPictures: readonly ((context: Context) => void)[] = [sunset, football, reef, space, city, racing, cat, balloons, beach, weather, winter];
