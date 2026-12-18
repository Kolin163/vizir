export const id = () =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
const check = (condition, message = "Повреждены данные подключения.") => {
  if (!condition) throw Error(message);
};
const mdns = /^[a-z0-9][a-z0-9-]{0,61}\.local$/i;

// Return only a conservative LAN prefix. Never resolve a name in JS.
export function subnet(ip = "") {
  if (/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(ip)) {
    const a = ip.split(".").map(Number),
      [x, y] = a;
    if (
      a.every((n) => n < 256) &&
      (x === 10 ||
        (x === 172 && y >= 16 && y < 32) ||
        (x === 192 && y === 168) ||
        (x === 169 && y === 254))
    )
      return a.slice(0, 3).join(".");
  }
  if (!/^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[a-f0-9:]+$/i.test(ip))
    return null;
  const [l, r, ...extra] = ip.split("::"),
    a = l.split(":"),
    b = r ? r.split(":") : [];
  if (
    extra.length ||
    ![...a, ...b].every((x) => /^[\da-f]{1,4}$/i.test(x)) ||
    (r === undefined ? a.length !== 8 : a.length + b.length >= 8)
  )
    return null;
  return [...a, ...Array(8 - a.length - b.length).fill("0"), ...b]
    .slice(0, 4)
    .map((x) => parseInt(x, 16).toString(16))
    .join(":");
}
export function candidate(line) {
  const m =
    /^a=candidate:([\w+/.-]{1,64}) 1 udp (\d{1,10}) ([\w.:-]+) (\d{1,5}) typ host(?: [\w-]+ [\w+./-]+)*$/i.exec(
      line,
    );
  if (
    !m ||
    !(subnet(m[3]) || mdns.test(m[3])) ||
    +m[4] < 1 ||
    +m[4] > 65535 ||
    / (raddr|rport|tcptype)\b/i.test(line)
  )
    return null;
  return (
    "a=candidate:" +
    m[1] +
    " 1 udp " +
    m[2] +
    " " +
    m[3] +
    " " +
    m[4] +
    " typ host"
  );
}
export function clean(sdp, video = false) {
  check(
    typeof sdp === "string" &&
      sdp.length < 65536 &&
      !/[^\x20-\x7e\r\n]/.test(sdp),
  );
  let count = 0,
    media = [];
  const out = [];
  for (let line of sdp.trim().split(/\r?\n/)) {
    check(/^[a-z]=/.test(line) && !line.includes("\r"));
    if (/^a=candidate:/i.test(line)) {
      line = candidate(line);
      if (!line) continue;
      count++;
    } else if (line.startsWith("c=")) line = "c=IN IP4 0.0.0.0";
    else if (line.startsWith("o=")) {
      check(/^o=\S+ \d+ \d+ IN IP[46] \S+$/.test(line));
      line = line.replace(/IN IP[46] .+$/, "IN IP4 127.0.0.1");
    } else if (line.startsWith("a=rtcp:")) line = "a=rtcp:9 IN IP4 0.0.0.0";
    else if (line.startsWith("m=")) {
      check(
        /^m=(video \d+ UDP\/TLS\/RTP\/SAVPF [\d ]+|application \d+ UDP\/DTLS\/SCTP webrtc-datachannel)$/.test(
          line,
        ),
      );
      media.push(line.split(" ")[0]);
      line = line.replace(/ [1-9]\d* /, " 9 ");
    } else
      check(
        !/candidate\s*:|remote-candidates|ice-mismatch|^a=crypto:/i.test(line),
      );
    out.push(line);
  }
  check(
    media.join() === (video ? "m=application,m=video" : "m=application") &&
      out.some((x) => x.startsWith("a=fingerprint:sha-256 ")),
  );
  check(
    video || count > 0,
    "Нет локальных UDP-кандидатов. Разрешите камеру и локальную сеть, проверьте Wi-Fi и отключите VPN.",
  );
  return out.join("\r\n") + "\r\n";
}
export function verify(stats) {
  const entries = [...stats.values()];
  const ids = new Set(
    entries
      .filter((x) => x.type === "transport" && x.selectedCandidatePairId)
      .map((x) => x.selectedCandidatePairId),
  );
  const pair = stats.get([...ids][0]);
  check(
    ids.size === 1 &&
      pair?.type === "candidate-pair" &&
      pair.state === "succeeded",
    "Не удалось подтвердить выбранную пару ICE в getStats().",
  );
  const l = stats.get(pair.localCandidateId),
    r = stats.get(pair.remoteCandidateId);
  check(
    l?.type === "local-candidate" &&
      r?.type === "remote-candidate" &&
      [l, r].every(
        (x) =>
          x.candidateType === "host" &&
          x.protocol === "udp" &&
          !x.relayProtocol &&
          !x.vpn &&
          (!x.networkType ||
            ["wifi", "ethernet", "unknown"].includes(x.networkType)),
      ),
    "Нужна прямая пара host/UDP без VPN и сотового интерфейса.",
  );
  const a = l.address || l.ip,
    b = r.address || r.ip;
  check(
    subnet(a) && subnet(a) === subnet(b),
    "Локальность не подтверждена. Адрес скрыт (mDNS), публичный или из другой подсети. Разрешите камеру на обоих устройствах и проверьте Wi-Fi.",
  );
  return { key: [pair.id, l.id, r.id, a, b, l.port, r.port].join("|"), pair };
}

// Initial negotiation has only one SCTP section. Encode standard lines with
// one-byte tags, preserving unknown lines verbatim. SDP is ASCII after clean().
const prefixes = [
  "v=0",
  "o=- ",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE ",
  "a=extmap-allow-mixed",
  "a=msid-semantic: WMS",
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
  "c=IN IP4 0.0.0.0",
  "a=candidate:",
  "a=ice-ufrag:",
  "a=ice-pwd:",
  "a=ice-options:trickle",
  "a=fingerprint:sha-256 ",
  "a=setup:actpass",
  "a=setup:active",
  "a=setup:passive",
  "a=mid:",
  "a=sctp-port:5000",
  "a=max-message-size:",
  "a=end-of-candidates",
];
const bytes = (str) => Uint8Array.from(str, (x) => x.charCodeAt(0));
const hex = (raw) =>
  [...raw].map((x) => x.toString(16).padStart(2, "0")).join("");
const binary = (str) =>
  String.fromCharCode(...str.match(/../g).map((x) => parseInt(x, 16)));
function pack(sdp) {
  return sdp
    .trimEnd()
    .split("\r\n")
    .map((line) => {
      if (/^a=fingerprint:sha-256 ([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(line))
        return "\x01" + binary(line.slice(22).replaceAll(":", ""));
      const i = prefixes.findIndex((pre) => line.startsWith(pre));
      if (i < 0) return "\x02" + line;
      const tail = line.slice(prefixes[i].length);
      if (!tail) return String.fromCharCode(192 + i);
      return String.fromCharCode(128 + i) + tail;
    })
    .join("");
}
function unpack(data) {
  const lines = [];
  for (let i = 0; i < data.length;) {
    const tag = data.charCodeAt(i++);
    if (tag === 1) {
      check(i + 32 <= data.length);
      lines.push(
        "a=fingerprint:sha-256 " +
          hex(bytes(data.slice(i, i + 32)))
            .toUpperCase()
            .match(/../g)
            .join(":"),
      );
      i += 32;
      continue;
    }
    check(tag === 2 || (tag >= 128 && prefixes[tag % 64] !== undefined));
    const start = i;
    if (tag < 192)
      while (
        i < data.length &&
        data.charCodeAt(i) >= 32 &&
        data.charCodeAt(i) < 127
      )
        i++;
    lines.push((tag === 2 ? "" : prefixes[tag % 64]) + data.slice(start, i));
  }
  return lines.join("\r\n") + "\r\n";
}
async function hash(data) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(data)));
}
export async function encode(sid, desc) {
  const sdp = clean(desc.sdp);
  const raw = (desc.type === "offer" ? "O" : "A") + binary(sid) + pack(sdp);
  check(
    unpack(raw.slice(17)) === sdp,
    "Не удалось упаковать параметры соединения.",
  );
  const packet = String.fromCharCode(...(await hash(raw)).slice(0, 8)) + raw;
  check(packet.length <= 24000, "Слишком большое описание сеанса.");
  return {
    text: "V2." + btoa(packet),
    qr: packet.length <= 2328 ? "Q2" + packet : null,
  };
}
export async function decode(text, type, expected) {
  const code = text.replace(/\s/g, "");
  check(
    /^V2\.[A-Za-z0-9+/=]{1,32000}$/.test(code),
    "Проверьте код и версию приложения на обоих устройствах.",
  );
  const packet = atob(code.slice(3)),
    raw = packet.slice(8);
  check(
    raw.length > 17 &&
      packet.slice(0, 8) ===
        String.fromCharCode(...(await hash(raw)).slice(0, 8)),
    "Код повреждён. Повторите обмен.",
  );
  const sid = hex(bytes(raw.slice(1, 17)));
  check(
    raw[0] === (type === "answer" ? "A" : "O") &&
      (!expected || expected === sid),
    "Код от другой сессии или устройства.",
  );
  return { sid, desc: { type, sdp: clean(unpack(raw.slice(17))) } };
}
// Bind the visual comparison to both descriptions, including their fingerprints.
export async function comparison(offer, answer) {
  const digest = await hash(offer.trim() + "|" + answer.trim());
  return (new DataView(digest.buffer).getUint32(0) % 100000)
    .toString()
    .padStart(5, "0");
}
