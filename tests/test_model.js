const M = require('../Model.js')

let pass = 0
let fail = 0
function check(condition, label, detail) {
  if (condition) {
    pass++
    console.log('ok   ' + label)
  } else {
    fail++
    console.log('FAIL ' + label + (detail ? '\n     ' + detail : ''))
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  check(a === e, label, 'expected ' + e + '\n     actual   ' + a)
}
const cp = n => String.fromCodePoint(n)
const T = M.TYPE

// ---- percentage and coercion ----
eq(M.percentFromFraction(0.64), 64, 'UPower 0..1 fraction becomes 64%')
eq(M.percentFromFraction(1), 100, 'fraction 1 is 100%')
eq(M.percentFromFraction(0), 0, 'fraction 0 is 0%')
eq(M.percentFromFraction(-0.01), -1, 'negative sleeping reading is unknown')
eq(M.percentFromFraction(1.5), -1, 'out-of-range reading is unknown')
eq(M.percentFromFraction('nonsense'), -1, 'non-numeric reading is unknown')
eq(M.normalizeLevel('Good'), 'normal', 'kernel Good maps to normal')
eq(M.normalizeLevel('empty'), 'critical', 'kernel empty maps to critical')
eq(M.normalizeLevel('weird'), 'unknown', 'unknown level word maps to unknown')
eq(M.valueText({ percent: 64, levelKey: '' }), '64%', 'numeric value text')
eq(M.valueText({ percent: -1, levelKey: 'low' }), 'Low', 'coarse value text is a word, not a number')
eq(M.valueText({ percent: -1, levelKey: '' }), 'Unknown', 'missing level falls back to Unknown')

// ---- sanitising names for every text sink ----
eq(M.cleanText('  MX   Master\n3S  '), 'MX Master 3S', 'whitespace and newlines collapse')
eq(M.cleanText('<img src="https://example.invalid/x">Mouse'), 'img src="https://example.invalid/x"Mouse', 'markup brackets are removed')
eq(M.cleanText('Mouse\u202Eevil'), 'Mouse evil', 'bidi override is removed')
eq([...M.cleanText('x'.repeat(200))].length, 80, 'long names are capped at 80 characters')
check(!M.cleanText('<b>Mouse</b>').includes('<') && !M.cleanText('<b>Mouse</b>').includes('>'), 'no angle brackets survive')
eq(M.cleanText(null), '', 'null name is empty')
eq(M.cleanText(undefined), '', 'undefined name is empty')
eq(M.fillTemplate('%1 %2 — %3 · %4', ['A %2', 'B %1', 'C', 'D']), 'A %2 B %1 — C · D', 'inserted placeholders are not substituted again')
eq(M.fillTemplate('%1 left', [42]), '42 left', 'template placeholders fill')
eq(M.fillTemplate('%1 %5', ['x']), 'x %5', 'missing placeholders are kept')
eq(M.fillTemplate('100% done', []), '100% done', 'bare percent signs are untouched')

// ---- kind and transport classification ----
eq(M.kindFromName('Logitech MX Master 3'), 'mouse', 'MX Master is a mouse')
eq(M.kindFromName('Logitech MX Keys'), 'keyboard', 'MX Keys is a keyboard')
eq(M.kindFromName('Bose QC35 II'), 'headset', 'QC35 is a headset')
eq(M.kindFromName('JBL Flip 6'), 'speaker', 'JBL Flip is a speaker')
eq(M.kindFromName('DualSense Wireless Controller'), 'gamepad', 'DualSense is a gamepad')
eq(M.kindFromName('Pixel 8'), 'phone', 'Pixel is a phone')
eq(M.kindFromName('Galaxy Tab S9'), 'tablet', 'Tab is a tablet')
eq(M.kindFromType(T.GamingInput), 'gamepad', 'UPower GamingInput type')
eq(M.kindFromType(T.Wearable), 'watch', 'UPower Wearable type')
eq(M.kindFromBluezIcon('input-mouse'), 'mouse', 'BlueZ icon fallback mouse')
eq(M.kindFromBluezIcon('audio-headset'), 'headset', 'BlueZ icon fallback headset')
eq(M.kindFromBluezIcon('unknown-icon'), '', 'unrecognised BlueZ icon')
eq(M.collect([{
  model: 'Logitech MX Master 3',
  type: T.Keyboard,
  nativePath: 'hidpp_battery_0',
  percentage: 0.8,
  state: M.STATE.Discharging,
  isPresent: true,
  ready: true
}], [], {}).map(x => x.kind), ['mouse'], 'device name beats UPower mislabelling')
eq(M.kindIcon('gamepad'), cp(0xF0296), 'gamepad glyph is the Nerd Font md-gamepad')
eq(M.transportIcon('bluetooth'), cp(0xF00AF), 'Bluetooth transport glyph')
eq(M.transportIcon('dongle'), cp(0xF0553), 'dongle transport glyph')
eq([...M.kindIcon('generic')].length, 1, 'generic icon is one codepoint')
eq([...M.transportIcon('usb')].length, 1, 'transport icon is one codepoint')
eq(M.transportFor({ nativePath: 'hidpp_battery_0' }), 'dongle', 'hidpp path is a 2.4 GHz receiver')
eq(M.transportFor({ nativePath: '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF' }), 'bluetooth', 'BlueZ path is Bluetooth')
eq(M.transportFor({ nativePath: 'usb_controller_0' }), 'usb', 'USB path is USB')
eq(M.isHidppPath('/sys/class/power_supply/hidpp_battery_1'), true, 'full hidpp path detected')
eq(M.isBluetoothPath('dev_aa_bb_cc_dd_ee_ff'), true, 'dev_ MAC path detected')
eq(M.isBluetoothPath('usb_controller_0'), false, 'USB path is not Bluetooth')

// ---- filtering system power devices ----
const laptop = { model: 'ASUS A32-K55', type: T.Battery, nativePath: 'BAT1', isPresent: true, isLaptopBattery: true, percentage: 1, state: M.STATE.FullyCharged, ready: true }
const linePower = { model: 'ACAD', type: T.LinePower, nativePath: 'ACAD', isPresent: true, percentage: 0, ready: true }
const display = { model: 'DisplayDevice', type: T.Battery, nativePath: 'DisplayDevice', isPresent: false, percentage: 0, ready: true }
const notReady = { model: 'Starting Mouse', type: T.Mouse, nativePath: 'hidpp_battery_2', isPresent: true, percentage: 0.5, ready: false }
eq(M.isPeripheral(laptop), false, 'laptop battery is not a peripheral')
eq(M.isPeripheral(linePower), false, 'line power is not a peripheral')
eq(M.isPeripheral(display), false, 'absent UPower device is not a peripheral')
eq(M.isPeripheral(notReady), false, 'not-yet-ready device is not a peripheral')
eq(M.collect([laptop, linePower, display, notReady], [], {}, []).length, 0, 'system devices never reach the list')

// ---- sysfs snapshot ----
const rawPower = [
  'BAT1\t100\tFull\tDischarging\tASUS A32-K55\t',
  'hidpp_battery_0\t64\tNormal\tDischarging\tMX Master 3S\tMX3S0001',
  'hidpp_battery_1\t\tLow\tDischarging\tLogitech K380\tK3800001',
  'hidpp_battery_2\t\tHigh\tCharging\tMX Keys\tKEYS0002',
  'hidpp_battery_3\tabc\tGood\tCharging\tBroken Device\t',
  '__proto__\t50\tNormal\tDischarging\tEvil\t',
  'bad name\t50\tNormal\tDischarging\tEvil\t'
].join('\n')
const ps = M.parsePowerSupply(rawPower)
eq(ps.BAT1.capacity, 100, 'numeric capacity parsed')
eq(ps.hidpp_battery_0.capacity, 64, 'hidpp capacity parsed')
eq(ps.hidpp_battery_0.status, 'Discharging', 'status parsed')
eq(ps.hidpp_battery_0.model, 'MX Master 3S', 'model parsed')
eq(ps.hidpp_battery_0.serial, 'MX3S0001', 'serial parsed')
eq(ps.hidpp_battery_1.capacity, null, 'missing capacity is null, not zero')
eq(ps.hidpp_battery_1.level, 'low', 'coarse level normalised')
eq(ps.hidpp_battery_3.capacity, null, 'non-numeric capacity becomes null')
eq(ps.hidpp_battery_3.level, 'normal', 'Good capacity level normalised')
eq(ps.hidpp_battery_3.status, 'Charging', 'status survives bad capacity')
check(!Object.prototype.hasOwnProperty.call(ps, '__proto__'), 'proto pollution entry rejected')
check(!Object.prototype.hasOwnProperty.call(ps, 'bad name'), 'invalid power_supply name rejected')
eq(Object.keys(M.parsePowerSupply('')).length, 0, 'empty snapshot is empty map')
eq(M.powerKey('/sys/class/power_supply/hidpp_battery_0/'), 'hidpp_battery_0', 'powerKey takes last path component')
eq(M.powerKey('hidpp_battery_0'), 'hidpp_battery_0', 'powerKey keeps flat names')
eq(M.powerInfoFor({ nativePath: 'hidpp_battery_0' }, ps).model, 'MX Master 3S', 'power info looked up by native path')

// ---- Solaar parsing and matching ----
const solaarRaw = [
  '  1: Unifying Receiver',
  '     Serial number: RECV0001',
  '     Battery: unavailable.',
  '  2: MX Master 3S',
  '     Serial number: MX3S0001',
  '     Battery: 82%, discharging.',
  '  3: K380 Multi-Device Keyboard',
  '     Serial number: K3800001',
  '     Battery: low, discharging.',
  '  4: MX Keys',
  '     Serial number: KEYS0002',
  '     Battery: 55%, recharging.',
  '  5: {1234} feature line that is not a device',
  '     Battery: 99%, charging.'
].join('\n')
const solaar = M.parseSolaar(solaarRaw)
eq(solaar.length, 3, 'Solaar devices without battery are dropped')
eq(solaar[0].name, 'MX Master 3S', 'Solaar name parsed')
eq(solaar[0].percent, 82, 'Solaar percentage parsed')
eq(solaar[0].charging, false, 'Solaar discharging state parsed')
eq(solaar[1].level, 'low', 'Solaar coarse level parsed')
eq(solaar[2].percent, 55, 'Solaar charging percentage parsed')
eq(solaar[2].charging, true, 'Solaar recharging state parsed')
const mxPs = { capacity: null, level: 'unknown', status: 'Discharging', model: 'Wireless Mouse MX Master 3', serial: 'mx3s0001' }
eq(M.solaarFor({ model: 'Wireless Mouse MX Master 3' }, mxPs, solaar).percent, 82, 'Solaar serial match wins over name')
const nameOnly = M.parseSolaar('  1: MX Master 3\n     Battery: 44%, discharging.')
eq(M.solaarFor({ model: 'Logitech MX Master 3' }, {}, nameOnly).percent, 44, 'Solaar normalised name match')
eq(M.solaarFor({ model: 'Unrelated' }, {}, solaar), null, 'unrelated Solaar device does not match')
eq(M.formatDuration(0), '', 'zero duration is empty')
eq(M.formatDuration(45), '<1m', 'sub-minute duration')
eq(M.formatDuration(3600), '1h', 'one-hour duration')
eq(M.formatDuration(3900), '1h 5m', 'hour and minute duration')
eq(M.formatDuration(90000), '1d 1h', 'day and hour duration')
eq(M.formatDuration(172800), '2d', 'day duration omits zero minutes')
eq(M.durationParts(3900), [{ unit: 'hours', value: 1 }, { unit: 'minutes', value: 5 }], 'duration parts for localisation')
eq(M.durationParts(30), [{ unit: 'lessThanMinute', value: 0 }], 'sub-minute duration part')

// ---- collecting and sorting UPower devices ----
const mxMaster = {
  model: 'MX Master 3S',
  type: T.Mouse,
  nativePath: 'hidpp_battery_0',
  percentage: 0.64,
  state: M.STATE.Discharging,
  isPresent: true,
  ready: true,
  timeToEmpty: 90000,
  timeToFull: 0
}
const mxSupply = { capacity: 64, level: 'normal', status: 'Discharging', model: 'MX Master 3S', serial: 'MX3S0001' }
const xbox = {
  model: 'Xbox Wireless Controller',
  type: T.GamingInput,
  nativePath: 'usb_controller_0',
  percentage: 0.85,
  state: M.STATE.Charging,
  isPresent: true,
  ready: true,
  timeToEmpty: 0,
  timeToFull: 1800
}
const sleeping = { model: 'Sleeping Mouse', type: T.Mouse, nativePath: 'usb_sleep_0', percentage: -0.01, state: M.STATE.Unknown, isPresent: true, ready: true }
const list = M.collect([mxMaster, xbox, sleeping, laptop], [], {
  powerSupply: { hidpp_battery_0: mxSupply },
  lowThreshold: 20
})
eq(list.map(x => x.name), ['MX Master 3S', 'Xbox Wireless Controller'], 'sleeping and system devices dropped; ascending sort')
eq(list[0].percent, 64, 'numeric percentage projected')
eq(list[0].transport, 'dongle', 'hidpp UPower device marked dongle')
eq(list[0].durationKey, 'remaining', 'time-to-empty attached')
eq(list[0].duration, '1d 1h', 'time-to-empty formatted for compatibility')
eq(list[0].durationParts.length, 2, 'localisable duration parts attached')
eq(list[1].charging, true, 'charging state projected')
eq(list[1].durationKey, 'fullIn', 'time-to-full attached while charging')
eq(list[1].duration, '30m', 'time-to-full formatted')
eq(list[1].low, false, 'charging device is never low')
eq(list[1].transport, 'usb', 'non-hidpp, non-BlueZ path marked USB')
eq(list[0].low, false, '64% is not low')
eq(M.summary(list), { count: 2, charging: 1, alert: false, lowest: 64, lowestKey: 'upower:hidpp_battery_0' }, 'summary counts and lowest non-charging value')

// ---- Bluetooth matching, Battery1 override and dedupe ----
const btHeadset = {
  address: '11:22:33:44:55:66',
  name: 'Bose QC35 II',
  deviceName: 'Bose QC35 II',
  icon: 'audio-headphones',
  connected: true,
  batteryAvailable: true,
  battery: 0.72
}
const upowerHeadset = {
  model: 'Bose QC35 II',
  type: T.Headphones,
  nativePath: 'dev_11_22_33_44_55_66',
  percentage: 0.5,
  state: M.STATE.Discharging,
  isPresent: true,
  ready: true
}
const mergedBt = M.collect([upowerHeadset], [btHeadset], {})
eq(mergedBt.length, 1, 'UPower and BlueZ copy of one headset are merged')
eq(mergedBt[0].percent, 72, 'BlueZ Battery1 percentage beats UPower value')
eq(mergedBt[0].transport, 'bluetooth', 'matched UPower device is Bluetooth')
eq(mergedBt[0].kind, 'headset', 'merged device keeps inferred kind')
const btByName = { ...btHeadset, address: 'AA:AA:AA:AA:AA:AA' }
const mergedByName = M.collect([{ ...upowerHeadset, nativePath: 'unknown_path' }], [btByName], {})
eq(mergedByName.length, 1, 'UPower and BlueZ copies also merge by name')
eq(mergedByName[0].percent, 72, 'BlueZ percentage wins in name-matched merge')
const btOnly = {
  address: 'AA:BB:CC:DD:EE:FF',
  name: 'Keychron K3',
  deviceName: 'Keychron K3',
  icon: 'input-keyboard',
  connected: true,
  batteryAvailable: true,
  battery: 0.18
}
const btOnlyList = M.collect([], [btOnly, { ...btOnly, address: '00:00:00:00:00:01', connected: false }, { ...btOnly, address: '00:00:00:00:00:02', batteryAvailable: false }], { lowThreshold: 20 })
eq(btOnlyList.length, 1, 'only connected BlueZ devices with battery are added')
eq(btOnlyList[0].name, 'Keychron K3', 'BlueZ-only device name projected')
eq(btOnlyList[0].percent, 18, 'BlueZ-only device percentage projected')
eq(btOnlyList[0].transport, 'bluetooth', 'BlueZ-only device marked Bluetooth')
eq(btOnlyList[0].low, true, 'BlueZ-only low battery flags alert')
eq(btOnlyList[0].source, 'bluetooth', 'BlueZ-only source tagged')
const btFull = M.collect([], [{ ...btOnly, name: 'Full Mouse', battery: 1 }], { lowThreshold: 100 })
eq(btFull[0].full, true, 'BlueZ-only 100% is full')
eq(btFull[0].low, false, 'BlueZ-only full device is never low')
const btProtoName = M.collect([], [{
  address: '', name: 'constructor', deviceName: 'constructor', icon: 'input-mouse',
  connected: true, batteryAvailable: true, battery: 0.5
}], {})
eq(btProtoName.map(x => x.name), ['constructor'], 'Bluetooth-only name matching an Object prototype key is still listed')
const hostileBt = M.collect([], [{ ...btOnly, name: '<img src=x onerror=alert(1)>Keychron', deviceName: '' }], {})
eq(hostileBt[0].name, 'img src=x onerror=alert(1)Keychron', 'hostile BlueZ name is stripped before reaching a tooltip')

// ---- coarse HID++ levels and Solaar ----
const k380 = {
  model: 'Logitech K380',
  type: T.Keyboard,
  nativePath: 'hidpp_battery_1',
  percentage: 0.5,
  state: M.STATE.Discharging,
  isPresent: true,
  ready: true
}
const k380Coarse = { capacity: null, level: 'low', status: 'Discharging', model: 'Logitech K380', serial: 'K3800001' }
const coarseOnly = M.collect([k380], [], { powerSupply: { hidpp_battery_1: k380Coarse }, lowThreshold: 20 })
eq(coarseOnly.length, 1, 'coarse device is listed')
eq(coarseOnly[0].coarse, true, 'level-only device kept coarse')
eq(coarseOnly[0].percent, -1, 'synthetic 50% from UPower is never shown')
eq(coarseOnly[0].levelKey, 'low', 'coarse Low level projected')
eq(coarseOnly[0].low, true, 'coarse Low level flags low')
eq(coarseOnly[0].durationKey, '', 'coarse device gets no time estimate')
eq(M.summary(coarseOnly).lowest, -1, 'coarse levels are excluded from numeric lowest')
const normalCoarse = M.collect([k380], [], { powerSupply: { hidpp_battery_1: { ...k380Coarse, level: 'normal' } } })
eq(normalCoarse[0].low, false, 'coarse Normal level is not low')
const fullCoarse = M.collect([k380], [], { powerSupply: { hidpp_battery_1: { ...k380Coarse, level: 'full', status: 'Full' } } })
eq(fullCoarse[0].full, true, 'coarse Full level is fully charged')
eq(fullCoarse[0].charging, false, 'coarse Full level is not charging')
eq(fullCoarse[0].low, false, 'coarse Full level is not low')
const solaarLow = M.parseSolaar('  1: Logitech K380\n     Serial number: K3800001\n     Battery: low, discharging.')
const coarseWithSolaar = M.collect([k380], [], { powerSupply: { hidpp_battery_1: k380Coarse }, solaar: solaarLow })
eq(coarseWithSolaar[0].coarse, true, 'Solaar coarse reading stays level-only')
eq(coarseWithSolaar[0].levelKey, 'low', 'Solaar level updates the level word')
const solaarPercent = M.parseSolaar('  1: MX Master 3S\n     Serial number: MX3S0001\n     Battery: 31%, discharging.')
const mxCoarse = {
  model: 'MX Master 3S',
  type: T.Mouse,
  nativePath: 'hidpp_battery_0',
  percentage: 0.5,
  state: M.STATE.Discharging,
  isPresent: true,
  ready: true
}
const fixedBySolaar = M.collect([mxCoarse], [], { powerSupply: { hidpp_battery_0: { ...mxSupply, capacity: null, level: 'unknown' } }, solaar: solaarPercent, lowThreshold: 20 })
eq(fixedBySolaar[0].coarse, false, 'Solaar real percentage replaces coarse bucket')
eq(fixedBySolaar[0].percent, 31, 'Solaar percentage projected')
eq(fixedBySolaar[0].levelKey, '', 'coarse level cleared by Solaar percentage')
const solaarCharging = M.parseSolaar('  1: MX Master 3S\n     Serial number: MX3S0001\n     Battery: 55%, recharging.')
const chargingFromSolaar = M.collect([mxCoarse], [], { powerSupply: { hidpp_battery_0: { ...mxSupply, capacity: null, level: 'unknown', status: 'Discharging' } }, solaar: solaarCharging })
eq(chargingFromSolaar[0].charging, true, 'Solaar charging state carried through')
eq(chargingFromSolaar[0].percent, 55, 'Solaar charging percentage projected')
const solaarLevelCharging = M.parseSolaar('  1: Logitech K380\n     Serial number: K3800001\n     Battery: low, recharging.')
eq(solaarLevelCharging[0].charging, true, 'Solaar level-only charging state parsed')
const coarseCharging = M.collect([k380], [], { powerSupply: { hidpp_battery_1: k380Coarse }, solaar: solaarLevelCharging })
eq(coarseCharging[0].charging, true, 'Solaar level-only charging state applied')
eq(coarseCharging[0].low, false, 'coarse level reading that is charging is not low')

// Before the sysfs snapshot arrives, a hidpp UPower reading is synthetic and
// must not flash as 50 %.
eq(M.collect([k380], [], { powerSupply: {}, powerSupplyReady: false }).length, 0, 'hidpp device waits for the sysfs snapshot')
eq(M.collect([k380], [], { powerSupply: {}, powerSupplyReady: true }).length, 1, 'hidpp device appears once sysfs is ready')

// ---- sysfs devices UPower dropped while charging ----
const droppedCharging = M.parsePowerSupply('hidpp_battery_2\t\tLow\tCharging\tMX Keys\tKEYS0002')
const synthesized = M.collect([], [], { powerSupply: droppedCharging, lowThreshold: 20 })
eq(synthesized.length, 1, 'sysfs-only hidpp device is synthesized')
eq(synthesized[0].name, 'MX Keys', 'synthesized device keeps sysfs model name')
eq(synthesized[0].charging, true, 'synthesized device keeps charging state')
eq(synthesized[0].low, false, 'charging synthesized device is not low')
eq(synthesized[0].coarse, true, 'synthesized level-only device is coarse')
eq(synthesized[0].levelKey, 'low', 'synthesized coarse level projected')
eq(synthesized[0].transport, 'dongle', 'synthesized hidpp device marked dongle')
eq(synthesized[0].source, 'sysfs', 'synthesized device source tagged')
const synthesizedReal = M.parsePowerSupply('hidpp_battery_3\t80\tHigh\tCharging\tMX Anywhere\tAW0003')
const realSynth = M.collect([], [], { powerSupply: synthesizedReal })
eq(realSynth[0].percent, 80, 'sysfs-only device with numeric capacity shows percent')
eq(realSynth[0].coarse, false, 'sysfs numeric capacity is not coarse')
eq(realSynth[0].charging, true, 'sysfs numeric charging keeps charging')
const synthesizedSolaar = M.collect([], [], { powerSupply: droppedCharging, solaar: M.parseSolaar('  1: MX Keys\n     Serial number: KEYS0002\n     Battery: 47%, recharging.') })
eq(synthesizedSolaar[0].percent, 47, 'Solaar percentage applies to a synthesized charging device')
eq(synthesizedSolaar[0].charging, true, 'Solaar charging synthesized device stays charging')
const notDuplicated = M.collect([mxMaster], [], { powerSupply: { hidpp_battery_0: mxSupply } })
eq(notDuplicated.length, 1, 'sysfs fallback does not duplicate a present UPower device')
const usbSysfs = M.collect([], [], { powerSupply: M.parsePowerSupply('some_usb\t50\tNormal\tDischarging\tUSB Thing\t') })
eq(usbSysfs.length, 0, 'only hidpp power supplies are synthesized')
eq(M.stateFromStatus('Charging'), M.STATE.Charging, 'sysfs Charging status maps to state')
eq(M.stateFromStatus('Full'), M.STATE.FullyCharged, 'sysfs Full status maps to state')
eq(M.stateFromStatus('Discharging'), M.STATE.Discharging, 'sysfs Discharging status maps to state')
eq(M.stateFromStatus(''), M.STATE.Unknown, 'unknown sysfs status maps to Unknown')

// ---- low threshold boundaries ----
const lowAt20 = { model: 'Low Mouse', type: T.Mouse, nativePath: 'usb_low_0', percentage: 0.20, state: M.STATE.Discharging, isPresent: true, ready: true }
eq(M.collect([lowAt20], [], { lowThreshold: 20 })[0].low, true, 'exactly at threshold is low')
eq(M.collect([{ ...lowAt20, percentage: 0.21 }], [], { lowThreshold: 20 })[0].low, false, 'one point above threshold is not low')
eq(M.collect([{ ...lowAt20, state: M.STATE.Charging }], [], { lowThreshold: 20 })[0].low, false, 'low percentage while charging is not an alert')
const fullAt100 = { ...lowAt20, percentage: 1, state: M.STATE.FullyCharged }
eq(M.collect([fullAt100], [], { lowThreshold: 100 })[0].low, false, 'fully charged device is never low even at a 100% threshold')
eq(M.collect([fullAt100], [], { lowThreshold: 20 })[0].full, true, '100% is full')
eq(M.collect([lowAt20], [], { lowThreshold: 'bad' })[0].low, true, 'invalid threshold falls back to default')

// ---- sorting: low, numeric discharging, coarse discharging, charging ----
const chargingLow = { model: 'Charging Mouse', type: T.Mouse, nativePath: 'usb_charge_0', percentage: 0.10, state: M.STATE.Charging, isPresent: true, ready: true }
const mid = { model: 'Mid Keyboard', type: T.Keyboard, nativePath: 'usb_mid_0', percentage: 0.50, state: M.STATE.Discharging, isPresent: true, ready: true }
const coarseHigh = { model: 'High Coarse', type: T.Mouse, nativePath: 'hidpp_battery_8', percentage: 0.5, state: M.STATE.Discharging, isPresent: true, ready: true }
const coarseLow = { model: 'Low Coarse', type: T.Keyboard, nativePath: 'hidpp_battery_9', percentage: 0.5, state: M.STATE.Discharging, isPresent: true, ready: true }
const chargingCoarse = { model: 'Coarse Charging', type: T.Headset, nativePath: 'hidpp_battery_7', percentage: 0.5, state: M.STATE.Charging, isPresent: true, ready: true }
const sorted = M.collect([chargingCoarse, coarseHigh, chargingLow, mid, coarseLow, lowAt20], [], {
  powerSupply: {
    hidpp_battery_8: { capacity: null, level: 'high', status: 'Discharging', model: 'High Coarse', serial: '' },
    hidpp_battery_9: { capacity: null, level: 'low', status: 'Discharging', model: 'Low Coarse', serial: '' },
    hidpp_battery_7: { capacity: null, level: 'normal', status: 'Charging', model: 'Coarse Charging', serial: '' }
  },
  lowThreshold: 20
})
eq(sorted.map(x => x.name), [
  'Low Mouse', 'Low Coarse', 'Mid Keyboard', 'High Coarse', 'Charging Mouse', 'Coarse Charging'
], 'sort order: low levels, discharging numbers, coarse discharging, charging numbers, coarse charging')
eq(M.summary(sorted).charging, 2, 'summary counts charging devices')
eq(M.summary(sorted).alert, true, 'summary reports alert')
eq(M.summary(sorted).lowest, 20, 'summary lowest ignores coarse and charging devices')
eq(M.summary([]), { count: 0, charging: 0, alert: false, lowest: -1, lowestKey: '' }, 'empty summary')

// ---- 2.4 GHz receiver helper records ----
eq(M.hex4(' FA09 '), 'fa09', 'vid/pid hex normalises')
eq(M.hex4('xyz'), '', 'invalid vid/pid rejected')
const dongleRaw = JSON.stringify({
  devices: [
    { vid: '3554', pid: 'fa09', kind: 'keyboard', name: 'Wireless keyboard', ok: true, percent: 99, charging: false, chargingOnly: false },
    { vid: 'a8a5', pid: '2255', kind: 'mouse', name: 'AJAZZ\u202E wireless\nmouse', ok: true, percent: 43, charging: true, chargingOnly: false },
    { vid: '3554', pid: 'fa09', kind: 'keyboard', name: 'duplicate ignored', ok: true, percent: 50 }
  ],
  permissionDenied: false
})
const parsedDongle = M.parseDongle(dongleRaw)
check(parsedDongle.valid, 'valid receiver JSON accepted')
eq(parsedDongle.devices.length, 3, 'parser keeps records; merge dedupes')
eq(parsedDongle.permissionDenied, false, 'permission flag parsed')
const mergedDongle = M.mergeDongle({}, parsedDongle, 1000)
eq(mergedDongle.entries.length, 2, 'duplicate receiver record skipped')
eq(mergedDongle.entries[0].percent, 99, 'keyboard receiver percentage parsed')
eq(mergedDongle.entries[1].name, 'AJAZZ wireless mouse', 'receiver name sanitises bidi and newlines')
eq(mergedDongle.entries[1].charging, true, 'mouse charging flag preserved')
eq(mergedDongle.entries[1].kind, 'mouse', 'mouse kind preserved')
const dongleCollected = M.collect([], [], { dongle: mergedDongle.entries, lowThreshold: 20 })
eq(dongleCollected.map(x => x.name), ['Wireless keyboard', 'AJAZZ wireless mouse'], 'discharging dongle keyboard sorts before charging mouse')
eq(dongleCollected.map(x => x.transport), ['dongle', 'dongle'], 'dongle transport marked')
eq(dongleCollected[1].charging, true, 'dongle charging shown')
eq(dongleCollected[1].percent, 43, 'dongle charging keeps real percent')
eq(dongleCollected[0].full, false, '99% not marked full')
eq(dongleCollected[0].low, false, '99% not low')

const chargingOnly = M.mergeDongle({}, M.parseDongle(JSON.stringify({
  devices: [{ vid: '3554', pid: 'fa09', kind: 'keyboard', name: 'Wireless keyboard', ok: true, percent: -1, charging: true, chargingOnly: true }]
})), 2000)
eq(chargingOnly.entries[0].chargingOnly, true, 'charging-only keyboard record kept')
eq(chargingOnly.entries[0].percent, -1, 'charging-only keyboard has no fabricated percent')
eq(M.valueText(chargingOnly.entries[0]), 'Charging', 'charging-only value text is Charging')
const chargedCollected = M.collect([], [], { dongle: chargingOnly.entries })
eq(chargedCollected[0].charging, true, 'charging-only entry marked charging')
eq(chargedCollected[0].percent, -1, 'charging-only entry has no percentage')
eq(chargedCollected[0].low, false, 'charging-only entry never low')
eq(chargedCollected[0].full, false, 'charging-only entry not marked full')

const asleep = M.parseDongle(JSON.stringify({
  devices: [
    { vid: '3554', pid: 'fa09', kind: 'keyboard', name: 'Wireless keyboard', ok: false, reason: 'no-reply' },
    { vid: 'a8a5', pid: '2255', kind: 'mouse', name: 'AJAZZ wireless mouse', ok: false, reason: 'no-reply' }
  ]
}))
const cached = M.mergeDongle(mergedDongle.cache, asleep, 3000)
eq(cached.entries.map(x => x.key), ['dongle:3554:fa09', 'dongle:a8a5:2255'], 'sleeping receivers retain last known devices')
eq(cached.entries[1].percent, 43, 'sleeping mouse keeps last percentage')
eq(cached.entries[1].stale, true, 'sleeping mouse marked stale')
const unplugged = M.mergeDongle(cached.cache, M.parseDongle(JSON.stringify({
  devices: [{ vid: '3554', pid: 'fa09', kind: 'keyboard', name: 'Wireless keyboard', ok: true, percent: 98 }]
})), 4000)
eq(unplugged.entries.map(x => x.key), ['dongle:3554:fa09'], 'unplugged receiver drops out of cache')
eq(unplugged.entries[0].percent, 98, 'fresh keyboard value replaces old')
eq(unplugged.entries[0].stale, false, 'fresh reading not stale')
eq(M.mergeDongle({}, M.parseDongle(JSON.stringify({
  devices: [{ vid: 'a8a5', pid: '2255', kind: 'mouse', name: 'AJAZZ', ok: false, percent: 0 }]
})), 5000).entries.length, 0, 'failed reading with no cache yields no entry')
eq(M.parseDongle('not json').valid, false, 'invalid JSON rejected')
eq(M.parseDongle(JSON.stringify({ error: 'boom' })).valid, false, 'error payload rejected')
eq(M.parseDongle(JSON.stringify({ devices: 'no' })).valid, true, 'object without device array is empty result')
eq(M.parseDongle(JSON.stringify({ devices: 'no' })).devices.length, 0, 'non-array device list becomes empty')
eq(M.collect([], [], { dongle: [{ vid: 'a8a5', pid: '2255', percent: 0 }] })[0].low, true, '0% dongle mouse is low')
eq(M.collect([], [], { dongle: [{ vid: 'a8a5', pid: '2255', percent: 15 }] }, { lowThreshold: 20 })[0].low, true, '15% dongle mouse is low with threshold')
const demoDongle = M.demo('dongle')
eq(M.collect([], [], { dongle: demoDongle.dongle, lowThreshold: 20 }).map(x => [x.kind, x.percent]), [['mouse', 38], ['keyboard', 64]], 'dongle demo has keyboard and mouse')

// ---- demo snapshots ----
eq(M.demo('live'), null, 'live demo mode is null')
eq(M.demo('nonsense'), null, 'unknown demo mode is null')
eq(M.collect(M.demo('empty').upower, M.demo('empty').bluetooth, M.demo('empty')).length, 0, 'empty demo has no devices')
const demoMixed = M.demo('mixed')
const mixed = M.collect(demoMixed.upower, demoMixed.bluetooth, { powerSupply: demoMixed.powerSupply, solaar: demoMixed.solaar, lowThreshold: 20 })
eq(mixed.map(x => x.name), ['Keychron K3', 'MX Master 3S', 'Bose QC35 II', 'Logitech K380', 'Xbox Wireless Controller'], 'mixed demo order')
eq(mixed.map(x => x.percent), [18, 64, 72, -1, 85], 'mixed demo percentages and coarse value')
eq(M.summary(mixed).charging, 1, 'mixed demo charging count')
const demoLow = M.demo('low')
eq(M.collect(demoLow.upower, demoLow.bluetooth, { powerSupply: demoLow.powerSupply, solaar: demoLow.solaar }).map(x => [x.percent, x.low]), [[8, true]], 'low demo is low')
const demoCoarse = M.demo('coarse')
eq(M.collect(demoCoarse.upower, demoCoarse.bluetooth, { powerSupply: demoCoarse.powerSupply, solaar: demoCoarse.solaar }).map(x => [x.percent, x.coarse, x.levelKey]), [[-1, true, 'low']], 'coarse demo is level-only low')
const demoSingle = M.demo('single')
eq(M.collect(demoSingle.upower, demoSingle.bluetooth, { powerSupply: demoSingle.powerSupply, solaar: demoSingle.solaar }).map(x => x.name), ['MX Master 3S'], 'single demo has one device')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
