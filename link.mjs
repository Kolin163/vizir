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
export function clean(sdp) {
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
      line = line.replace(/ \d+ /, " 9 ");
    } else
      check(
        !/candidate\s*:|remote-candidates|ice-mismatch|^a=crypto:/i.test(line),
      );
    out.push(line);
  }
  check(
    media.join() === "m=video,m=application" &&
      out.some((x) => x.startsWith("a=fingerprint:sha-256 ")),
  );
  check(
    count > 0,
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

async function transform(bytes, inflate = false) {
  const stream = inflate
    ? new DecompressionStream("deflate")
    : new CompressionStream("deflate");
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  let chunks = [],
    size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 70000) {
      await reader.cancel();
      throw Error("Слишком большое сообщение.");
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
async function digest(str) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(str),
  );
  return [...new Uint8Array(hash).slice(0, 8)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
export async function encode(sid, desc) {
  const raw = new TextEncoder().encode(
    JSON.stringify([sid, desc.type, clean(desc.sdp)]),
  );
  const payload =
    "CompressionStream" in globalThis
      ? "Z" + btoa(String.fromCharCode(...(await transform(raw))))
      : "R" + btoa(String.fromCharCode(...raw));
  check(payload.length <= 32000, "Слишком длинное описание соединения.");
  const hash = await digest(payload),
    chunks = payload.match(/.{1,400}/g);
  return {
    text: "V1." + hash + "." + payload,
    frames: chunks.map((x, i) => ["Q1", hash, i, chunks.length, x].join(".")),
  };
}
export function collector() {
  let parts = [],
    hash,
    n;
  return (str) => {
    const m =
      /^Q1\.([a-f0-9]{16})\.(\d{1,2})\.(\d{1,2})\.([a-zA-Z0-9+/=]{1,400})$/.exec(
        str,
      );
    if (!m || +m[2] >= +m[3] || +m[3] > 80) return;
    if (hash && (hash !== m[1] || n !== +m[3])) return;
    hash = m[1];
    n = +m[3];
    parts[+m[2]] = m[4];
    const done = parts.filter(Boolean).length;
    return {
      done,
      n,
      text: done === n ? "V1." + hash + "." + parts.join("") : null,
    };
  };
}
export async function decode(text, type, expected) {
  const m = /^V1\.([a-f0-9]{16})\.([ZR][a-zA-Z0-9+/=]{1,32000})$/.exec(
    text.replace(/\s/g, ""),
  );
  check(
    m && (await digest(m[2])) === m[1],
    "Код неполный или повреждён. Повторите обмен.",
  );
  let raw = Uint8Array.from(atob(m[2].slice(1)), (x) => x.charCodeAt(0));
  if (m[2][0] === "Z") raw = await transform(raw, true);
  const [sid, t, sdp] = JSON.parse(new TextDecoder().decode(raw));
  check(
    /^[0-9a-f]{32}$/.test(sid) && t === type && (!expected || expected === sid),
    "Код от другой сессии или устройства.",
  );
  return { sid, desc: { type, sdp: clean(sdp) } };
}
