import {
  RELEASE,
  mismatch,
  encode,
  inspectRoute,
  makeProof,
  checkProof,
  candidate,
  clean,
} from "./link.mjs";
const connected = (p) =>
  ["connected", "completed"].includes(p.iceConnectionState);
const lost = "Соединение прервано. Проверьте Wi-Fi и создайте новую сессию.";
const reasons = {
  protocol: "Проверьте версии приложения и этап обмена.",
  route: "Не удалось подтвердить локальную сеть.",
  video: "Не удалось согласовать параметры видео.",
  camera: "Источник видео недоступен.",
};
export class Peer {
  constructor(camera, sid, events) {
    Object.assign(this, { camera, sid, events, lastAck: 0 });
    const p = (this.pc = new RTCPeerConnection({
      iceServers: [],
      bundlePolicy: "max-bundle",
      iceCandidatePoolSize: 0,
    }));

    const channel = (this.channel = p.createDataChannel("guard", {
      negotiated: true,
      id: 0,
      ordered: true,
    }));
    this.stage("Установка ICE");
    let queue = Promise.resolve();
    channel.onmessage = ({ data }) => {
      queue = queue
        .then(() => this.receive(data))
        .catch((e) => {
          this.failureCode = "protocol";
          this.fail(e.message);
        });
    };
    channel.onclose = () => this.fail(lost);
    p.ontrack = (e) => {
      this.remote = e.track;
    };
    p.onconnectionstatechange = p.oniceconnectionstatechange = () => {
      if (this.closed) return;
      events.ice(p.iceConnectionState);
      if (
        ["failed", "closed"].includes(p.connectionState) ||
        ["failed", "closed"].includes(p.iceConnectionState) ||
        (this.pin && (!connected(p) || p.connectionState === "disconnected"))
      )
        this.fail(lost);
      else if (connected(p) && !this.timer) {
        this.start = performance.now();
        this.timer = setInterval(() => this.poll(), 350);
        this.poll();
      }
    };
  }
  stage(name) {
    if (this.closed || this.phase === name) return;
    this.phase = name;
    this.events.stage?.(name);
  }
  send(kind, data = null) {
    if (!this.closed && this.channel.readyState === "open")
      this.channel.send(JSON.stringify([RELEASE, this.sid, kind, data]));
  }
  async receive(raw) {
    if (this.closed) return;
    const cap = 80000;
    if (raw instanceof Blob && raw.size <= cap) raw = await raw.arrayBuffer();
    if (this.closed) return;
    if (raw instanceof ArrayBuffer && raw.byteLength <= cap)
      raw = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    if (typeof raw !== "string" || raw.length > cap)
      throw Error("Некорректный формат сообщения канала данных.");
    if (raw.startsWith("P21|") || raw === this.sid || raw.startsWith("v=0"))
      throw Error(mismatch);
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      throw Error("Не удалось прочитать сообщение второго iPhone.");
    }
    if (!Array.isArray(msg) || msg.length !== 4 || msg[0] !== RELEASE)
      throw Error(mismatch);
    const [, session, kind, data] = msg;
    if (session !== this.sid)
      throw Error("Получено сообщение от другого сеанса.");
    switch (kind) {
      case "stop": {
        const reason = reasons[data];
        this.fail(
          "Второй iPhone остановил подключение. " +
            (typeof reason === "string"
              ? reason
              : "Проверьте диагностику на нём."),
          false,
        );
        return;
      }
      case "proof":
        if (!Array.isArray(data) || data.length !== 5 || raw.length > 300)
          throw Error("Неверное подтверждение сети.");
        if (
          this.remoteProof &&
          JSON.stringify(data) !== JSON.stringify(this.remoteProof)
        )
          throw Error("Сведения о выбранной сети изменились.");
        this.remoteProof = data;
        return;
      case "beat":
        if (data !== null) throw Error("Некорректный сигнал проверки связи.");
        this.lastAck = performance.now();
        return;
      case "ready":
        if (data !== null) throw Error("Неверное подтверждение видеоканала.");
        this.remoteReady = true;
        return;
      case "offer":
      case "answer":
        if (kind !== (this.camera ? "answer" : "offer"))
          throw Error(
            "Роли устройств не совпадают. Выберите камеру и монитор.",
          );
        if (
          typeof data !== "string" ||
          data.length > 65536 ||
          !data.startsWith("v=0\r\n")
        )
          throw Error("Не удалось прочитать параметры видеопотока.");
        if (this.pendingVideo || this.received) {
          if (data === (this.pendingVideo || this.received)) return;
          throw Error("Получены разные описания видео для одного сеанса.");
        }
        // Only poll() may apply the queued description, after both route
        // checks, a recent heartbeat, and completion of the local offer.
        this.pendingVideo = data;
        return;
      default:
        throw Error("Неизвестный тип сообщения второго iPhone.");
    }
  }
  fail(msg, notify = true) {
    if (this.closed) return;
    const beforeVideo = !this.live && this.channel.readyState === "open";
    if (notify && beforeVideo) {
      try {
        this.send("stop", this.failureCode || "route");
      } catch {}
    }
    this.close(notify && beforeVideo);
    this.events.error(msg);
  }
  close(drain = false) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.deadline);
    if (drain) setTimeout(() => this.pc.close(), 150);
    else this.pc.close();
  }
  async remoteDescription(desc) {
    this.initialRemote = desc.sdp;
    await this.pc.setRemoteDescription(desc);

    if (!this.closed && !this.live)
      this.deadline = setTimeout(
        () =>
          this.fail(
            "Время ожидания истекло. Проверьте доступ к локальной сети и изоляцию клиентов Wi-Fi.",
          ),
        this.camera ? 42000 : 180000,
      );
  }
  async localCode() {
    const p = this.pc;
    await p.setLocalDescription(
      this.camera ? await p.createOffer() : await p.createAnswer(),
    );
    if (p.iceGatheringState !== "complete") {
      // WebKit can withhold the final gathering event after emitting usable hosts.
      const began = performance.now();
      let count = 0,
        changed = began;
      while (!this.closed && p.iceGatheringState !== "complete") {
        const now = performance.now();
        const n = p.localDescription.sdp.split("\r\n").filter(candidate).length;
        if (n !== count) {
          changed = now;
          count = n;
        }
        if ((count && now - changed > 1800) || now - began > 12000) break;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    if (this.closed) throw Error("Сеанс закрыт.");
    this.initialLocal = p.localDescription.sdp;
    return encode(this.sid, p.localDescription);
  }
  // Video codecs travel inside the authenticated data channel after both
  // endpoints have verified ICE. No second transport or ICE restart is needed.
  async sendVideoDescription() {
    const p = this.pc;
    await p.setLocalDescription(
      this.camera ? await p.createOffer() : await p.createAnswer(),
    );
    if (this.closed) return;
    const sdp = clean(p.localDescription.sdp, true)
      .split("\r\n")
      .filter(
        (l) => !l.startsWith("a=candidate:") && l !== "a=end-of-candidates",
      )
      .join("\r\n");
    this.send(this.camera ? "offer" : "answer", sdp);
  }
  async negotiate(data) {
    const p = this.pc;
    if (this.closed) return;
    if (!this.pin || !this.checked || !this.lastAck || !this.remoteProof)
      throw Error("Нет подтверждения локального маршрута.");
    if (this.camera && p.signalingState !== "have-local-offer")
      throw Error("Камера ещё не подготовила запрос видео.");
    if (!this.camera && p.signalingState !== "stable")
      throw Error("Монитор ещё не готов принять параметры видео.");
    this.received = data;
    this.pendingVideo = null;
    const sdp = clean(data, true);
    // Each media section must use the original ICE and DTLS association.
    const original = p.remoteDescription.sdp.split("\r\n");
    const lines = sdp.split("\r\n");
    const mids = lines
      .filter((x) => x.startsWith("a=mid:"))
      .map((x) => x.slice(6));
    if (
      mids.length !== 2 ||
      !lines.includes("a=group:BUNDLE " + mids.join(" ")) ||
      lines.some(
        (l) =>
          /^a=(candidate:|end-of-candidates)/i.test(l) ||
          (/^a=(ice-ufrag|ice-pwd|fingerprint):/i.test(l) &&
            !original.includes(l)),
      )
    )
      throw Error(
        "При добавлении видео изменился транспорт. Создайте новый сеанс.",
      );
    await p.setRemoteDescription({
      type: this.camera ? "answer" : "offer",
      sdp,
    });
    if (!this.camera) {
      p.getTransceivers()[0].direction = "recvonly";
      await this.sendVideoDescription();
    }
    this.negotiated = true;
    this.send("ready");
    this.stage("Ожидание готовности видео");
  }
  async replace(track) {
    if (this.live && this.camera) await this.sender.replaceTrack(track);
  }
  async poll() {
    if (this.closed) return;
    const now = performance.now();
    if (this.live && (now - this.lastAck > 2600 || now - this.checked > 2200))
      return this.fail(
        "Потеряно подтверждение локальной сети. Передача остановлена.",
      );
    if (this.busy) return;
    this.busy = true;
    try {
      const stats = await this.pc.getStats();
      if (this.closed) return;
      if (performance.now() - now > 1800)
        throw Error("Проверка маршрута заняла слишком много времени.");
      this.events.stats(stats);
      if (
        this.closed ||
        !connected(this.pc) ||
        this.pc.connectionState === "disconnected"
      )
        return;
      const ice =
        this.pc.sctp?.transport?.iceTransport ||
        this.sender?.transport?.iceTransport;
      let selected;
      try {
        selected = ice?.getSelectedCandidatePair?.();
      } catch {}
      if (!this.proof) this.stage("Проверка выбранной пары ICE");
      let route;
      try {
        route = inspectRoute(stats, {
          selected,
          local: this.initialLocal,
          remote: this.initialRemote,
        });
      } catch (e) {
        if (this.pin || performance.now() - this.start > 4000) throw e;
        return;
      }
      this.events.route?.(route, this.checked ? undefined : "Проверяем");
      if (this.pin && route.key !== this.pin)
        throw Error("Выбранная пара ICE изменилась. Подключитесь заново.");
      this.pin = route.key;
      const signature = [route.local.ip, route.remote.ip].join("|");
      if (this.proof && signature !== this.signature)
        throw Error("Изменились адреса выбранной пары. Подключитесь заново.");
      if (ice && !this.watched) {
        this.watched = true;
        ice.addEventListener("selectedcandidatepairchange", () =>
          this.fail("Смена маршрута ICE. Передача остановлена."),
        );
      }
      if (this.channel.readyState !== "open") return;
      if (!this.proof) {
        // Give Safari time to populate candidate attributes after DTLS opens.
        if (
          (!route.local.ip || !route.remote.ip) &&
          performance.now() - this.start < 1500
        )
          return;
        this.signature = signature;
        this.proof = await makeProof(route, this.sid);
        if (this.closed) return;
        this.send("proof", this.proof);
        this.stage("Сверка адресов двух iPhone");
      }
      if (!this.remoteProof) {
        if (performance.now() - this.start > 10000)
          throw Error(
            "Второй iPhone не подтвердил сеть. Проверьте версии и диагностику обоих устройств.",
          );
        return;
      }
      const result = checkProof(this.proof, this.remoteProof);
      this.events.route?.(route, result);
      this.checked = performance.now();
      this.send("beat");
      if (!this.live && !this.requested && !this.received)
        this.stage("Ожидание сигнала второго iPhone");
      if (!this.live && this.lastAck && this.checked - this.lastAck < 1500) {
        if (!this.negotiated) {
          this.failureCode = "video";
          if (this.camera && !this.requested) {
            this.stage("Подготовка видео на камере");
            this.requested = true;
            this.sender = this.pc.addTransceiver("video", {
              direction: "sendonly",
            }).sender;
            await this.sendVideoDescription();
            this.stage("Ожидание ответа монитора");
          } else if (this.pendingVideo) {
            this.stage(
              this.camera
                ? "Применение ответа монитора"
                : "Приём параметров камеры",
            );
            await this.negotiate(this.pendingVideo);
          }
          return;
        }
        if (!this.remoteReady) return;
        this.failureCode = "camera";
        clearTimeout(this.deadline);
        this.live = true;
        if (this.camera) await this.sender.replaceTrack(this.events.source());
        if (!this.closed) {
          this.stage("Видеоканал открыт");
          this.events.live(this.remote);
        }
      }
    } catch (e) {
      this.fail(e.message);
    } finally {
      this.busy = false;
    }
  }
}
