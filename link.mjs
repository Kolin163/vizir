export const RELEASE = "2.2.0";
export const mismatch =
  "На телефонах разные версии «Визира». Откройте ссылку обновления на обоих iPhone и проверьте версию " +
  RELEASE +
  ".";
const marker = "a=x-vizir:" + RELEASE + "\r\n";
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
export function addressKind(value) {
  const a = normalize(value);
  if (!a) return "Скрыт";
  if (mdns.test(a)) return "mDNS";
  if (!subnet(a)) return "Вне локальных диапазонов";
  return a.includes(":") ? "Локальный IPv6" : "Локальный IPv4";
}
function normalize(value) {
  const v = String(value || "")
    .toLowerCase()
    .replace(/^\[([^\]]+)\]$/, "$1")
    .replace(/^::ffff:(?=\d+\.)/, "")
    .replace(/\.local\.$/, ".local");
  if (["0.0.0.0", "::", ""].includes(v)) return "";
  if (v.includes(":") && subnet(v)) {
    const [a, b] = v.split("::"),
      l = a.split(":"),
      r = b ? b.split(":") : [];
    return [...l, ...Array(8 - l.length - r.length).fill("0"), ...r]
      .map((x) => parseInt(x, 16).toString(16))
      .join(":");
  }
  return v;
}
const portOK = (p) => Number.isInteger(p) && p > 0 && p <= 65535;
function endpoint(stat, selected, sdp, label) {
  let port = stat.port || selected?.port;
  if (selected) {
    check(
      (!stat.port || !selected.port || stat.port === selected.port) &&
        selected.type === "host" &&
        selected.protocol === "udp",
      "Данные выбранной пары расходятся между ICE и статистикой.",
    );
  }
  let source = "getStats",
    ip = "",
    name = "";
  function include(value, from) {
    const x = normalize(value);
    if (!x) return;
    if (mdns.test(x)) {
      check(!name || name === x, "Изменилось имя mDNS выбранной пары.");
      name = x;
      return;
    }
    check(
      subnet(x),
      label +
        " использует адрес вне локальных диапазонов. Проверьте Wi-Fi и VPN.",
    );
    check(
      !ip || ip === x,
      "Адрес выбранной пары не совпадает с параметрами соединения.",
    );
    if (!ip) {
      ip = x;
      source = from;
    }
  }
  include(stat.address, "getStats");
  include(stat.ip, "getStats");
  include(selected?.address, "ICE");
  // Some stats omit both IP and port. In that case bind the selected
  // candidate to a single original entry by its ICE attributes. A sole
  // candidate, an mDNS label alone or a default SDP connection is insufficient.
  if ((!ip || !portOK(port)) && sdp) {
    const priority = stat.priority || selected?.priority;
    const foundation = stat.foundation || selected?.foundation;
    const validPriority = Number.isSafeInteger(priority) && priority > 0;
    const matches = sdp
      .split(/\r?\n/)
      .map((x) => x.split(" "))
      .filter(
        (parts) =>
          /^a=candidate:/i.test(parts[0]) &&
          parts[1] === "1" &&
          parts[2]?.toLowerCase() === "udp" &&
          parts[6] === "typ" &&
          parts[7] === "host" &&
          (portOK(port)
            ? +parts[5] === port
            : validPriority &&
              +parts[3] === priority &&
              (!foundation || parts[0].slice(12) === foundation)),
      );
    if (matches.length === 1) {
      const parts = matches[0];
      if (!portOK(port)) {
        // Without a port, reject ambiguous priority-only matches and
        // require a second independent identifier or numeric address.
        if (
          foundation ||
          (name && normalize(parts[4]) === name) ||
          (ip && normalize(parts[4]) === ip)
        ) {
          include(parts[4], "SDP по ICE");
          port = +parts[5];
        }
      } else include(parts[4], "SDP");
    }
  }
  return {
    port: portOK(port) ? port : 0,
    ip,
    name,
    source: ip ? source : name ? "mDNS" : "скрыт",
  };
}

export function inspectRoute(stats, options = {}) {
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
  const local = endpoint(
    l,
    options.selected?.local,
    options.local,
    "Этот iPhone",
  );
  const remote = endpoint(
    r,
    options.selected?.remote,
    options.remote,
    "Второй iPhone",
  );
  if (local.ip && remote.ip)
    check(
      subnet(local.ip) === subnet(remote.ip),
      "Выбранные адреса из разных подсетей. Подключите оба iPhone к одной сети Wi-Fi без VPN.",
    );
  return {
    key: [
      pair.id,
      pair.localCandidateId,
      pair.remoteCandidateId,
      local.port,
      remote.port,
    ].join("|"),
    local,
    remote,
    pair,
  };
}

const hiddenMsg =
  "Не удалось подтвердить оба локальных адреса. Проверьте доступ Safari к камере и локальной сети. Попробуйте обычный Wi-Fi без VPN.";
export function verify(stats, options) {
  const route = inspectRoute(stats, options);
  check(route.local.ip && route.remote.ip, hiddenMsg);
  return route;
}

// Only session-specific tags and UDP ports are exchanged over DTLS.
// For a concealed endpoint, require matching ports in both directions
// and independent evidence of a shared private prefix on both devices.
export async function makeProof(route, sid) {
  const tag = async (value) =>
    value ? hex((await hash(sid + "|" + value)).slice(0, 16)) : "";
  const { local: l, remote: r } = route;
  return [
    l.port,
    r.port,
    ...(await Promise.all([tag(subnet(l.ip || r.ip)), tag(l.ip), tag(r.ip)])),
  ];
}
export function checkProof(ours, theirs) {
  const valid = (x) =>
    Array.isArray(x) &&
    x.length === 5 &&
    x.slice(0, 2).every((p) => p === 0 || portOK(p)) &&
    x
      .slice(2)
      .every((h) => typeof h === "string" && /^(?:[0-9a-f]{32})?$/.test(h));
  check(valid(ours) && valid(theirs), "Проверка сети получила неверный ответ.");
  const [lp, rp, prefix, l, r] = ours,
    [otherLocal, otherRemote, network, otherL, otherR] = theirs;
  check(
    prefix &&
      network &&
      (l || r) &&
      (otherL || otherR) &&
      (l || otherR) &&
      (r || otherL),
    hiddenMsg,
  );
  check(
    prefix === network,
    "Телефоны не подтвердили общую локальную подсеть. Проверьте Wi-Fi и VPN.",
  );
  check(
    (!l || !otherR || l === otherR) && (!r || !otherL || r === otherL),
    "Адреса выбранной пары на телефонах не совпали.",
  );
  if (!l || !r || !otherL || !otherR)
    check(
      lp && rp && otherLocal && otherRemote,
      "Safari скрыл адрес и порт. Сверить соединение двух iPhone не удалось.",
    );
  check(
    (!lp || !otherRemote || lp === otherRemote) &&
      (!rp || !otherLocal || rp === otherLocal),
    "UDP-порты выбранной пары на телефонах не совпали.",
  );
  return l && r && otherL && otherR
    ? "Оба адреса проверены"
    : "Сверено по двум iPhone";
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
  const sdp = clean(desc.sdp) + marker;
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
  const tagged = unpack(raw.slice(17));
  if (!tagged.endsWith(marker))
    throw Object.assign(Error(mismatch), { code: "version" });
  return {
    sid,
    release: RELEASE,
    desc: { type, sdp: clean(tagged.slice(0, -marker.length)) },
  };
}
// Bind the visual comparison to both descriptions, including their fingerprints.
export async function comparison(offer, answer) {
  const digest = await hash(offer.trim() + "|" + answer.trim());
  return (new DataView(digest.buffer).getUint32(0) % 100000)
    .toString()
    .padStart(5, "0");
}
