// Pure, framework-free logic for the Device Battery bar widget.
//
// The shell passes plain snapshots of UPower, BlueZ, sysfs and Solaar devices
// into collect(); this file never touches QML or D-Bus, so the merging and
// battery rules can be exercised with node.

// UPower.DeviceKind, as exposed by Quickshell.Services.UPower.
var TYPE = {
  Unknown: 0,
  LinePower: 1,
  Battery: 2,
  Ups: 3,
  Monitor: 4,
  Mouse: 5,
  Keyboard: 6,
  Pda: 7,
  Phone: 8,
  MediaPlayer: 9,
  Tablet: 10,
  Computer: 11,
  GamingInput: 12,
  Pen: 13,
  Touchpad: 14,
  Modem: 15,
  Network: 16,
  Headset: 17,
  Speakers: 18,
  Headphones: 19,
  Video: 20,
  OtherAudio: 21,
  RemoteControl: 22,
  Printer: 23,
  Scanner: 24,
  Camera: 25,
  Wearable: 26,
  Toy: 27,
  BluetoothGeneric: 28
}

var STATE = {
  Unknown: 0,
  Charging: 1,
  Discharging: 2,
  Empty: 3,
  FullyCharged: 4,
  PendingCharge: 5,
  PendingDischarge: 6
}

// Device classes that belong to the machine itself rather than a peripheral.
var SYSTEM_TYPES = [
  TYPE.LinePower,
  TYPE.Battery,
  TYPE.Ups,
  TYPE.Monitor,
  TYPE.Computer,
  TYPE.Modem,
  TYPE.Network
]

var DEFAULT_LOW_THRESHOLD = 20
var MAX_NAME_LENGTH = 80

// Nerd Fonts md-* glyphs live past U+FFFF; String.fromCodePoint avoids the
// four-digit truncation a \uXXXX escape would silently cause.
var KIND_ICONS = {
  mouse: 0xF037D,
  keyboard: 0xF030C,
  touchpad: 0xF07F8,
  gamepad: 0xF0296,
  headset: 0xF02CE,
  speaker: 0xF04C3,
  phone: 0xF011C,
  tablet: 0xF04F6,
  watch: 0xF0589,
  pen: 0xF03EA,
  remote: 0xF0454,
  printer: 0xF042A,
  camera: 0xF0100,
  laptop: 0xF0322,
  generic: 0xF0FB0
}

var TRANSPORT_ICONS = {
  bluetooth: 0xF00AF, // md-bluetooth
  dongle: 0xF0553,    // md-usb (the receiver itself)
  usb: 0xF0553        // md-usb
}


// Name wins over UPower's type: UPower regularly mislabels peripherals
// (an MX Master reported as a keyboard, for example).
var KIND_KEYWORDS = [
  ["touchpad", /\b(touchpad|trackpad|magic pad)\b/i],
  ["mouse", /\b(mouse|trackball|trackpoint|deathadder|basilisk|mx master|mx anywhere|superlight|g pro|viper|m720|m650)\b/i],
  ["keyboard", /\b(keyboard|keychron|kbd|kb|mx keys|mx mechanical)\b/i],
  ["gamepad", /\b(gamepad|game controller|wireless controller|controller|joypad|joy-con|dualsense|dualshock|xbox|8bitdo|stadia)\b/i],
  ["speaker", /\b(speaker|soundbar|boombox|soundlink|jbl|flip \d|charge \d|partybox|homepod|bose flex)\b/i],
  ["headset", /\b(headset|headphone|headphones|earphone|earbud|earbuds|buds|airpods|wh-1000\w*|quietcomfort|qc\d+|bose qc)\b/i],
  ["watch", /\b(watch|band|wearable|fenix|forerunner)\b/i],
  ["pen", /\b(pen|stylus|pencil|s pen)\b/i],
  ["tablet", /\b(tablet|ipad|tab \w+)\b/i],
  ["phone", /\b(phone|pixel|galaxy|iphone|oneplus|xiaomi|redmi)\b/i],
  ["remote", /\b(remote|clicker|presenter)\b/i],
  ["printer", /\b(printer|scanner)\b/i],
  ["camera", /\b(camera|webcam|gopro)\b/i],
  ["laptop", /\b(laptop|notebook|thinkpad|macbook)\b/i]
]

// Coarse kernel buckets. They are not percentages and must never be rendered
// as one; they only drive the icon, the level word, and the low check.
var LEVEL_ORDER = {
  critical: 0,
  low: 1,
  unknown: 2,
  normal: 3,
  high: 4,
  full: 5
}

var LEVEL_LABELS = {
  critical: "Critical",
  low: "Low",
  unknown: "Unknown",
  normal: "Normal",
  high: "High",
  full: "Full"
}

var VALID_LEVELS = {
  critical: true,
  low: true,
  unknown: true,
  normal: true,
  high: true,
  full: true
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value))
}

function codepoint(value) {
  return String.fromCodePoint(value)
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

// Device names come from the kernel, BlueZ or UPower and are untrusted input:
// strip control and bidi-override characters, drop angle brackets so a name
// can never become rich text if it reaches an AutoText sink, collapse
// whitespace, and cap the length.
function cleanText(value, maxLength) {
  if (value === undefined || value === null) return ""
  var text = String(value)
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  var limit = maxLength === undefined ? MAX_NAME_LENGTH : maxLength
  if (!isFinite(limit) || limit < 1) limit = MAX_NAME_LENGTH
  if (text.length > limit) {
    if (/[\ud800-\udbff]/.test(text.charAt(limit - 1))) limit -= 1
    text = text.slice(0, limit)
  }
  return text
}

// Fill %1..%n placeholders in a translated template in a single pass. Chained
// QString.arg() calls can re-scan a placeholder that came from an earlier
// argument (a device name like "Mouse %2"), so dynamic names are inserted by
// this literal substitution instead.
function fillTemplate(template, values) {
  var list = values || []
  return String(template === undefined || template === null ? "" : template)
    .replace(/%([1-9]\d*)/g, function (match, digits) {
      var index = Number(digits) - 1
      return index >= 0 && index < list.length ? String(list[index]) : match
    })
}

// 2.4 GHz receiver records come from the Python helper (hidraw_battery.py).
// The helper only does the hidraw I/O and frame decoding; validation, cache
// fallback for sleeping devices, and display projection live here so they can
// be tested with Node.
function hex4(value) {
  var text = String(value === undefined || value === null ? "" : value).trim().toLowerCase()
  return /^[0-9a-f]{4}$/.test(text) ? text : ""
}

function dongleKind(kind, name) {
  if (kind === "keyboard" || kind === "mouse") return kind
  return kindFromName(name) || "generic"
}

function dongleName(name, kind) {
  var clean = cleanText(name, 48)
  if (clean !== "") return clean
  if (kind === "keyboard") return "Wireless keyboard"
  if (kind === "mouse") return "Wireless mouse"
  return "Wireless device"
}

function parseDongle(raw) {
  var result = { valid: false, devices: [], permissionDenied: false }
  if (typeof raw !== "string") return result
  var text = raw.trim()
  if (text === "" || text.length > 65536) return result
  var parsed
  try { parsed = JSON.parse(text) } catch (error) { return result }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return result
  if (typeof parsed.error === "string" && parsed.error.trim() !== "") return result
  result.valid = true
  result.permissionDenied = parsed.permissionDenied === true
  var list = Array.isArray(parsed.devices) ? parsed.devices : []
  var limit = Math.min(list.length, 32)
  for (var i = 0; i < limit; i++) {
    var item = list[i]
    if (!item || typeof item !== "object") continue
    var vid = hex4(item.vid)
    var pid = hex4(item.pid)
    if (vid === "" || pid === "") continue
    var kind = item.kind === "keyboard" || item.kind === "mouse" ? item.kind : ""
    result.devices.push({
      vid: vid,
      pid: pid,
      kind: kind,
      name: cleanText(item.name, 64),
      ok: item.ok === true,
      percent: item.percent,
      charging: item.charging === true,
      chargingOnly: item.chargingOnly === true,
      reason: cleanText(item.reason, 32)
    })
  }
  return result
}

// Keep a last-known record per receiver so a sleeping mouse or keyboard does
// not disappear between replies. Unplugged receivers are dropped because they
// are absent from the fresh device list.
function mergeDongle(cache, parsed, now) {
  var previous = cache && typeof cache === "object" ? cache : {}
  var devices = parsed && Array.isArray(parsed.devices) ? parsed.devices : []
  var next = Object.create(null)
  var entries = []
  var time = Number(now)
  if (!isFinite(time) || time < 0) time = 0

  for (var i = 0; i < devices.length; i++) {
    var item = devices[i]
    if (!item) continue
    var vid = hex4(item.vid)
    var pid = hex4(item.pid)
    if (vid === "" || pid === "") continue
    var key = "dongle:" + vid + ":" + pid
    if (hasOwn(next, key)) continue
    var previousEntry = hasOwn(previous, key) ? previous[key] : null
    var kind = dongleKind(item.kind, item.name)
    var name = dongleName(item.name, kind)
    var chargingOnly = item.chargingOnly === true
    var percent = -1
    if (!chargingOnly && item.ok === true && item.percent !== null && item.percent !== undefined) {
      var numeric = Number(item.percent)
      if (isFinite(numeric) && numeric >= 0 && numeric <= 100) percent = Math.round(numeric)
    }
    var record = null
    if (chargingOnly || percent >= 0) {
      record = {
        key: key,
        vid: vid,
        pid: pid,
        kind: kind,
        name: name,
        percent: percent,
        charging: chargingOnly || item.charging === true,
        chargingOnly: chargingOnly,
        stale: false,
        updated: time
      }
    } else if (previousEntry && (previousEntry.chargingOnly === true || Number(previousEntry.percent) >= 0)) {
      record = {
        key: key,
        vid: previousEntry.vid || vid,
        pid: previousEntry.pid || pid,
        kind: previousEntry.kind || kind,
        name: previousEntry.name || name,
        percent: Number(previousEntry.chargingOnly === true ? -1 : previousEntry.percent),
        charging: previousEntry.charging === true,
        chargingOnly: previousEntry.chargingOnly === true,
        stale: true,
        updated: Number(previousEntry.updated) || 0
      }
    }
    if (!record) continue
    next[key] = record
    entries.push(record)
  }

  return {
    cache: next,
    entries: entries,
    permissionDenied: !!(parsed && parsed.permissionDenied === true)
  }
}

function kindFromName(name) {
  var text = String(name || "")
  for (var i = 0; i < KIND_KEYWORDS.length; i++) {
    if (KIND_KEYWORDS[i][1].test(text)) return KIND_KEYWORDS[i][0]
  }
  return ""
}

function kindFromType(type) {
  switch (Number(type)) {
    case TYPE.Mouse: return "mouse"
    case TYPE.Keyboard: return "keyboard"
    case TYPE.Touchpad: return "touchpad"
    case TYPE.GamingInput: return "gamepad"
    case TYPE.Headset:
    case TYPE.Headphones: return "headset"
    case TYPE.Speakers:
    case TYPE.OtherAudio: return "speaker"
    case TYPE.Phone:
    case TYPE.Pda: return "phone"
    case TYPE.Tablet: return "tablet"
    case TYPE.Wearable: return "watch"
    case TYPE.Pen: return "pen"
    case TYPE.RemoteControl: return "remote"
    case TYPE.Printer:
    case TYPE.Scanner: return "printer"
    case TYPE.Camera: return "camera"
    case TYPE.Computer: return "laptop"
    default: return ""
  }
}

function kindFromBluezIcon(icon) {
  var text = String(icon || "").toLowerCase()
  if (text.indexOf("mouse") !== -1) return "mouse"
  if (text.indexOf("keyboard") !== -1) return "keyboard"
  if (text.indexOf("headset") !== -1 || text.indexOf("headphone") !== -1) return "headset"
  if (text.indexOf("speaker") !== -1 || text.indexOf("audio") !== -1) return "speaker"
  if (text.indexOf("phone") !== -1) return "phone"
  if (text.indexOf("tablet") !== -1) return "tablet"
  if (text.indexOf("watch") !== -1) return "watch"
  if (text.indexOf("gaming") !== -1 || text.indexOf("joystick") !== -1) return "gamepad"
  if (text.indexOf("computer") !== -1) return "laptop"
  if (text.indexOf("camera") !== -1) return "camera"
  if (text.indexOf("printer") !== -1) return "printer"
  return ""
}

function kindIcon(kind) {
  var value = KIND_ICONS[kind]
  return codepoint(value === undefined ? KIND_ICONS.generic : value)
}

function transportIcon(transport) {
  var value = TRANSPORT_ICONS[transport]
  return codepoint(value === undefined ? TRANSPORT_ICONS.usb : value)
}

// Quickshell reports both UPower percentages and BlueZ battery as a 0..1
// fraction. -1 means there is no usable reading (a sleeping device can also
// report a negative value).
function percentFromFraction(value) {
  var number = Number(value)
  if (!isFinite(number) || number < 0 || number > 1) return -1
  return clamp(Math.round(number * 100), 0, 100)
}

function normalizeLevel(value) {
  var text = String(value === undefined || value === null ? "" : value).trim().toLowerCase()
  if (text === "good") return "normal"
  if (text === "empty") return "critical"
  return VALID_LEVELS[text] ? text : "unknown"
}

function normalizeAddress(value) {
  return String(value === undefined || value === null ? "" : value)
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "")
}

function normalizeSerial(value) {
  return String(value === undefined || value === null ? "" : value)
    .toLowerCase()
    .replace(/[^0-9a-z]/g, "")
}

// Sysfs names are flat ("hidpp_battery_0"); UPower's native path is usually
// the same, but tolerate a full path by comparing the last component.
function powerKey(value) {
  var text = String(value === undefined || value === null ? "" : value).trim().toLowerCase()
  if (text === "") return ""
  while (text.length > 1 && text.charAt(text.length - 1) === "/") text = text.slice(0, -1)
  var slash = text.lastIndexOf("/")
  if (slash !== -1) text = text.slice(slash + 1)
  return text
}

function isHidppPath(value) {
  return String(value || "").toLowerCase().indexOf("hidpp") !== -1
}

function isBluetoothPath(value) {
  var text = String(value || "").toLowerCase()
  if (text.indexOf("bluez") !== -1) return true
  // BlueZ-backed UPower devices use paths like dev_68_F2_1F_97_A4_B8.
  return /^dev[_:][0-9a-f_:]+$/.test(text)
}

function transportFor(device) {
  var path = String(device && device.nativePath || "")
  if (isHidppPath(path)) return "dongle"
  if (isBluetoothPath(path)) return "bluetooth"
  return "usb"
}

function isPeripheral(device) {
  if (!device) return false
  if (device.ready === false) return false
  if (device.isPresent === false) return false
  if (device.isLaptopBattery === true) return false
  var type = Number(device.type)
  if (!isFinite(type)) type = TYPE.Unknown
  if (SYSTEM_TYPES.indexOf(type) !== -1) return false
  return true
}

// Power-supply snapshot produced by the widget:
//   name<TAB>capacity<TAB>capacity_level<TAB>status<TAB>model<TAB>serial
// An empty capacity field means the kernel offers only a coarse level.
function parsePowerSupply(raw) {
  var out = {}
  if (raw === undefined || raw === null) return out
  var lines = String(raw).slice(0, 65536).split("\n")
  var count = Math.min(lines.length, 512)
  for (var i = 0; i < count; i++) {
    var line = lines[i]
    if (line.trim() === "") continue
    var parts = line.split("\t")
    if (parts.length < 3) continue
    var name = String(parts[0]).trim()
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(name)) continue
    if (name === "__proto__" || name === "prototype" || name === "constructor") continue

    var capacityRaw = String(parts[1]).trim()
    var capacity = null
    if (/^\d{1,3}(\.\d+)?$/.test(capacityRaw)) {
      var parsed = Number(capacityRaw)
      if (isFinite(parsed) && parsed >= 0 && parsed <= 100) capacity = parsed
    }

    var levelRaw = String(parts[2]).trim().toLowerCase()
    var level = levelRaw === "" ? "" : normalizeLevel(levelRaw)

    out[name] = {
      capacity: capacity,
      level: level,
      status: String(parts[3] === undefined ? "" : parts[3]).trim().slice(0, 32),
      model: cleanText(parts[4] === undefined ? "" : parts[4]),
      serial: cleanText(parts[5] === undefined ? "" : parts[5], 64)
    }
  }
  return out
}

function powerInfoFor(device, powerSupply) {
  if (!powerSupply || !device) return null
  var key = powerKey(device.nativePath)
  if (key === "" || !hasOwn(powerSupply, key)) return null
  return powerSupply[key] || null
}

function hasRealCapacity(info) {
  return !!(info && info.capacity !== null && info.capacity !== undefined && isFinite(Number(info.capacity)))
}

function isCoarseInfo(info) {
  return !!(info && !hasRealCapacity(info) && typeof info.level === "string" && info.level !== "")
}

function normalizeSerialName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\b(logitech|wireless|usb|receiver|device|mouse|keyboard|optical|advanced|gaming|bluetooth)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function sameName(a, b) {
  var ca = normalizeSerialName(a)
  var cb = normalizeSerialName(b)
  if (ca === "" || cb === "") return false
  if (ca === cb) return true
  return (ca.length >= 4 && cb.indexOf(ca) !== -1) || (cb.length >= 4 && ca.indexOf(cb) !== -1)
}

// Parse `solaar show`. Each device block looks like:
//     1: Wireless Mouse MX Master 3
//         Serial number: 27AD6789
//         Battery: 80%, discharging.
// or a coarse bucket: "Battery: low, discharging."
function parseSolaar(raw) {
  var out = []
  if (raw === undefined || raw === null) return out
  var lines = String(raw).slice(0, 200000).split("\n")
  var count = Math.min(lines.length, 5000)
  var current = null
  for (var i = 0; i < count; i++) {
    var line = lines[i]
    if (line.trim() === "") continue
    var header = /^ {0,6}(\d+):\s+(\S.*)$/.exec(line)
    if (header && !/\{[0-9A-Fa-f]{4}\}/.test(header[2])) {
      if (out.length >= 100) break
      current = { name: cleanText(header[2]), serial: "", percent: -1, level: "", charging: false }
      out.push(current)
      continue
    }
    if (!current) continue
    var serial = /^\s*Serial number:\s*(\S+)/.exec(line)
    if (serial) {
      current.serial = cleanText(serial[1], 64)
      continue
    }
    var battery = /^\s*Battery:\s*(.+)$/.exec(line)
    if (battery && current.percent < 0 && current.level === "") {
      var text = battery[1].trim()
      var percent = /(\d{1,3})\s*%/.exec(text)
      if (percent) {
        current.percent = clamp(Number(percent[1]), 0, 100)
      } else {
        var word = /(critical|low|good|full|empty)/i.exec(text)
        if (word) current.level = normalizeLevel(word[1])
      }
      var tail = text.indexOf(",") >= 0 ? text.slice(text.indexOf(",") + 1) : ""
      current.charging = /recharg|charging/i.test(tail) && !/discharg/i.test(tail)
    }
  }
  var clean = []
  for (var j = 0; j < out.length; j++) {
    if (out[j].percent >= 0 || out[j].level !== "") clean.push(out[j])
  }
  return clean
}

// Best Solaar reading for a UPower device: serial first, then a normalised
// name match.
function solaarFor(device, info, readings) {
  if (!readings || typeof readings.length !== "number" || readings.length === 0) return null
  var serial = info ? normalizeSerial(info.serial) : ""
  var name = device ? device.model : ""
  var byName = null
  for (var i = 0; i < readings.length; i++) {
    var reading = readings[i]
    if (!reading) continue
    var readingSerial = normalizeSerial(reading.serial)
    if (serial !== "" && readingSerial !== "" && readingSerial === serial) return reading
    if (byName === null && sameName(name, reading.name)) byName = reading
  }
  return byName
}

function matchBluetooth(device, bluetoothDevices) {
  var list = bluetoothDevices || []
  if (!device || list.length === 0) return null
  var path = normalizeAddress(device.nativePath)
  var name = String(device.model || "").trim().toLowerCase()

  for (var i = 0; i < list.length; i++) {
    var bt = list[i]
    if (!bt || bt.connected !== true) continue
    var address = normalizeAddress(bt.address)
    if (address.length === 12 && path.indexOf(address) !== -1) return bt
  }
  for (var j = 0; j < list.length; j++) {
    var other = list[j]
    if (!other || other.connected !== true) continue
    var otherName = String(other.name || other.deviceName || "").trim().toLowerCase()
    if (name.length < 3 || otherName.length < 3) continue
    if (name === otherName || name.indexOf(otherName) !== -1 || otherName.indexOf(name) !== -1) return other
  }
  return null
}

// Raw duration pieces so QML can format each number and unit in the user's
// language instead of hard-coding English "1d 2h" suffixes.
function durationParts(seconds) {
  var value = Number(seconds)
  if (!isFinite(value) || value <= 0) return []
  if (value < 60) return [{ unit: "lessThanMinute", value: 0 }]
  var totalMinutes = Math.round(value / 60)
  var days = Math.floor(totalMinutes / 1440)
  var hours = Math.floor((totalMinutes % 1440) / 60)
  var minutes = totalMinutes % 60
  var parts = []
  if (days > 0) parts.push({ unit: "days", value: days })
  if (hours > 0) parts.push({ unit: "hours", value: hours })
  if (minutes > 0 && days === 0) parts.push({ unit: "minutes", value: minutes })
  return parts
}

function formatDuration(seconds) {
  var parts = durationParts(seconds)
  if (parts.length === 0) return ""
  if (parts[0].unit === "lessThanMinute") return "<1m"
  var suffix = { days: "d", hours: "h", minutes: "m" }
  var out = []
  for (var i = 0; i < parts.length; i++) out.push(parts[i].value + suffix[parts[i].unit])
  return out.join(" ")
}

function stateFromStatus(status) {
  switch (String(status || "").toLowerCase().trim()) {
    case "charging": return STATE.Charging
    case "discharging": return STATE.Discharging
    case "full": return STATE.FullyCharged
    case "empty": return STATE.Empty
    default: return STATE.Unknown
  }
}

function buildEntry(device, bt, options, source) {
  var info = powerInfoFor(device, options.powerSupply)
  var coarse = isCoarseInfo(info)
  var levelKey = coarse ? normalizeLevel(info.level) : ""
  var percent = -1

  if (!coarse) {
    var rawPercent = percentFromFraction(device.percentage)
    if (rawPercent >= 0) percent = rawPercent
    else if (hasRealCapacity(info)) percent = clamp(Math.round(Number(info.capacity)), 0, 100)
  }

  var solaarCharging = false
  if (coarse) {
    var reading = solaarFor(device, info, options.solaar)
    if (reading) {
      solaarCharging = reading.charging === true
      if (reading.percent >= 0) {
        percent = clamp(Math.round(reading.percent), 0, 100)
        coarse = false
        levelKey = ""
      } else if (reading.level) {
        levelKey = normalizeLevel(reading.level)
      }
    }
  }

  // BlueZ's Battery1 value is the most direct reading for a connected
  // Bluetooth device. Prefer it over UPower's value and any coarse bucket.
  var btPercent = bt ? percentFromFraction(bt.battery) : -1
  if (bt && btPercent >= 0) {
    percent = btPercent
    coarse = false
    levelKey = ""
  }

  if (percent < 0 && !coarse) return null

  var transport = bt ? "bluetooth" : transportFor(device)
  var state = Number(device.state)
  var status = info ? String(info.status || "").toLowerCase().trim() : ""
  var charging = state === STATE.Charging || state === STATE.PendingCharge || status === "charging" || solaarCharging
  var full = (!coarse && percent >= 100) || state === STATE.FullyCharged || status === "full" || (coarse && levelKey === "full")
  if (full) charging = false

  var threshold = Number(options.lowThreshold)
  if (!isFinite(threshold)) threshold = DEFAULT_LOW_THRESHOLD
  threshold = clamp(threshold, 0, 100)
  var low = false
  if (!charging && !full) {
    if (coarse) low = levelKey === "low" || levelKey === "critical"
    else low = percent >= 0 && percent <= threshold
  }

  var durationKey = ""
  var duration = ""
  var durationUnits = []
  if (charging) {
    var toFull = durationParts(device.timeToFull)
    if (toFull.length > 0) {
      durationKey = "fullIn"
      duration = formatDuration(device.timeToFull)
      durationUnits = toFull
    }
  } else if (!full && !coarse) {
    var toEmpty = durationParts(device.timeToEmpty)
    if (toEmpty.length > 0) {
      durationKey = "remaining"
      duration = formatDuration(device.timeToEmpty)
      durationUnits = toEmpty
    }
  }

  var name = cleanText(device.model)
  if (name === "") name = cleanText(info && info.model)
  if (name === "" && bt) name = cleanText(bt.name || bt.deviceName)
  var kind = kindFromName(name) || kindFromType(device.type) || "generic"
  var keyPart = powerKey(device.nativePath)
  if (keyPart === "") keyPart = name.toLowerCase() || "unnamed"

  return {
    key: source + ":" + keyPart,
    name: name,
    kind: kind,
    icon: kindIcon(kind),
    transport: transport,
    transportIcon: transportIcon(transport),
    percent: coarse ? -1 : percent,
    coarse: coarse,
    levelKey: coarse ? levelKey : "",
    charging: charging,
    chargingOnly: false,
    full: full,
    low: low,
    durationKey: durationKey,
    duration: duration,
    durationParts: durationUnits,
    source: source,
    stale: false
  }
}

function valueText(entry) {
  if (!entry) return ""
  if (entry.chargingOnly === true) return "Charging"
  if (entry.percent >= 0) return entry.percent + "%"
  return LEVEL_LABELS[entry.levelKey] || LEVEL_LABELS.unknown
}

function bluetoothKey(bt) {
  var address = normalizeAddress(bt && bt.address)
  if (address !== "") return address
  return String(bt && (bt.name || bt.deviceName) || "").trim().toLowerCase()
}

function coveredByName(name, entries) {
  var needle = String(name || "").trim().toLowerCase()
  if (needle.length < 3) return false
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].transport !== "bluetooth") continue
    var existing = String(entries[i].name || "").trim().toLowerCase()
    if (existing.length < 3) continue
    if (existing === needle || existing.indexOf(needle) !== -1 || needle.indexOf(existing) !== -1) return true
  }
  return false
}

function sortPriority(entry) {
  if (entry.low) return 0
  if (entry.percent >= 0 && !entry.charging) return 1
  if (entry.percent < 0 && !entry.charging) return 2
  if (entry.percent >= 0) return 3
  return 4
}

function compareEntries(a, b) {
  var pa = sortPriority(a)
  var pb = sortPriority(b)
  if (pa !== pb) return pa - pb
  var aNumeric = a.percent >= 0
  var bNumeric = b.percent >= 0
  if (aNumeric && bNumeric) return a.percent - b.percent
  if (!aNumeric && !bNumeric) {
    var la = LEVEL_ORDER[a.levelKey] === undefined ? LEVEL_ORDER.unknown : LEVEL_ORDER[a.levelKey]
    var lb = LEVEL_ORDER[b.levelKey] === undefined ? LEVEL_ORDER.unknown : LEVEL_ORDER[b.levelKey]
    return la - lb
  }
  return aNumeric ? -1 : 1
}

// Build the display list from live snapshots.
//
// options:
//   powerSupply       - parsed sysfs snapshot (see parsePowerSupply)
//   powerSupplyReady  - false before the first sysfs snapshot has landed
//   solaar            - parsed Solaar readings (see parseSolaar)
//   lowThreshold      - percentage at or below which a discharging device is low
function collect(upowerDevices, bluetoothDevices, options) {
  options = options || {}
  var upower = upowerDevices || []
  var bluetooth = bluetoothDevices || []
  var powerSupply = options.powerSupply || null
  var entries = []
  var seenKeys = Object.create(null)
  var seenPower = Object.create(null)
  var seenBluetooth = Object.create(null)

  for (var i = 0; i < upower.length; i++) {
    var device = upower[i]
    if (!isPeripheral(device)) continue
    // A HID++ device before the sysfs snapshot is a synthetic 10 %/50 %
    // bucket from UPower; wait for sysfs instead of flashing a fake number.
    if (options.powerSupplyReady === false && isHidppPath(device.nativePath)) continue
    var bt = matchBluetooth(device, bluetooth)
    var entry = buildEntry(device, bt, options, "upower")
    if (!entry) continue
    if (seenKeys[entry.key]) continue
    seenKeys[entry.key] = true
    var key = powerKey(device.nativePath)
    if (key !== "") seenPower[key] = true
    if (bt) seenBluetooth[bluetoothKey(bt)] = true
    entries.push(entry)
  }

  // UPower drops HID++ peripherals while they charge because the kernel only
  // reports a receiver-backed device as present when it is discharging or
  // full. Re-add any receiver-backed supply still present in sysfs.
  if (powerSupply) {
    for (var sysName in powerSupply) {
      if (!hasOwn(powerSupply, sysName)) continue
      if (!/^hidpp/i.test(sysName)) continue
      if (seenPower[sysName]) continue
      var info = powerSupply[sysName]
      if (!info || (info.capacity === null && !info.level)) continue
      var fake = {
        model: info.model || "",
        nativePath: sysName,
        type: TYPE.Unknown,
        isPresent: true,
        ready: true,
        percentage: -1,
        state: stateFromStatus(info.status)
      }
      var synthesized = buildEntry(fake, null, options, "sysfs")
      if (!synthesized) continue
      if (seenKeys[synthesized.key]) continue
      seenKeys[synthesized.key] = true
      entries.push(synthesized)
    }
  }

  // BlueZ-only battery sources: connected devices whose Battery1 profile
  // UPower has not picked up (or does not expose).
  for (var j = 0; j < bluetooth.length; j++) {
    var btDevice = bluetooth[j]
    if (!btDevice || btDevice.connected !== true || btDevice.batteryAvailable !== true) continue
    var percent = percentFromFraction(btDevice.battery)
    if (percent < 0) continue
    var btKey = bluetoothKey(btDevice)
    if (btKey !== "" && seenBluetooth[btKey]) continue
    var btName = cleanText(btDevice.name || btDevice.deviceName)
    if (coveredByName(btName, entries)) continue
    var entryKey = "bluetooth:" + (btKey || btName.toLowerCase() || j)
    if (seenKeys[entryKey]) continue
    seenKeys[entryKey] = true

    var threshold = Number(options.lowThreshold)
    if (!isFinite(threshold)) threshold = DEFAULT_LOW_THRESHOLD
    threshold = clamp(threshold, 0, 100)
    var kind = kindFromName(btName) || kindFromBluezIcon(btDevice.icon) || "generic"
    var full = percent >= 100
    entries.push({
      key: entryKey,
      name: btName,
      kind: kind,
      icon: kindIcon(kind),
      transport: "bluetooth",
      transportIcon: transportIcon("bluetooth"),
      percent: percent,
      coarse: false,
      levelKey: "",
      charging: false,
      chargingOnly: false,
      full: full,
      low: !full && percent <= threshold,
      durationKey: "",
      duration: "",
      durationParts: [],
      source: "bluetooth",
      stale: false
    })
  }

  // 2.4 GHz receivers that only speak a vendor HID protocol (Compx keyboards,
  // AJAZZ/YJX mice). Records are already projected by mergeDongle().
  var dongle = options.dongle || []
  for (var k = 0; k < dongle.length; k++) {
    var deviceRec = dongle[k]
    if (!deviceRec) continue
    var dVid = hex4(deviceRec.vid)
    var dPid = hex4(deviceRec.pid)
    if (dVid === "" || dPid === "") continue
    var dKey = "dongle:" + dVid + ":" + dPid
    if (seenKeys[dKey]) continue
    seenKeys[dKey] = true

    var dKind = dongleKind(deviceRec.kind, deviceRec.name)
    var dName = dongleName(deviceRec.name, dKind)
    var dChargingOnly = deviceRec.chargingOnly === true
    var dPercent = -1
    if (!dChargingOnly && deviceRec.percent !== null && deviceRec.percent !== undefined) {
      var dNumeric = Number(deviceRec.percent)
      if (isFinite(dNumeric) && dNumeric >= 0 && dNumeric <= 100) dPercent = Math.round(dNumeric)
    }
    if (!dChargingOnly && dPercent < 0) continue
    var dCharging = dChargingOnly || deviceRec.charging === true
    var dThreshold = Number(options.lowThreshold)
    if (!isFinite(dThreshold)) dThreshold = DEFAULT_LOW_THRESHOLD
    dThreshold = clamp(dThreshold, 0, 100)
    var dFull = !dChargingOnly && !dCharging && dPercent >= 100
    entries.push({
      key: dKey,
      name: dName,
      kind: dKind,
      icon: kindIcon(dKind),
      transport: "dongle",
      transportIcon: transportIcon("dongle"),
      percent: dPercent,
      coarse: false,
      levelKey: "",
      charging: dCharging,
      chargingOnly: dChargingOnly,
      full: dFull,
      low: !dCharging && !dFull && dPercent >= 0 && dPercent <= dThreshold,
      durationKey: "",
      duration: "",
      durationParts: [],
      source: "dongle",
      stale: deviceRec.stale === true
    })
  }

  entries.sort(compareEntries)
  return entries
}

function summary(entries) {
  var list = entries || []
  var result = { count: list.length, charging: 0, alert: false, lowest: -1, lowestKey: "" }
  for (var i = 0; i < list.length; i++) {
    var entry = list[i]
    if (!entry) continue
    if (entry.charging) result.charging++
    if (entry.low) result.alert = true
    if (!entry.charging && entry.percent >= 0 && (result.lowest < 0 || entry.percent < result.lowest)) {
      result.lowest = entry.percent
      result.lowestKey = entry.key
    }
  }
  return result
}

// Sample snapshots used only by previews and tests (never by live data).
function demo(mode) {
  var key = String(mode || "").trim().toLowerCase()
  if (key === "" || key === "live") return null
  if (key === "empty") return { upower: [], bluetooth: [], powerSupply: {}, solaar: [], dongle: [] }

  if (key === "dongle") {
    return {
      upower: [],
      bluetooth: [],
      powerSupply: {},
      solaar: [],
      dongle: [
        {
          key: "dongle:3554:fa09",
          vid: "3554",
          pid: "fa09",
          kind: "keyboard",
          name: "Wireless keyboard",
          percent: 64,
          charging: false,
          chargingOnly: false,
          stale: false,
          updated: 0
        },
        {
          key: "dongle:a8a5:2255",
          vid: "a8a5",
          pid: "2255",
          kind: "mouse",
          name: "AJAZZ wireless mouse",
          percent: 38,
          charging: false,
          chargingOnly: false,
          stale: false,
          updated: 0
        }
      ]
    }
  }

  var mxMaster = {
    model: "MX Master 3S",
    type: TYPE.Mouse,
    nativePath: "hidpp_battery_0",
    percentage: 0.64,
    state: STATE.Discharging,
    isPresent: true,
    ready: true,
    timeToEmpty: 90000,
    timeToFull: 0
  }
  var mxSupply = {
    capacity: 64,
    level: "Normal",
    status: "Discharging",
    model: "MX Master 3S",
    serial: "MX3S0001"
  }

  if (key === "single") {
    return { upower: [mxMaster], bluetooth: [], powerSupply: { hidpp_battery_0: mxSupply }, solaar: [] }
  }

  if (key === "low") {
    var lowMouse = {
      model: "MX Master 3S",
      type: TYPE.Mouse,
      nativePath: "hidpp_battery_0",
      percentage: 0.08,
      state: STATE.Discharging,
      isPresent: true,
      ready: true,
      timeToEmpty: 3600,
      timeToFull: 0
    }
    var lowSupply = {
      capacity: 8,
      level: "Low",
      status: "Discharging",
      model: "MX Master 3S",
      serial: "MX3S0001"
    }
    return { upower: [lowMouse], bluetooth: [], powerSupply: { hidpp_battery_0: lowSupply }, solaar: [] }
  }

  if (key === "coarse") {
    var k380 = {
      model: "Logitech K380",
      type: TYPE.Keyboard,
      nativePath: "hidpp_battery_1",
      percentage: 0.5,
      state: STATE.Discharging,
      isPresent: true,
      ready: true,
      timeToEmpty: 0,
      timeToFull: 0
    }
    var k380Supply = {
      capacity: null,
      level: "Low",
      status: "Discharging",
      model: "Logitech K380",
      serial: "K3800001"
    }
    return { upower: [k380], bluetooth: [], powerSupply: { hidpp_battery_1: k380Supply }, solaar: [] }
  }

  if (key === "mixed") {
    var upower = [
      mxMaster,
      {
        model: "Bose QC35 II",
        type: TYPE.Headphones,
        nativePath: "dev_11_22_33_44_55_66",
        percentage: 0.72,
        state: STATE.Discharging,
        isPresent: true,
        ready: true,
        timeToEmpty: 0,
        timeToFull: 0
      },
      {
        model: "Xbox Wireless Controller",
        type: TYPE.GamingInput,
        nativePath: "usb_controller_0",
        percentage: 0.85,
        state: STATE.Charging,
        isPresent: true,
        ready: true,
        timeToEmpty: 0,
        timeToFull: 1800
      },
      {
        model: "Logitech K380",
        type: TYPE.Keyboard,
        nativePath: "hidpp_battery_1",
        percentage: 0.5,
        state: STATE.Discharging,
        isPresent: true,
        ready: true,
        timeToEmpty: 0,
        timeToFull: 0
      }
    ]
    var bluetooth = [
      {
        address: "AA:BB:CC:DD:EE:FF",
        name: "Keychron K3",
        deviceName: "Keychron K3",
        icon: "input-keyboard",
        connected: true,
        batteryAvailable: true,
        battery: 0.18
      },
      {
        address: "11:22:33:44:55:66",
        name: "Bose QC35 II",
        deviceName: "Bose QC35 II",
        icon: "audio-headphones",
        connected: true,
        batteryAvailable: true,
        battery: 0.72
      }
    ]
    var powerSupply = {
      hidpp_battery_0: mxSupply,
      hidpp_battery_1: {
        capacity: null,
        level: "Normal",
        status: "Discharging",
        model: "Logitech K380",
        serial: "K3800001"
      }
    }
    return { upower: upower, bluetooth: bluetooth, powerSupply: powerSupply, solaar: [] }
  }

  return null
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    TYPE: TYPE,
    STATE: STATE,
    DEFAULT_LOW_THRESHOLD: DEFAULT_LOW_THRESHOLD,
    KIND_ICONS: KIND_ICONS,
    codepoint: codepoint,
    cleanText: cleanText,
    fillTemplate: fillTemplate,
    hex4: hex4,
    parseDongle: parseDongle,
    mergeDongle: mergeDongle,
    kindFromName: kindFromName,
    kindFromType: kindFromType,
    kindFromBluezIcon: kindFromBluezIcon,
    kindIcon: kindIcon,
    transportIcon: transportIcon,
    percentFromFraction: percentFromFraction,
    normalizeLevel: normalizeLevel,
    normalizeAddress: normalizeAddress,
    normalizeSerial: normalizeSerial,
    powerKey: powerKey,
    isHidppPath: isHidppPath,
    isBluetoothPath: isBluetoothPath,
    transportFor: transportFor,
    isPeripheral: isPeripheral,
    parsePowerSupply: parsePowerSupply,
    powerInfoFor: powerInfoFor,
    hasRealCapacity: hasRealCapacity,
    isCoarseInfo: isCoarseInfo,
    parseSolaar: parseSolaar,
    solaarFor: solaarFor,
    matchBluetooth: matchBluetooth,
    durationParts: durationParts,
    formatDuration: formatDuration,
    stateFromStatus: stateFromStatus,
    valueText: valueText,
    collect: collect,
    summary: summary,
    demo: demo
  }
}
