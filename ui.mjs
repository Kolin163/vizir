export const $ = (id) => document.getElementById(id);
const paths = {
  logo: "M3 8V5Q3 3 5 3H8M16 3H19Q21 3 21 5V8M3 16V19Q3 21 5 21H8M16 21H19Q21 21 21 19V16M7 12a5 5 0 1 0 10 0a5 5 0 1 0-10 0 M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
  settings:
    "M10 2h4l.7 2.5 2 .9 2.4-1.1 2.1 3.5-2 2 .2 2.5 2.1 1.8-2 3.8-2.6-.6-2 1.3-.6 3H10l-.9-3-2-1.3-2.6.6-2-3.8 2.1-1.8.2-2.5-2-2 2.1-3.5 2.4 1.1 2-.9zM8.5 12a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0",
  camera:
    "M2 9Q2 7 4 7H7L9 4H15L17 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18ZM8 13a4 4 0 1 0 8 0a4 4 0 1 0-8 0",
  monitor:
    "M2 6Q2 4 4 4H20Q22 4 22 6V16Q22 18 20 18H4Q2 18 2 16ZM8 21H16M12 18V21",
  arrow: "M9 6l6 6-6 6",
  help: "M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M9 9a3 3 0 1 1 4.5 2.6Q12 12 12 14M12 17v.2",
  pulse: "M1 12H6L10 3L14 21L18 12H23",
  close: "M6 6l12 12M18 6L6 18",
  sliders:
    "M3 7H8M12 7H21M3 17H13M17 17H21M8 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
  flip: "M3 10a9 9 0 0 1 16-4L21 9M21 4V9H16M21 14a9 9 0 0 1-16 4L3 15M3 20V15H8",
  qr: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4M14 20v1M21 14v.1M19 21h2",
  grid: "M3 3h18v18H3zM9 3v18M15 3v18M3 9h18M3 15h18",
  mirror: "M12 2V22M8 5L2 18H8ZM16 5L22 18H16Z",
  fit: "M2 5h20v14H2zM9 12H3L6 9M15 12H21L18 15",
  full: "M3 9V3H9M15 3H21V9M21 15V21H15M9 21H3V15",
  hide: "M3 3L21 21M2 12Q5 7 7 7M10 5Q17 4 22 12L19 16M2 12Q8 21 16 18M10 10a3 3 0 0 0 4 4",
  zoom: "M3 10a7 7 0 1 0 14 0a7 7 0 1 0-14 0M15 15L21 21M7 10H13M10 7V13",
};
for (const i of document.querySelectorAll("i"))
  i.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[i.dataset.icon] +
    '"/></svg>';
export function draw(text) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  const c = $("qr"),
    n = q.getModuleCount(),
    ctx = c.getContext("2d");
  c.width = c.height = (n + 8) * 8;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#000";
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      if (q.isDark(i, j)) ctx.fillRect((j + 4) * 8, (i + 4) * 8, 8, 8);
}
const frame = document.createElement("canvas"),
  ctx = frame.getContext("2d", { willReadFrequently: true });
export function readQR() {
  const v = $("scan");
  const w = v.videoWidth,
    h = v.videoHeight;
  if (!w || !h || v.readyState < 2) return;
  // Preserve the vertical field of view. A front camera sits above its display.
  const ratio = Math.min(1, 1080 / Math.min(w, h), 1920 / Math.max(w, h));
  const width = Math.round(w * ratio),
    height = Math.round(h * ratio);
  if (frame.width !== width || frame.height !== height) {
    frame.width = width;
    frame.height = height;
  }
  ctx.drawImage(v, 0, 0, width, height);
  const qr = jsQR(ctx.getImageData(0, 0, width, height).data, width, height, {
    inversionAttempts: "dontInvert",
  });
  if (qr?.binaryData?.[0] !== 81 || qr.binaryData[1] !== 50) return;
  return "V2." + btoa(String.fromCharCode(...qr.binaryData.slice(2)));
}
