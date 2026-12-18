import { Peer } from "./peer.mjs";
import { RELEASE, id, decode, comparison, addressKind } from "./link.mjs";
import { $, draw, readQR } from "./ui.mjs";
const media = navigator.mediaDevices,
  view = $("view"),
  sheet = $("sheet");
const supported = !!media?.getDisplayMedia;
const titles = {
  diag: "Диагностика",
  settings: "Настройки",
  help: "Как подключиться",
  controls: "Параметры камеры",
  sources: "Источник видео",
  pair: "Подключение",
  photo: "Снимок",
  error: "Сеанс остановлен",
};
let role = "",
  track,
  peer,
  scanTrack,
  scanner,
  photoURL,
  lock,
  modal = "",
  facing = "environment",
  display = false,
  version = 0,
  scanVersion = 0;
let quality = { size: 1080, fps: 30, rate: 0 },
  info = {},
  lastError = "",
  offline = "Проверяем…",
  previous,
  down = 0,
  good = 0,
  lastChange = 0;
try {
  const saved = JSON.parse(localStorage.getItem("vizir") || "{}");
  for (const k of Object.keys(quality))
    if ([...$(k).options].some((o) => +o.value === saved[k]))
      quality[k] = saved[k];
} catch {}
const label = () =>
  (quality.size === 2160 ? "4K" : quality.size + "p") + " · " + quality.fps;
function note(text) {
  const node = $("toast");
  (sheet.open ? sheet : document.body).append(node);
  node.hidden = false;
  node.textContent = text;
  clearTimeout(note.timer);
  note.timer = setTimeout(() => (node.hidden = true), 3500);
}
const message = (e) =>
  ({
    NotAllowedError:
      "Доступ не разрешён. Проверьте разрешения Safari для этого сайта.",
    NotFoundError: "Источник не найден.",
    NotReadableError: "Источник занят. Закройте другие приложения камеры.",
    OverconstrainedError: "Камера не поддерживает эти параметры.",
    NotSupportedError: "Браузер не поддерживает эту операцию.",
  })[e.name] ||
  e.message ||
  "Не удалось выполнить операцию.";
function open(name) {
  modal = name;
  $("heading").textContent = titles[name];
  for (const item of $("content").children) item.hidden = item.id !== name;
  if (name === "diag") report();
  if (name === "settings")
    for (const k of Object.keys(quality)) $(k).value = quality[k];
  if (name === "controls") controls();
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
function hide() {
  modal = "";
  sheet.close();
  if (photoURL) {
    URL.revokeObjectURL(photoURL);
    photoURL = null;
    $("still").removeAttribute("src");
    $("save").removeAttribute("href");
  }
}
function dismiss() {
  if (modal === "pair" || (modal === "sources" && !track)) return end();
  hide();
}
sheet.oncancel = (e) => {
  e.preventDefault();
  dismiss();
};
$("dismiss").onclick = dismiss;
for (const el of document.querySelectorAll("[data-open]"))
  el.onclick = () => open(el.dataset.open);
function stopScan(hold = false) {
  scanVersion++;
  clearInterval(scanner);
  if (!hold) {
    if (scanTrack && scanTrack !== track) scanTrack.stop();
    scanTrack = null;
  }
  $("scan").srcObject = null;
}
function end(reason) {
  version++;
  stopScan();
  peer?.close();
  peer = null;
  track?.stop();
  track = null;
  view.srcObject = null;
  lock?.release().catch(() => {});
  lock = null;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  hide();
  releaseCodes();
  $("home").hidden = false;
  $("studio").hidden = true;
  $("studio").classList.remove("clean");
  $("grid").hidden = true;
  $("play").hidden = true;
  $("metrics").textContent = "";
  for (const k of ["mirror", "lines", "fit"]) $(k).classList.remove("on");
  $("zoom").value = 1;
  transform();
  role = "";
  display = false;
  facing = "environment";
  $("apply").disabled = false;
  if (reason) {
    lastError = reason;
    $("reason").textContent = reason;
    $("refreshBuild").hidden = !reason.includes("версии");
    open("error");
  }
}
async function wake() {
  if (!navigator.wakeLock || lock || document.hidden || !role) return;
  try {
    const w = await navigator.wakeLock.request("screen");
    if (!role || lock) {
      await w.release();
      return;
    }
    lock = w;
    w.onrelease = () => {
      if (lock === w) lock = null;
    };
  } catch {}
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && role)
    end(
      "Страница скрыта. Камера и соединение отключены, пока проверка маршрута недоступна.",
    );
  else wake();
});
window.addEventListener("pagehide", () => end());
window.addEventListener("offline", () => {
  if (peer?.live) end("Изменилось состояние сети. Подключитесь снова.");
});
navigator.connection?.addEventListener("change", () => {
  if (peer && ["cellular", "wimax"].includes(navigator.connection.type))
    end("Обнаружена сотовая сеть.");
});
function enter(which) {
  if (!isSecureContext || !window.RTCPeerConnection)
    return end("Нужны HTTPS и поддержка WebRTC.");
  role = which;
  lastError = "";
  info = {};
  previous = null;
  good = down = lastChange = 0;
  $("home").hidden = true;
  $("studio").hidden = false;
  $("capture").hidden = which !== "camera";
  $("watch").hidden = which === "camera";
  $("studio").querySelector('[data-open="settings"]').hidden =
    which === "monitor";
  $("state").textContent = which === "camera" ? "Предпросмотр" : "Ожидание";
  $("state").classList.remove("active");
  $("start").classList.remove("stop");
  $("start").innerHTML = startButton;
  $("quality").textContent = label();
  wake();
  return true;
}
const startButton = $("start").innerHTML;
function releaseCodes() {
  $("code").value = "";
  $("qr").width = 0;
  $("outCode").value = "";
  $("compare").textContent = "";
  for (const key of ["action", "transfer", "switchScan", "outCopy"])
    $(key).onclick = null;
}
$("leave").onclick = () => end();
$("camera").onclick = () => {
  if (enter("camera")) supported ? open("sources") : select(false);
};
$("monitor").onclick = () => {
  if (enter("monitor")) scanForAnswerOrOffer();
};
$("source").onclick = () => open("sources");
$("screen").disabled = !supported;
$("screenNote").textContent = supported
  ? "Доступен запрос захвата. Передача остановится при уходе из Safari. Штатная «Камера» в фоне недоступна."
  : "Захват экрана в этом браузере недоступен.";
$("screen").onclick = () => select(true);
$("webcam").onclick = () => select(false);
$("flip").onclick = () => {
  facing = facing === "user" ? "environment" : "user";
  select(false);
};
function constraints() {
  const h = quality.size;
  return {
    width: { ideal: Math.round((h * 16) / 9) },
    height: { ideal: h },
    frameRate: { ideal: quality.fps, max: quality.fps },
    facingMode: { ideal: facing },
  };
}
function show(t) {
  view.srcObject = new MediaStream([t]);
  view.play().catch(() => {
    $("play").hidden = false;
  });
}
$("play").onclick = () =>
  view
    .play()
    .then(() => ($("play").hidden = true))
    .catch(() => note("Повторите запуск видео"));
function attachSource(t, screen) {
  track = t;
  display = screen;
  t.onended = () => {
    if (t === track) end("Захват завершён. Откройте источник заново.");
  };
  t.onmute = () => {
    if (t === track && peer?.live)
      end("Источник приостановил видео. Подключитесь заново.");
  };
  show(t);
  if (
    !screen &&
    t.getSettings().facingMode &&
    t.getSettings().facingMode !== facing
  ) {
    facing = t.getSettings().facingMode;
    note("Выбранная камера недоступна. Браузер выбрал другой объектив.");
  }
  $("flip").hidden = $("snap").hidden = $("tools").hidden = screen;
  $("source").textContent = screen ? "Экран" : "Камера";
  $("metrics").textContent = sourceSettings();
}
async function select(screen) {
  const v = ++version;
  hide();
  $("start").disabled = true;
  const old = track;
  if (!screen && !display) old?.stop();
  try {
    const stream = await (screen
      ? media.getDisplayMedia({
          video: { frameRate: { ideal: quality.fps } },
          audio: false,
        })
      : media.getUserMedia({ video: constraints(), audio: false }));
    const t = stream.getVideoTracks()[0];
    if (v !== version) {
      t.stop();
      return;
    }
    old?.stop();
    attachSource(t, screen);
    await peer?.replace(t);
    await tune();
  } catch (e) {
    if (v !== version) return;
    if (old?.readyState === "live" || (screen && !track)) {
      open("sources");
      note(message(e));
    } else end(message(e));
  } finally {
    if (v === version) $("start").disabled = false;
  }
}
function sourceSettings() {
  const s = track?.getSettings();
  return s?.width
    ? s.width +
        " × " +
        s.height +
        (s.frameRate ? " · " + Math.round(s.frameRate) + " кадр/с" : "")
    : "—";
}
function controls() {
  const box = $("controls").firstElementChild;
  box.replaceChildren();
  const caps = track?.getCapabilities?.() || {},
    s = track?.getSettings() || {};
  for (const [key, name] of Object.entries({
    zoom: "Зум",
    focusMode: "Фокус",
    focusDistance: "Дистанция",
    exposureMode: "Экспозиция",
    exposureCompensation: "Коррекция EV",
    exposureTime: "Выдержка",
  })) {
    const c = caps[key];
    if (!c) continue;
    const list = Array.isArray(c);
    if (list ? c.length < 2 : !(c.max > c.min)) continue;
    const row = document.createElement("label"),
      input = document.createElement(list ? "select" : "input");
    if (list)
      for (const mode of c)
        input.add(
          new Option(
            {
              continuous: "Непрерывно",
              manual: "Вручную",
              "single-shot": "Один раз",
              none: "Выкл.",
            }[mode] || mode,
            mode,
          ),
        );
    else
      Object.assign(input, {
        type: "range",
        min: c.min,
        max: c.max,
        step: c.step || "any",
      });
    input.value = s[key] ?? (list ? c[0] : c.min);
    row.append(name, input);
    box.append(row);
    input.onchange = async () => {
      const value = list ? input.value : +input.value;
      try {
        const current = track.getConstraints(),
          before = Object.assign({}, ...(current.advanced || []));
        await track.applyConstraints({
          ...current,
          advanced: [{ ...before, [key]: value }],
        });
        if (track.getSettings()[key] !== value)
          note("Камера не подтвердила значение");
      } catch (e) {
        note(message(e));
      }
      if (track) controls();
    };
  }
  if (!box.children.length)
    box.textContent = "Ручные параметры не предоставлены.";
}
$("snap").onclick = async () => {
  const t = track;
  if (!t || !view.videoWidth) return note("Дождитесь первого кадра");
  $("snap").disabled = true;
  try {
    let blob;
    if (window.ImageCapture)
      try {
        const capture = new ImageCapture(t),
          caps = await capture.getPhotoCapabilities();
        const w = caps.imageWidth?.max;
        blob = await capture.takePhoto(w ? { imageWidth: w } : {});
      } catch {}
    if (!blob?.size) {
      // Try full sensor output for a still. Restore video constraints even on failure.
      const original = t.getConstraints(),
        caps = t.getCapabilities?.() || {};
      const width = caps.width?.max,
        height = caps.height?.max;
      let changed = false;
      try {
        if (
          width &&
          height &&
          width * height > view.videoWidth * view.videoHeight
        ) {
          try {
            await t.applyConstraints({
              ...original,
              width: { ideal: width },
              height: { ideal: height },
            });
            changed = true;
            await new Promise((resolve) => {
              const fallback = setTimeout(resolve, 750);
              view.requestVideoFrameCallback?.(() =>
                view.requestVideoFrameCallback(() => {
                  clearTimeout(fallback);
                  resolve();
                }),
              );
            });
          } catch {}
        }
        if (t !== track) return;
        const c = document.createElement("canvas");
        c.width = view.videoWidth;
        c.height = view.videoHeight;
        c.getContext("2d").drawImage(view, 0, 0);
        blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.98));
      } finally {
        if (changed && t === track)
          await t
            .applyConstraints(original)
            .catch(() => note("Проверьте параметры камеры после снимка"));
      }
    }
    if (t !== track || modal) return;
    if (!blob) throw Error("Не удалось получить фото.");
    photoURL = URL.createObjectURL(blob);
    const img = $("still");
    $("dimensions").textContent = "";
    img.onload = () =>
      ($("dimensions").textContent =
        img.naturalWidth + " × " + img.naturalHeight + " пикс.");
    img.src = $("save").href = photoURL;
    $("save").download =
      "vizir-" + Date.now() + "." + (blob.type.split("/")[1] || "jpg");
    open("photo");
  } catch (e) {
    note(message(e));
  } finally {
    $("snap").disabled = false;
  }
};
function makePeer(sid) {
  if (["cellular", "wimax"].includes(navigator.connection?.type))
    throw Error("Обнаружена сотовая сеть. Подключитесь по Wi-Fi.");
  info["Роль"] = role === "camera" ? "Камера" : "Монитор";
  const p = new Peer(role === "camera", sid, {
    stage(value) {
      info["Этап"] = value;
    },
    source: () => {
      if (!track || track.muted || track.readyState !== "live")
        throw Error("Источник недоступен.");
      return track;
    },
    ice: (value) => (info.ICE = value),
    error: end,
    stats: updateStats,
    route: (route, result) => {
      if (result) info["Проверка сети"] = result;
      info["UDP-порты"] = [route.local, route.remote]
        .map((x) => (x.port ? "Есть" : "Скрыт"))
        .join(" → ");
      info["Источники адресов"] =
        route.local.source + " → " + route.remote.source;
    },
    live: (remote) => {
      if (peer !== p) return;
      stopScan();
      hide();
      releaseCodes();
      $("state").textContent = "Подключено";
      $("state").classList.add("active");
      if (remote) {
        show(remote);
        const deadline = performance.now() + 12000;
        const checkVideo = () => {
          if (peer !== p) return;
          if (view.videoWidth && view.readyState >= 2) return;
          if (performance.now() > deadline)
            return end(
              "Монитор не получил кадры. Проверьте источник и параметры качества.",
            );
          setTimeout(checkVideo, 500);
        };
        checkVideo();
      } else {
        $("start").textContent = "Остановить трансляцию";
        $("start").classList.add("stop");
        tune();
      }
      wake();
    },
  });
  peer = p;
  return p;
}
function pairUI(heading, guide, mode = "wait") {
  open("pair");
  $("heading").textContent = heading;
  $("build").textContent = "Визир " + RELEASE;
  $("guide").textContent = guide;
  $("showCode").hidden = mode !== "offer" && mode !== "answer";
  $("reader").hidden = mode !== "read" && mode !== "offer";
  $("action").hidden = true;
  $("compare").hidden = true;
  $("manual").hidden = mode === "wait";
  $("manual").open = false;
  $("outgoing").hidden = mode === "read";
  $("incoming").hidden = mode === "answer";
  $("code").value = "";
  $("pair").dataset.mode = mode;
}
function showCode(code) {
  $("outCode").value = code.text;
  $("outCopy").onclick = () => copy(code.text);
  if (code.qr) {
    try {
      draw(code.qr);
      return;
    } catch {}
  }
  $("showCode").hidden = true;
  $("guide").textContent =
    "Данные не поместились в один QR. Используйте копирование.";
  $("manual").open = true;
}
function compare(number) {
  $("compare").textContent = number;
  $("compare").hidden = false;
}
async function scanForAnswerOrOffer(code) {
  const camera = role === "camera",
    v = version;
  pairUI(
    camera ? "Соединить с монитором" : "Найти камеру",
    "Поверните iPhone экранами друг к другу. Держите их параллельно на расстоянии 15–25 см.",
    camera ? "offer" : "read",
  );
  if (camera) showCode(code);
  let busy = false;
  const stale = () => version !== v || modal !== "pair";
  async function accept(value) {
    if (busy || stale()) return;
    busy = true;
    let data;
    try {
      data = await decode(value, camera ? "answer" : "offer", peer?.sid);
      if (!stale()) info["Версия второго iPhone"] = data.release;
    } catch (e) {
      if (!stale() && e.code === "version") {
        info["Версия второго iPhone"] = "Несовместима";
        info["Этап"] = "Проверка QR";
        return end(message(e));
      }
      if (!stale()) note(message(e));
      busy = false;
      return;
    }
    if (stale()) return;
    stopScan(!camera);
    const { sid, desc } = data;
    const received = value.replace(/\s/g, "");
    try {
      if (!camera) {
        pairUI("Камера найдена", "Подождите, не меняя положения телефонов…");
        const p = makePeer(sid);
        await p.remoteDescription(desc);
        const answer = await p.localCode();
        const number = await comparison(received, answer.text);
        if (stale() || peer !== p) return;
        pairUI(
          "Ответ монитора",
          "Сверьте цифры на камере. Сканер выключится после проверки сети.",
          "answer",
        );
        showCode(answer);
        compare(number);
      } else {
        pairUI("Монитор найден", "Возвращаем выбранную камеру…");
        const number = await comparison(code.text, received);
        if (stale()) return;
        if (!display && track?.readyState !== "live") {
          const stream = await media.getUserMedia({
            video: resumeConstraints || constraints(),
            audio: false,
          });
          const restored = stream.getVideoTracks()[0];
          if (stale()) {
            restored.stop();
            return;
          }
          attachSource(restored, false);
        }
        if (stale()) return;
        pairUI(
          "Монитор найден",
          "Сверьте цифры на обоих экранах. Если они совпадают, разрешите передачу.",
        );
        compare(number);
        $("action").hidden = false;
        $("action").textContent = "Начать передачу";
        $("action").onclick = async () => {
          if (stale()) return;
          pairUI(
            "Проверка сети",
            "Проверяем локальное соединение с монитором…",
          );
          try {
            await peer.remoteDescription(desc);
          } catch (e) {
            if (!stale()) end(message(e));
          }
        };
      }
    } catch (e) {
      if (!stale()) end(message(e));
    }
  }
  $("transfer").onclick = () => accept($("code").value);
  const resumeConstraints = track
    ? { ...constraints(), ...track.getConstraints() }
    : null;
  async function scan(front) {
    stopScan();
    const token = scanVersion;
    const done = () => token !== scanVersion || stale();
    $("switchScan").disabled = true;
    $("progress").textContent = "Запускаем сканер…";
    $("scan").hidden = false;
    try {
      const face = front ? "user" : "environment";
      let t;
      if (
        camera &&
        !display &&
        track?.readyState === "live" &&
        (track.getSettings().facingMode || facing) === face
      )
        t = track;
      else {
        // iOS commonly allows only one active lens. Restore it before consent.
        if (camera && !display) {
          track?.stop();
          view.srcObject = null;
        }
        const stream = await media.getUserMedia({
          video: {
            facingMode: { ideal: face },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 24 },
          },
          audio: false,
        });
        t = stream.getVideoTracks()[0];
        if (done()) {
          t.stop();
          return;
        }
      }
      scanTrack = t;
      $("scan").srcObject = new MediaStream([t]);
      await $("scan").play();
      if (done()) return;
      $("progress").textContent =
        (t.getSettings().facingMode || face) === "user"
          ? "Ищу QR фронтальной камерой…"
          : "Наведите заднюю камеру на QR";
      scanner = setInterval(() => {
        if (busy || done()) return;
        const text = readQR();
        if (text) accept(text);
      }, 190);
    } catch (e) {
      if (done()) return;
      $("progress").textContent = message(e);
      $("scan").hidden = true;
      $("manual").open = true;
    } finally {
      if (!done()) {
        $("switchScan").disabled = false;
        $("switchScan").textContent = front
          ? "Задняя камера"
          : "Фронтальная камера";
        $("switchScan").onclick = () => scan(!front);
      }
    }
  }
  await scan(true);
}
$("start").onclick = async () => {
  if (peer) return end();
  const v = version;
  try {
    pairUI("Подключение", "Готовим QR для монитора…");
    const p = makePeer(id());
    const offer = await p.localCode();
    if (peer === p) await scanForAnswerOrOffer(offer);
  } catch (e) {
    if (v === version) end(message(e));
  }
};
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    note("Скопировано");
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    sheet.append(area);
    area.select();
    area.onblur = () => area.remove();
    note("Выделите и скопируйте текст вручную");
  }
}

$("apply").onclick = async () => {
  for (const k of Object.keys(quality)) quality[k] = +$(k).value;
  try {
    localStorage.setItem("vizir", JSON.stringify(quality));
  } catch {}
  hide();
  down = good = 0;
  $("quality").textContent = label();
  if (track && !display)
    try {
      await track.applyConstraints(constraints());
      $("metrics").textContent = sourceSettings();
    } catch (e) {
      note(message(e));
    }
  await tune();
};
async function tune() {
  const sender = peer?.sender;
  if (!sender || !peer.live) return;
  const params = sender.getParameters();
  const s = track.getSettings(),
    scale =
      Math.max(1, Math.min(s.width || 0, s.height || 0) / quality.size) *
      Math.pow(1.5, down);
  try {
    for (const enc of params.encodings) {
      enc.scaleResolutionDownBy = scale;
      enc.maxFramerate = quality.fps;
      if (quality.rate) enc.maxBitrate = quality.rate * 1e6;
      else delete enc.maxBitrate;
    }
    await sender.setParameters(params);
    info["Ограничение отправки"] = "масштаб 1/" + scale.toFixed(2);
  } catch {
    info["Ограничение отправки"] = "Браузер отклонил параметры";
    note("Лимиты не применены. Работает автонастройка WebRTC.");
  }
}
function updateStats(stats) {
  const entries = [...stats.values()],
    cam = role === "camera";
  const transport = entries.find(
    (x) => x.type === "transport" && x.selectedCandidatePairId,
  );
  const pair = stats.get(transport?.selectedCandidatePairId);
  if (pair) {
    const local = stats.get(pair.localCandidateId),
      remote = stats.get(pair.remoteCandidateId);
    info["Пара ICE"] = [local, remote]
      .map((x) => (x?.candidateType || "?") + "/" + (x?.protocol || "?"))
      .join(" → ");
    info["Адреса в статистике"] = [local, remote]
      .map((x) => addressKind(x?.address || x?.ip))
      .join(" → ");
    info["Интерфейс"] =
      local?.networkType || navigator.connection?.type || "Не раскрыт";
    if (pair.currentRoundTripTime != null)
      info.RTT = Math.round(pair.currentRoundTripTime * 1000) + " мс";
  }
  const rtp = entries.find(
    (x) =>
      x.type === (cam ? "outbound-rtp" : "inbound-rtp") &&
      (x.kind || x.mediaType) === "video",
  );
  if (!rtp) return;
  const feedback = cam
    ? entries.find(
        (x) => x.type === "remote-inbound-rtp" && x.localId === rtp.id,
      )
    : rtp;
  const bytes = cam ? rtp.bytesSent : rtp.bytesReceived;
  const frames = cam ? rtp.framesEncoded : rtp.framesDecoded;
  const width = rtp.frameWidth || (!cam && view.videoWidth),
    height = rtp.frameHeight || (!cam && view.videoHeight);
  if (width) info["Видео"] = width + " × " + height;
  if (bytes != null) info["Данные RTP"] = (bytes / 1e6).toFixed(2) + " МБ";
  if (feedback?.packetsLost != null)
    info["Потеряно пакетов"] = feedback.packetsLost;
  if (!cam && frames != null) info["Декодировано"] = frames + " кадров";
  if (!previous || previous.id !== rtp.id) {
    previous = { id: rtp.id, frames, bytes, t: rtp.timestamp };
    return;
  }
  const dt = (rtp.timestamp - previous.t) / 1000;
  if (dt < 1) return;
  const fps = rtp.framesPerSecond ?? (frames - previous.frames) / dt;
  if (Number.isFinite(fps)) info["Частота"] = Math.round(fps) + " кадр/с";
  if (bytes != null && previous.bytes != null)
    info["Битрейт"] =
      (((bytes - previous.bytes) * 8) / dt / 1e6).toFixed(2) + " Мбит/с";
  if (!cam && frames != null) {
    info["Декодер"] =
      frames > previous.frames ? "Получает кадры" : "Нет новых кадров";
    if (frames > previous.frames) peer.lastVideo = performance.now();
    else if (
      peer.live &&
      peer.lastVideo &&
      performance.now() - peer.lastVideo > 10000
    ) {
      peer.fail(
        "Декодер не получил новых кадров за 10 секунд. Проверьте источник.",
      );
      return;
    }
  }
  previous = { id: rtp.id, frames, bytes, t: rtp.timestamp };
  $("metrics").textContent = [info["Видео"], info["Частота"], info["Битрейт"]]
    .filter(Boolean)
    .join(" · ");
  if (cam && peer?.live) {
    const poor =
      feedback?.fractionLost > 0.05 || pair?.currentRoundTripTime > 0.22;
    peer.badSamples = poor ? (peer.badSamples || 0) + 1 : 0;
    good = poor ? 0 : good + 1;
    if (
      performance.now() - lastChange > 5000 &&
      ((peer.badSamples >= 3 && down < 2) || (good >= 12 && down > 0))
    ) {
      down += poor ? 1 : -1;
      peer.badSamples = 0;
      good = 0;
      lastChange = performance.now();
      tune();
    }
  }
}
function report() {
  const yes = (x) => (x ? "Да" : "Нет");
  const data = {
    Версия: RELEASE,
    WebRTC: yes(window.RTCPeerConnection),
    getDisplayMedia: yes(supported),
    getUserMedia: yes(media?.getUserMedia),
    "Service Worker": yes(navigator.serviceWorker),
    "Офлайн-копия": offline,
    "Wake Lock": lock ? "Активен" : navigator.wakeLock ? "Доступен" : "Нет",
    Источник: sourceSettings(),
    ICE: peer?.pc.iceConnectionState || "Нет сеанса",
    "Пара ICE": "—",
    Интерфейс: navigator.connection?.type || "Не раскрыт",
    Видео: "—",
    Частота: "—",
    Битрейт: "—",
    "Данные RTP": "—",
    "Потеряно пакетов": "—",
    RTT: "—",
    "Задержка до экрана": "Не измеряется",
    Декодер: "—",
    ...info,
    "Последняя ошибка": lastError || "—",
  };
  if (!peer && data.ICE !== "Нет сеанса") data.ICE += " (сеанс закрыт)";
  const dl = $("diag").querySelector("dl");
  dl.replaceChildren();
  for (const [key, value] of Object.entries(data)) {
    const row = document.createElement("div");
    for (const [tag, text] of [
      ["dt", key],
      ["dd", value],
    ]) {
      const el = document.createElement(tag);
      el.textContent = text;
      row.append(el);
    }
    dl.append(row);
  }
  return Object.entries(data)
    .map(([k, v]) => k + " — " + v)
    .join("\n");
}
setInterval(() => {
  if (modal === "diag") report();
}, 1000);
$("copyReport").onclick = () => copy(report());
function transform() {
  const z = +$("zoom").value;
  $("scale").textContent = z.toFixed(1) + "×";
  view.style.transform =
    "scale(" + ($("mirror").classList.contains("on") ? -z : z) + "," + z + ")";
  view.style.objectFit = $("fit").classList.contains("on")
    ? "cover"
    : "contain";
}
for (const k of ["mirror", "lines", "fit"])
  $(k).onclick = () => {
    $(k).classList.toggle("on");
    $("grid").hidden = !$("lines").classList.contains("on");
    transform();
  };
$("zoom").oninput = transform;
$("hide").onclick = view.onclick = () => {
  if (role === "monitor") $("studio").classList.toggle("clean");
};
$("full").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    $("studio").classList.add("clean");
    note("Коснитесь экрана, чтобы вернуть кнопки");
  }
};
if (navigator.serviceWorker) {
  navigator.serviceWorker
    .register("./sw.js")
    .then(() => navigator.serviceWorker.ready)
    .then(() => (offline = "Готова"))
    .catch(() => (offline = "Ошибка установки"));
} else offline = "Недоступна";
