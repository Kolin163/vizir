import {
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
    channel.onmessage = (e) => {
      if (e.data === sid) this.lastAck = performance.now();
      else if (typeof e.data === "string" && e.data.startsWith("P21|")) {
        try {
          if (e.data.length > 190 || this.remoteProof) throw Error();
          const value = JSON.parse(e.data.slice(4));
          if (!Array.isArray(value)) throw Error();
          this.remoteProof = value;
        } catch {
          this.fail("Неверное подтверждение сети. Обновите оба устройства.");
        }
      } else this.negotiate(e.data).catch((e) => this.fail(e.message));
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
  fail(msg) {
    if (!this.closed) {
      this.close();
      this.events.error(msg);
    }
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.deadline);
    this.pc.close();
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
    this.channel.send(sdp);
  }
  async negotiate(data) {
    const p = this.pc;
    if (this.closed) return;
    if (
      !this.pin ||
      !this.lastAck ||
      typeof data !== "string" ||
      this.received ||
      data.length > 65536
    )
      throw Error("Некорректное согласование видео.");
    this.received = true;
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
        this.channel.send("P21|" + JSON.stringify(this.proof));
      }
      if (!this.remoteProof) {
        if (performance.now() - this.start > 10000)
          throw Error(
            "Нет подтверждения от второго iPhone. Обновите «Визир» до 2.1 на обоих устройствах.",
          );
        return;
      }
      const result = checkProof(this.proof, this.remoteProof);
      this.events.route?.(route, result);
      this.checked = performance.now();
      this.channel.send(this.sid);
      if (!this.live && this.lastAck && this.checked - this.lastAck < 1500) {
        if (!this.negotiated) {
          if (this.camera && !this.requested) {
            this.requested = true;
            this.sender = this.pc.addTransceiver("video", {
              direction: "sendonly",
            }).sender;
            await this.sendVideoDescription();
          }
          return;
        }
        clearTimeout(this.deadline);
        this.live = true;
        if (this.camera) await this.sender.replaceTrack(this.events.source());
        if (!this.closed) this.events.live(this.remote);
      }
    } catch (e) {
      this.fail(e.message);
    } finally {
      this.busy = false;
    }
  }
}
