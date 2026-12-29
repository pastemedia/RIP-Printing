// RFC 8010 / RFC 8011 IPP client for CUPS / Gutenprint and IPP-capable wide-format printers.
// Uses only Node.js built-ins (node:http, node:https, node:fs/promises).
const http = require("node:http");
const https = require("node:https");

const HOST_RE = /^[A-Za-z0-9._-]+$/;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const IPP_OPS = {
  PRINT_JOB: 0x0002,
  GET_PRINTER_ATTRIBUTES: 0x000b,
};

const IPP_TAGS = {
  OPERATION_ATTRIBUTES: 0x01,
  JOB_ATTRIBUTES: 0x02,
  END_OF_ATTRIBUTES: 0x03,
  PRINTER_ATTRIBUTES: 0x04,
  UNSUPPORTED_ATTRIBUTES: 0x05,
  // Value tags
  UNSUPPORTED: 0x10,
  UNKNOWN: 0x12,
  NO_VALUE: 0x13,
  INTEGER: 0x21,
  BOOLEAN: 0x22,
  ENUM: 0x23,
  OCTET_STRING: 0x30,
  DATETIME: 0x31,
  RESOLUTION: 0x32,
  RANGE_OF_INTEGER: 0x33,
  TEXT_WITH_LANGUAGE: 0x35,
  NAME_WITH_LANGUAGE: 0x36,
  TEXT_WITHOUT_LANGUAGE: 0x41,
  NAME_WITHOUT_LANGUAGE: 0x42,
  KEYWORD: 0x44,
  URI: 0x45,
  URI_SCHEME: 0x46,
  CHARSET: 0x47,
  NATURAL_LANGUAGE: 0x48,
  MIME_MEDIA_TYPE: 0x49,
};

const STATUS_NAMES = {
  0x0000: "successful-ok",
  0x0001: "successful-ok-ignored-or-substituted-attributes",
  0x0002: "successful-ok-conflicting-attributes",
  0x0400: "client-error-bad-request",
  0x0401: "client-error-forbidden",
  0x0402: "client-error-not-authenticated",
  0x0403: "client-error-not-authorized",
  0x0404: "client-error-not-possible",
  0x0405: "client-error-timeout",
  0x0406: "client-error-not-found",
  0x040a: "client-error-document-format-not-supported",
  0x040b: "client-error-attributes-or-values-not-supported",
  0x0500: "server-error-internal-error",
  0x0501: "server-error-operation-not-supported",
  0x0502: "server-error-service-unavailable",
  0x0503: "server-error-version-not-supported",
  0x0507: "server-error-busy",
};

const PRINTER_STATES = {
  3: "idle",
  4: "processing",
  5: "stopped",
};

const VALUE_TAG_MAP = {
  integer: IPP_TAGS.INTEGER,
  boolean: IPP_TAGS.BOOLEAN,
  enum: IPP_TAGS.ENUM,
  text: IPP_TAGS.TEXT_WITHOUT_LANGUAGE,
  name: IPP_TAGS.NAME_WITHOUT_LANGUAGE,
  keyword: IPP_TAGS.KEYWORD,
  uri: IPP_TAGS.URI,
  charset: IPP_TAGS.CHARSET,
  naturalLanguage: IPP_TAGS.NATURAL_LANGUAGE,
  mimeMediaType: IPP_TAGS.MIME_MEDIA_TYPE,
};

function validateIppUrl(rawUrl) {
  const input = String(rawUrl || "").trim();
  if (!input || input.length > 300) {
    throw Error("Enter a valid IPP URL (max 300 chars)");
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw Error("Invalid IPP URL format");
  }
  const origProto = parsed.protocol.toLowerCase();
  if (!["ipp:", "ipps:", "http:", "https:"].includes(origProto)) {
    throw Error("IPP URL must use ipp://, ipps://, http://, or https://");
  }
  if (parsed.username || parsed.password) {
    throw Error("IPP URL must not include embedded credentials");
  }
  const host = parsed.hostname;
  if (!host || !HOST_RE.test(host)) {
    throw Error("Invalid hostname in IPP URL");
  }
  const defaultPort =
    origProto === "ipp:" || origProto === "ipps:"
      ? 631
      : origProto === "https:"
        ? 443
        : 80;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Error("IPP port must be between 1 and 65535");
  }
  const isSecure = origProto === "ipps:" || origProto === "https:";
  const httpProto = isSecure ? "https:" : "http:";
  const normIppProto = isSecure ? "ipps:" : "ipp:";
  const pathPart =
    parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/ipp/print";
  const query = parsed.search || "";
  const portSuffix = ":" + port;
  const ippUrl = `${normIppProto}//${host}${portSuffix}${pathPart}${query}`;
  const httpUrl = `${httpProto}//${host}${portSuffix}${pathPart}${query}`;
  return {
    ippUrl,
    httpUrl,
    protocol: normIppProto,
    host,
    port,
    path: pathPart + query,
  };
}

function encodeValue(tag, value) {
  if (tag === IPP_TAGS.INTEGER || tag === IPP_TAGS.ENUM) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(Number(value) | 0, 0);
    return b;
  }
  if (tag === IPP_TAGS.BOOLEAN) {
    return Buffer.from([value ? 1 : 0]);
  }
  return Buffer.from(String(value ?? ""), "utf8");
}

function encodeIppRequest({
  version = [2, 0],
  operationId,
  requestId = 1,
  operationAttributes = [],
  data = null,
} = {}) {
  if (!Number.isInteger(operationId)) {
    throw Error("IPP operationId is required");
  }
  const chunks = [];
  const header = Buffer.alloc(9);
  header[0] = version[0] & 0xff;
  header[1] = version[1] & 0xff;
  header.writeUInt16BE(operationId & 0xffff, 2);
  header.writeUInt32BE((requestId >>> 0) & 0xffffffff, 4);
  header[8] = IPP_TAGS.OPERATION_ATTRIBUTES;
  chunks.push(header);

  for (const attr of operationAttributes) {
    if (!attr || !attr.name) continue;
    const tag =
      typeof attr.tag === "number"
        ? attr.tag
        : VALUE_TAG_MAP[attr.tag] || IPP_TAGS.TEXT_WITHOUT_LANGUAGE;
    const nameBuf = Buffer.from(String(attr.name), "ascii");
    const values = Array.isArray(attr.value) ? attr.value : [attr.value];
    values.forEach((v, idx) => {
      const valBuf = encodeValue(tag, v);
      const nBuf = idx === 0 ? nameBuf : Buffer.alloc(0);
      const rec = Buffer.alloc(1 + 2 + nBuf.length + 2 + valBuf.length);
      let off = 0;
      rec[off++] = tag;
      rec.writeUInt16BE(nBuf.length, off);
      off += 2;
      if (nBuf.length) {
        nBuf.copy(rec, off);
        off += nBuf.length;
      }
      rec.writeUInt16BE(valBuf.length, off);
      off += 2;
      if (valBuf.length) {
        valBuf.copy(rec, off);
      }
      chunks.push(rec);
    });
  }

  chunks.push(Buffer.from([IPP_TAGS.END_OF_ATTRIBUTES]));
  if (data && data.length) {
    chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
  }
  return Buffer.concat(chunks);
}

function decodeValue(tag, raw) {
  if (tag === IPP_TAGS.INTEGER || tag === IPP_TAGS.ENUM) {
    return raw.length >= 4 ? raw.readInt32BE(0) : 0;
  }
  if (tag === IPP_TAGS.BOOLEAN) {
    return raw.length >= 1 ? raw[0] !== 0 : false;
  }
  if (tag === IPP_TAGS.RANGE_OF_INTEGER && raw.length >= 8) {
    return { lower: raw.readInt32BE(0), upper: raw.readInt32BE(4) };
  }
  if (tag === IPP_TAGS.RESOLUTION && raw.length >= 9) {
    return {
      crossFeed: raw.readInt32BE(0),
      feed: raw.readInt32BE(4),
      units: raw[8] === 3 ? "dpi" : raw[8] === 4 ? "dpcm" : raw[8],
    };
  }
  if (
    (tag === IPP_TAGS.TEXT_WITH_LANGUAGE ||
      tag === IPP_TAGS.NAME_WITH_LANGUAGE) &&
    raw.length >= 4
  ) {
    const langLen = raw.readUInt16BE(0);
    const textLenOff = 2 + langLen;
    if (textLenOff + 2 <= raw.length) {
      const textLen = raw.readUInt16BE(textLenOff);
      return raw
        .subarray(textLenOff + 2, textLenOff + 2 + textLen)
        .toString("utf8");
    }
  }
  if (
    tag === IPP_TAGS.UNSUPPORTED ||
    tag === IPP_TAGS.UNKNOWN ||
    tag === IPP_TAGS.NO_VALUE
  ) {
    return null;
  }
  return raw.toString("utf8");
}

function groupKeyForTag(tag) {
  if (tag === IPP_TAGS.OPERATION_ATTRIBUTES) return "operationAttributes";
  if (tag === IPP_TAGS.JOB_ATTRIBUTES) return "jobAttributes";
  if (tag === IPP_TAGS.PRINTER_ATTRIBUTES) return "printerAttributes";
  if (tag === IPP_TAGS.UNSUPPORTED_ATTRIBUTES) return "unsupportedAttributes";
  return null;
}

function decodeIppResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    throw Error("Truncated IPP response");
  }
  const version = `${buf[0]}.${buf[1]}`;
  const statusCode = buf.readUInt16BE(2);
  const requestId = buf.readUInt32BE(4);
  const groups = {
    operationAttributes: {},
    jobAttributes: {},
    printerAttributes: {},
    unsupportedAttributes: {},
  };

  let off = 8;
  let currentGroup = null;
  let lastAttrName = null;

  while (off < buf.length) {
    const tag = buf[off++];
    if (tag === IPP_TAGS.END_OF_ATTRIBUTES) break;
    if (tag <= 0x0f) {
      currentGroup = groupKeyForTag(tag);
      lastAttrName = null;
      continue;
    }
    if (off + 2 > buf.length) break;
    const nameLen = buf.readUInt16BE(off);
    off += 2;
    if (off + nameLen + 2 > buf.length) break;
    const name =
      nameLen > 0 ? buf.subarray(off, off + nameLen).toString("utf8") : "";
    off += nameLen;
    const valLen = buf.readUInt16BE(off);
    off += 2;
    if (off + valLen > buf.length) break;
    const rawVal = buf.subarray(off, off + valLen);
    off += valLen;

    if (!currentGroup) continue;
    const target = groups[currentGroup];
    const decoded = decodeValue(tag, rawVal);

    if (nameLen === 0 && lastAttrName) {
      const existing = target[lastAttrName];
      if (Array.isArray(existing)) existing.push(decoded);
      else target[lastAttrName] = [existing, decoded];
    } else if (name) {
      lastAttrName = name;
      if (Object.hasOwn(target, name)) {
        const existing = target[name];
        if (Array.isArray(existing)) existing.push(decoded);
        else target[name] = [existing, decoded];
      } else {
        target[name] = decoded;
      }
    }
  }

  return {
    version,
    statusCode,
    statusName:
      STATUS_NAMES[statusCode] || `0x${statusCode.toString(16).padStart(4, "0")}`,
    requestId,
    ...groups,
  };
}

function sendIppRequest(
  ippUrl,
  requestBuf,
  { payloadStream = null, payloadSize = 0, timeoutMs = 8000 } = {},
) {
  const target = validateIppUrl(ippUrl);
  const transport = target.protocol === "ipps:" ? https : http;
  const totalLen = requestBuf.length + (Number(payloadSize) || 0);

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };

    const req = transport.request(
      {
        hostname: target.host,
        port: target.port,
        path: target.path,
        method: "POST",
        headers: {
          "Content-Type": "application/ipp",
          "Content-Length": totalLen,
          Connection: "close",
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let received = 0;
        res.on("data", (chunk) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            res.destroy();
            done(reject, Error("IPP response exceeded maximum size"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", (err) => done(reject, err));
        res.on("end", () => {
          if (res.statusCode !== 200) {
            done(
              reject,
              Error(`IPP HTTP error ${res.statusCode} from ${target.ippUrl}`),
            );
            return;
          }
          try {
            const parsed = decodeIppResponse(Buffer.concat(chunks));
            done(resolve, parsed);
          } catch (err) {
            done(reject, err);
          }
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(Error("IPP request timed out"));
    });
    req.on("error", (err) => done(reject, err));

    req.write(requestBuf);
    if (payloadStream) {
      payloadStream.on("error", (err) => {
        req.destroy(err);
        done(reject, err);
      });
      payloadStream.pipe(req);
    } else {
      req.end();
    }
  });
}

function asArray(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

async function getPrinterAttributes(ippUrl, { timeoutMs = 4000 } = {}) {
  const target = validateIppUrl(ippUrl);
  const reqBuf = encodeIppRequest({
    operationId: IPP_OPS.GET_PRINTER_ATTRIBUTES,
    requestId: 1,
    operationAttributes: [
      { tag: "charset", name: "attributes-charset", value: "utf-8" },
      {
        tag: "naturalLanguage",
        name: "attributes-natural-language",
        value: "en",
      },
      { tag: "uri", name: "printer-uri", value: target.ippUrl },
      {
        tag: "keyword",
        name: "requested-attributes",
        value: [
          "printer-name",
          "printer-make-and-model",
          "printer-state",
          "printer-state-reasons",
          "printer-is-accepting-jobs",
          "document-format-supported",
          "marker-names",
          "marker-levels",
          "marker-colors",
          "marker-types",
          "media-ready",
        ],
      },
    ],
  });

  const resp = await sendIppRequest(target.ippUrl, reqBuf, { timeoutMs });
  const pa = resp.printerAttributes || {};
  const stateNum = Number(pa["printer-state"]);
  const state = PRINTER_STATES[stateNum] || "unknown";
  const stateReasons = asArray(pa["printer-state-reasons"]).filter(
    (x) => typeof x === "string" && x && x !== "none",
  );
  const formats = asArray(pa["document-format-supported"]).filter(
    (x) => typeof x === "string" && x,
  );
  const mediaReady = asArray(pa["media-ready"]).filter(
    (x) => typeof x === "string" && x,
  );

  const markerNames = asArray(pa["marker-names"]);
  const markerLevels = asArray(pa["marker-levels"]);
  const markerColors = asArray(pa["marker-colors"]);
  const markerTypes = asArray(pa["marker-types"]);
  const count = Math.max(markerNames.length, markerLevels.length);
  const supplies = [];
  for (let i = 0; i < count; i++) {
    const level = markerLevels[i] !== undefined ? Number(markerLevels[i]) : -2;
    const isPercent = Number.isFinite(level) && level >= 0 && level <= 100;
    const status =
      level === -3
        ? "Some remaining"
        : level === -2
          ? "Unknown"
          : level === -1
            ? "Other"
            : isPercent
              ? `${level}%`
              : "Unknown";
    supplies.push({
      name: String(markerNames[i] || `Supply ${i + 1}`),
      level: Number.isFinite(level) ? level : -2,
      max: 100,
      percent: isPercent ? level : null,
      status,
      color: typeof markerColors[i] === "string" ? markerColors[i] : "",
      type: typeof markerTypes[i] === "string" ? markerTypes[i] : "",
    });
  }

  return {
    ok: resp.statusCode <= 0x00ff,
    ippUrl: target.ippUrl,
    name: String(pa["printer-name"] || ""),
    makeAndModel: String(pa["printer-make-and-model"] || ""),
    state,
    stateReasons,
    acceptingJobs:
      pa["printer-is-accepting-jobs"] !== undefined
        ? Boolean(pa["printer-is-accepting-jobs"])
        : null,
    formats,
    supplies,
    mediaReady,
    statusCode: resp.statusCode,
    statusName: resp.statusName,
  };
}

async function printJobIpp(
  ippUrl,
  source,
  size,
  {
    jobName = "OmegaJob",
    documentFormat = "application/octet-stream",
    requestingUserName = "omega",
    timeoutMs = 30000,
  } = {},
) {
  const target = validateIppUrl(ippUrl);
  const cleanJobName =
    String(jobName || "OmegaJob")
      .replace(/[\r\n\0]/g, " ")
      .slice(0, 127) || "OmegaJob";
  const attrs = [
    { tag: "charset", name: "attributes-charset", value: "utf-8" },
    {
      tag: "naturalLanguage",
      name: "attributes-natural-language",
      value: "en",
    },
    { tag: "uri", name: "printer-uri", value: target.ippUrl },
    {
      tag: "name",
      name: "requesting-user-name",
      value: String(requestingUserName || "omega").slice(0, 64),
    },
    { tag: "name", name: "job-name", value: cleanJobName },
    { tag: "mimeMediaType", name: "document-format", value: documentFormat },
  ];

  let resp;
  if (Buffer.isBuffer(source)) {
    const reqBuf = encodeIppRequest({
      operationId: IPP_OPS.PRINT_JOB,
      requestId: 2,
      operationAttributes: attrs,
      data: source,
    });
    resp = await sendIppRequest(target.ippUrl, reqBuf, { timeoutMs });
  } else if (source && typeof source.createReadStream === "function") {
    const byteSize = Number(size);
    if (!Number.isSafeInteger(byteSize) || byteSize <= 0) {
      throw Error("Invalid IPP payload size");
    }
    const headerBuf = encodeIppRequest({
      operationId: IPP_OPS.PRINT_JOB,
      requestId: 2,
      operationAttributes: attrs,
    });
    const stream = source.createReadStream({
      start: 0,
      end: byteSize - 1,
      autoClose: false,
    });
    resp = await sendIppRequest(target.ippUrl, headerBuf, {
      payloadStream: stream,
      payloadSize: byteSize,
      timeoutMs,
    });
  } else {
    throw Error("IPP print source must be a Buffer or FileHandle");
  }

  if (resp.statusCode > 0x00ff) {
    throw Error(`IPP Print-Job rejected: ${resp.statusName}`);
  }
  const ja = resp.jobAttributes || {};
  return {
    jobId: ja["job-id"] !== undefined ? Number(ja["job-id"]) : null,
    jobUri: String(ja["job-uri"] || ""),
    jobState: ja["job-state"] !== undefined ? Number(ja["job-state"]) : null,
    statusCode: resp.statusCode,
    statusName: resp.statusName,
  };
}

module.exports = {
  validateIppUrl,
  encodeIppRequest,
  decodeIppResponse,
  sendIppRequest,
  getPrinterAttributes,
  printJobIpp,
  IPP_OPS,
  IPP_TAGS,
};
