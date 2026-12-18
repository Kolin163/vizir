const { chromium } = require("playwright"),
  http = require("http"),
  fs = require("fs"),
  path = require("path");
const root = path.resolve(__dirname, "..");
async function runTest(run) {
  const server = http
    .createServer((req, res) => {
      let file =
        req.url
          .split("?")[0]
          .slice(1)
          .replace(/^vizir\//, "") || "index.html";
      if (
        !/^(?:(icons|vendor)\/)?[a-zA-Z0-9._-]+$/.test(file) ||
        file.includes("..") ||
        !fs.existsSync(path.join(root, file)) ||
        !fs.statSync(path.join(root, file)).isFile()
      ) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader(
        "Content-Type",
        {
          js: "text/javascript",
          mjs: "text/javascript",
          html: "text/html",
          css: "text/css",
          svg: "image/svg+xml",
          webmanifest: "application/manifest+json",
          png: "image/png",
        }[file.split(".").pop()] || "text/plain",
      );
      res.end(fs.readFileSync(path.join(root, file)));
    })
    .listen(0, "127.0.0.1");
  let b;
  try {
    b = await chromium.launch({
      ...(process.argv.includes("--chrome") ? { channel: "chrome" } : {}),
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    });
    async function page(w = 375, h = 812) {
      const ctx = await b.newContext({
        permissions: ["camera"],
        viewport: { width: w, height: h },
        isMobile: true,
        hasTouch: true,
      });
      const p = await ctx.newPage();
      p.on("console", (m) => console.log(m.text().slice(0, 400)));
      p.on("pageerror", (m) => console.error(m));
      p.setDefaultTimeout(9000);
      await p.goto("http://127.0.0.1:" + server.address().port + "/vizir/");
      return p;
    }
    await run(page);
  } finally {
    await b?.close();
    server.close();
  }
}

const assert = require("node:assert/strict");
runTest(async (page) => {
  const a = await page();
  await a.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await a.context().setOffline(true);
  await a.reload();
  await a.waitForFunction(() => document.querySelector(".brand svg"));
  console.log(
    "offline",
    await a.evaluate(() => document.querySelector(".hero").naturalWidth),
  );
  await a.context().setOffline(false);
  for (const [width, height] of [
    [375, 812],
    [812, 375],
    [414, 896],
    [896, 414],
    [1280, 800],
  ]) {
    await a.setViewportSize({ width, height });
    assert.equal(await a.evaluate(() => document.body.scrollWidth), width);
  }
  await a.setViewportSize({ width: 375, height: 812 });
  await a.evaluate(async () => {
    const frame = document.createElement("iframe");
    frame.style.cssText =
      "position:fixed;inset:0;width:375px;height:812px;border:0;z-index:999";
    frame.src = location.href;
    await new Promise((resolve) => {
      frame.onload = () => resolve();
      document.body.append(frame);
    });
    window.frame = frame;
    // On a single Mac, stopping the shared virtual camera can mute the
    // photographer. Give the monitor its own independent synthetic source.
    const mock = frame.contentDocument.createElement("canvas");
    mock.width = mock.height = 320;
    const src = mock.captureStream(10);
    frame.contentWindow.navigator.mediaDevices.getUserMedia = async () => src;
    const pump = setInterval(() => {
      if (!src.active) clearInterval(pump);
      else mock.getContext("2d").fillRect(0, 0, 320, 320);
    }, 100);
    frame.style.visibility = "hidden";
  });
  if (process.argv.includes("--masked") || process.argv.includes("--hidden")) {
    // Focused Safari simulation. Release both sets of genuine ICE candidates
    // together to isolate the stats check from same-machine UDP timing.
    await a.evaluate((both) => {
      for (const win of [window, frame.contentWindow]) {
        const proto = win.RTCPeerConnection.prototype;
        const remote = proto.setRemoteDescription,
          get = proto.getStats;
        proto.getStats = async function () {
          const stats = new Map(await get.call(this));
          for (const [key, record] of stats)
            if (
              record.type === "remote-candidate" ||
              (both && record.type === "local-candidate")
            )
              stats.set(key, {
                ...record,
                address: both ? undefined : "peer.local",
                ip: undefined,
              });
          return stats;
        };
        win.RTCIceTransport.prototype.getSelectedCandidatePair = () => null;
        proto.setRemoteDescription = async function (d) {
          if (d.sdp.includes("m=video")) return remote.call(this, d);
          const lines = d.sdp.split("\r\n");
          const candidates = lines.filter((l) => l.startsWith("a=candidate:"));
          await remote.call(this, {
            ...d,
            sdp: lines
              .filter(
                (l) =>
                  !l.startsWith("a=candidate:") && l !== "a=end-of-candidates",
              )
              .join("\r\n"),
          });
          win.pending = async () => {
            for (const c of candidates)
              await this.addIceCandidate({
                candidate: c.slice(2),
                sdpMLineIndex: 0,
              });
          };
          if (win === window) {
            await win.pending();
            await frame.contentWindow.pending();
          }
        };
      }
    }, process.argv.includes("--hidden"));
  }
  const b = a.frames()[1];
  b.click = (sel) => b.evaluate((s) => document.querySelector(s).click(), sel);
  await a.click("#camera");
  if (await a.isVisible("#webcam")) await a.click("#webcam");
  await a.waitForFunction(() => document.querySelector("#view").videoWidth);
  await a.click("#snap");
  await a.waitForFunction(() => document.querySelector("#still").naturalWidth);
  console.log("photo", await a.textContent("#dimensions"));
  await a.click("#dismiss");
  await a.click("#start");
  await a.waitForSelector("#qr");
  console.log(
    "Размер QR запроса",
    await a.evaluate(
      () => atob(document.querySelector("#outCode").value.slice(3)).length + 2,
    ),
  );

  async function scan(receiver, reverse) {
    await receiver.waitForFunction(
      () => document.querySelector("#scan").readyState >= 2,
    );
    await a.evaluate((reverse) => {
      const input = (reverse ? document : frame.contentDocument).querySelector(
        "#scan",
      );
      const src = (reverse ? frame.contentDocument : document).querySelector(
        "#qr",
      );
      // The scanner sees the rendered QR through a synthetic stream.
      const buf = document.createElement("canvas");
      buf.width = 750;
      buf.height = 1130;
      input.srcObject = buf.captureStream(12);
      const timer = setInterval(() => {
        if (!input.srcObject) {
          clearInterval(timer);
          return;
        }
        const g = buf.getContext("2d");
        g.fillStyle = "#141414";
        g.fillRect(0, 0, 750, 1130);
        g.drawImage(src, 210, 620, 330, 330);
      }, 80);
    }, reverse);
    await receiver.waitForFunction(
      () => /^\d{5}$/.test(document.querySelector("#compare").textContent),
      null,
      { timeout: 16000 },
    );
    console.log("QR считан", reverse ? "камерой" : "монитором");
  }
  await a.evaluate(() => (frame.style.visibility = "visible"));
  await b.click("#monitor");
  await scan(b, false);
  await b.waitForSelector("#qr");
  await a.evaluate(() => (frame.style.visibility = "hidden"));
  await scan(a, true);
  assert.equal(
    await a.textContent("#compare"),
    await b.textContent("#compare"),
  );
  assert.equal(
    await b.evaluate(() => document.querySelector("#view").videoWidth),
    0,
  );
  await a.click("#action");
  await b
    .waitForSelector("#state.active", { timeout: 46000 })
    .catch(async (e) => {
      console.log(
        "end",
        await a.textContent("#reason"),
        await b.textContent("#reason"),
      );
      throw e;
    });
  await b.waitForFunction(() => document.querySelector("#view").videoWidth > 0);
  console.log("got video");
  await a.evaluate(() => (frame.style.visibility = "visible"));
  await a.waitForTimeout(3000);
  await b.click("#state");
  const stats = await b.innerText("dl");
  console.log(stats);
  if (process.argv.includes("--hidden")) {
    assert.match(stats, /Скрыт → Скрыт/);
    assert.match(stats, /SDP → SDP/);
  }
  assert.match(stats, /Видеоканал открыт/);
  assert.match(stats, /host\/udp → host\/udp/);
  assert.match(stats, /Получает кадры/);
  assert.match(stats, /Оба адреса проверены|Сверено по двум iPhone/);
  if (process.argv.includes("--masked")) assert.match(stats, /getStats → SDP/);
  await b.click("#dismiss");
  await b.click("#mirror");
  await b.click("#lines");
  await b.click("#fit");
  assert.ok(await b.isVisible("#grid"));
  await a.evaluate(() => (frame.style.visibility = "hidden"));
  await a.click("#start");
  await b.waitForSelector("#error", { state: "attached" });
  await a.waitForTimeout(3300);
  assert.ok((await a.isVisible("#home")) && (await b.isVisible("#home")));
  console.log("Сеанс закрыт на обоих устройствах");
});
