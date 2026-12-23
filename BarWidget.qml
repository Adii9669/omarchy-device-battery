pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import Quickshell.Io
import Quickshell.Services.UPower
import Quickshell.Bluetooth
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Bar widget and popup for the battery of connected peripherals. UPower covers
// the devices the kernel exposes; BlueZ adds connected Bluetooth devices whose
// Battery1 profile UPower has not picked up; a sysfs snapshot recognises HID++
// receivers that only publish a coarse level; Solaar, when installed, can
// replace that coarse level with a real Logitech percentage.
BarWidget {
  id: root
  moduleName: "adii.device-battery"

  // Writable so `omarchy agent look plugin --set ...` can drive preview states;
  // the bar's inline settings still feed these bindings reactively.
  property bool hideWhenEmpty: setting("hideWhenEmpty", true) === true
  property int maxBarDevices: Math.max(1, Math.min(4, Math.round(Number(setting("maxBarDevices", 2)))))
  property int lowThreshold: Math.max(0, Math.min(100, Math.round(Number(setting("lowThreshold", 20)))))
  property int refreshIntervalSec: Math.max(5, Math.min(300, Math.round(Number(setting("refreshInterval", 15)))))
  property bool useSolaar: setting("useSolaar", true) === true
  property int dongleIntervalSec: Math.max(30, Math.min(900, Math.round(Number(setting("dongleInterval", 300)))))
  // Preview/test override: "single", "mixed", "low", "coarse", "dongle", "empty".
  property string demo: ""

  readonly property var demoData: Model.demo(demo)
  readonly property string dongleScript: decodeURIComponent(String(Qt.resolvedUrl("hidraw_battery.py")).replace(/^file:\/\//, ""))
  readonly property color urgentColor: bar ? bar.urgent : Commons.Color.urgent
  readonly property color popupText: Commons.Color.popups.text
  readonly property color popupDim: Qt.rgba(popupText.r, popupText.g, popupText.b, 0.62)
  readonly property string popupFontFamily: bar ? bar.fontFamily : Style.font.family

  // Plain projected entries only; never expose live QML QObject wrappers in a
  // Repeater model, because the shell can crash when a wrapper dies mid-delegate.
  property var devices: []
  property string devicesSignature: ""
  property var summaryData: ({ count: 0, charging: 0, alert: false, lowest: -1, lowestKey: "" })
  property var powerSupply: ({})
  property bool powerSupplyReady: false
  property var solaarReadings: []
  property bool solaarAvailable: false
  property double solaarChecked: 0
  property var dongleReadings: []
  property var dongleCache: ({})
  property double dongleChecked: 0
  property bool donglePermissionDenied: false
  property bool popupOpen: false

  readonly property bool hasDevices: devices.length > 0
  readonly property bool shown: hasDevices || !hideWhenEmpty
  readonly property int popupRowHeight: Style.space(46)
  readonly property int popupRowGap: Style.space(6)
  readonly property int popupMaxListHeight: Style.space(310)
  readonly property int popupListHeight: {
    var count = devices.length
    if (count <= 0) return 0
    return Math.min(popupMaxListHeight, count * (popupRowHeight + popupRowGap) - popupRowGap)
  }

  readonly property string barText: computeBarText(devices)
  readonly property string barTooltip: computeTooltip(devices)

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  visible: shown
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  function close() { popupOpen = false }

  function localizedValue(entry) {
    if (!entry) return ""
    if (entry.chargingOnly === true) return strings.t("value.charging")
    if (entry.percent >= 0) {
      return Model.fillTemplate(strings.t("value.percent"), [Commons.I18n.formatNumber(entry.percent)])
    }
    return strings.t("level." + (entry.levelKey || "unknown"))
  }

  function displayName(entry) {
    var name = entry && entry.name ? String(entry.name) : ""
    return name !== "" ? name : strings.t("unknownDevice")
  }

  function transportLabel(entry) {
    var key = "transport." + (entry && entry.transport ? entry.transport : "usb")
    return strings.t(key, strings.t("transport.usb"))
  }

  function durationText(entry) {
    const parts = entry && entry.durationParts ? entry.durationParts : []
    if (parts.length === 0) return ""
    const out = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (part.unit === "lessThanMinute") {
        out.push(strings.t("duration.lessThanMinute"))
      } else {
        const value = Commons.I18n.formatNumber(Number(part.value))
        out.push(Model.fillTemplate(strings.t("duration." + part.unit), [value]))
      }
    }
    return out.join(" ")
  }

  function detailText(entry) {
    if (!entry) return ""
    if (entry.charging) {
      if (entry.durationKey === "fullIn") {
        const left = durationText(entry)
        if (left !== "") return Model.fillTemplate(strings.t("detail.fullIn"), [left])
      }
      return strings.t("detail.charging")
    }
    if (entry.full) return strings.t("detail.full")
    if (entry.coarse) return strings.t("detail.levelOnly")
    if (entry.durationKey === "remaining") {
      const remaining = durationText(entry)
      if (remaining !== "") return Model.fillTemplate(strings.t("detail.remaining"), [remaining])
    }
    if (entry.low) return strings.t("detail.low")
    return strings.t("detail.discharging")
  }

  function rowMeta(entry) {
    const key = entry && entry.stale === true ? "row.metaStale" : "row.meta"
    return Model.fillTemplate(strings.t(key), [transportLabel(entry), detailText(entry)])
  }

  function computeBarText(entries) {
    const list = entries || []
    if (list.length === 0) return Model.kindIcon("generic")
    if (vertical) return list[0].icon
    const limit = Math.max(1, Math.min(4, Math.round(Number(maxBarDevices) || 2)))
    const count = Math.min(list.length, limit)
    const parts = []
    for (let i = 0; i < count; i++) parts.push(list[i].icon + " " + localizedValue(list[i]))
    if (list.length > count) {
      const extra = Commons.I18n.formatNumber(list.length - count)
      parts.push(Model.fillTemplate(strings.t("bar.more"), [extra]))
    }
    return parts.join("  ")
  }

  function computeTooltip(entries) {
    const list = entries || []
    if (list.length === 0) return strings.t("tooltip.empty")
    const lines = []
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]
      let key = "tooltip.device"
      if (entry.low && !entry.charging) key = "tooltip.low"
      else if (entry.charging && entry.chargingOnly !== true) key = "tooltip.charging"
      else if (entry.full) key = "tooltip.full"
      lines.push(Model.fillTemplate(strings.t(key), [
        entry.icon,
        displayName(entry),
        localizedValue(entry),
        transportLabel(entry)
      ]))
    }
    return lines.join("\n")
  }

  function rebuild() {
    var source = demoData
    var entries = Model.collect(
      source ? source.upower : (UPower.devices ? UPower.devices.values : []),
      source ? source.bluetooth : (Bluetooth.devices ? Bluetooth.devices.values : []),
      {
        powerSupply: source ? source.powerSupply : powerSupply,
        powerSupplyReady: source ? true : powerSupplyReady,
        solaar: source ? source.solaar : solaarReadings,
        dongle: source ? source.dongle : dongleReadings,
        lowThreshold: lowThreshold
      }
    )
    // Replacing the Repeater model resets an open popup's scroll position, so
    // only publish a new snapshot when something actually changed.
    const signature = JSON.stringify(entries)
    if (signature === devicesSignature) return
    devicesSignature = signature
    devices = entries
    summaryData = Model.summary(entries)
  }

  function applyDongle(raw) {
    const parsed = Model.parseDongle(raw)
    if (!parsed.valid) return
    const merged = Model.mergeDongle(dongleCache, parsed, Date.now())
    dongleCache = merged.cache
    dongleReadings = merged.entries
    donglePermissionDenied = merged.permissionDenied
    rebuild()
  }

  function startLive() {
    if (demoData !== null) return
    refresh(false)
  }

  function refresh(force) {
    rebuild()
    if (demoData !== null) return
    if (!sysfsProc.running) sysfsProc.running = true
    refreshSolaar(force === true)
    refreshDongle(force === true)
  }

  function refreshDongle(force) {
    if (demoData !== null || dongleProc.running) return
    const now = Date.now()
    if (!force && now - dongleChecked < dongleIntervalSec * 1000) return
    dongleChecked = now
    dongleProc.running = true
  }

  function refreshSolaar(force) {
    if (!useSolaar || demoData !== null) return
    if (solaarProc.running || solaarProbe.running) return
    var now = Date.now()
    if (!force && now - solaarChecked < 300000) return
    solaarChecked = now
    // Re-probe when Solaar is missing, so installing it needs no shell restart.
    if (!solaarAvailable) {
      solaarProbe.running = true
      return
    }
    solaarProc.running = true
  }

  onDemoChanged: {
    rebuild()
    if (demoData === null) refresh(false)
  }
  onLowThresholdChanged: rebuild()
  onUseSolaarChanged: {
    if (!useSolaar) {
      solaarReadings = []
      rebuild()
    } else if (demoData === null) {
      refreshSolaar(true)
    }
  }
  onPopupOpenChanged: {
    if (!popupOpen) return
    refresh(false)
    // Opening the popup is an explicit request for the current level; refresh
    // a receiver reading that is more than half a minute old.
    if (Date.now() - dongleChecked > 30000) refreshDongle(true)
  }
  onVisibleChanged: if (!visible) popupOpen = false

  Component.onCompleted: {
    rebuild()
    // Deferred so a preview harness can set `demo` before any collector runs.
    Qt.callLater(root.startLive)
  }

  Timer {
    interval: root.refreshIntervalSec * 1000
    running: root.demoData === null
    repeat: true
    onTriggered: root.refresh(false)
  }

  Connections {
    target: UPower.devices
    function onValuesChanged() {
      if (root.demoData === null) root.refresh(false)
    }
  }

  Connections {
    target: Bluetooth.devices
    function onValuesChanged() {
      if (root.demoData === null) root.refresh(false)
    }
  }

  // Snapshot every power_supply: name, numeric capacity, coarse level, status,
  // model and serial. HID++ devices behind a receiver often have no capacity at
  // all, only capacity_level; UPower then synthesises a percentage from that
  // bucket, which the model refuses to show as a number.
  Process {
    id: sysfsProc
    command: ["sh", "-c", "for d in /sys/class/power_supply/*; do [ -d \"$d\" ] || continue; c=$(cat \"$d/capacity\" 2>/dev/null); l=$(cat \"$d/capacity_level\" 2>/dev/null); s=$(cat \"$d/status\" 2>/dev/null); m=$(cat \"$d/model_name\" 2>/dev/null); n=$(cat \"$d/serial_number\" 2>/dev/null); if [ -n \"$c\" ] || [ -n \"$l\" ]; then printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' \"$(basename \"$d\")\" \"$c\" \"$l\" \"$s\" \"$m\" \"$n\"; fi; done"]
    stdout: StdioCollector {
      id: sysfsOutput
      waitForEnd: true
      onStreamFinished: {
        // Assign even when the snapshot is empty, so a disconnected receiver
        // does not linger as a synthesized device from the previous poll.
        root.powerSupply = Model.parsePowerSupply(String(sysfsOutput.text || ""))
        root.powerSupplyReady = true
        root.rebuild()
      }
    }
  }

  // Solaar is optional. When installed it can read a real HID++ percentage for
  // devices whose kernel power_supply only exposes a coarse level bucket.
  Process {
    id: solaarProbe
    command: ["sh", "-c", "command -v solaar >/dev/null 2>&1"]
    onExited: function(code) {
      root.solaarAvailable = code === 0
      if (root.solaarAvailable && root.useSolaar && root.demoData === null && !solaarProc.running)
        solaarProc.running = true
    }
  }

  Process {
    id: solaarProc
    command: ["timeout", "25", "solaar", "show"]
    stdout: StdioCollector {
      id: solaarOutput
      waitForEnd: true
      onStreamFinished: {
        if (root.demoData !== null || !root.useSolaar) return
        root.solaarReadings = Model.parseSolaar(String(solaarOutput.text || ""))
        root.rebuild()
      }
    }
  }

  // Ask the supported 2.4 GHz receivers for their battery over hidraw. The
  // helper only sends read-only battery queries and returns one JSON object.
  // timeout is an outer watchdog in case the helper or a receiver wedges.
  Process {
    id: dongleProc
    command: ["timeout", "-k", "2", "15", "python3", root.dongleScript]
    stdout: StdioCollector {
      id: dongleOutput
      waitForEnd: true
      onStreamFinished: {
        if (root.demoData !== null) return
        root.applyDongle(String(dongleOutput.text || ""))
      }
    }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    active: root.summaryData.alert === true
    text: root.barText
    tooltipText: root.barTooltip
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) {
        root.refresh(true)
      } else if (mouseButton === Qt.LeftButton) {
        root.popupOpen = !root.popupOpen
      }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(340))
    contentHeight: {
      var gap = Style.space(8)
      var body = header.implicitHeight
      if (root.devices.length > 0) {
        body += gap + root.popupListHeight + gap + hint.implicitHeight
      } else {
        body += gap + emptyState.implicitHeight
      }
      return popup.fittedContentHeight(body, Style.space(460))
    }

    Column {
      id: popupContent
      anchors.fill: parent
      spacing: Style.space(8)

      Column {
        id: header
        width: parent.width
        spacing: Style.space(2)

        Item {
          width: parent.width
          height: Math.max(titleText.implicitHeight, countBadge.visible ? countBadge.height : 0)

          Text {
            id: titleText
            textFormat: Text.PlainText
            text: strings.t("widget.title")
            color: root.popupText
            font.family: root.popupFontFamily
            font.pixelSize: Style.font.subtitle
            font.bold: true
            elide: Text.ElideRight
            width: Math.max(0, parent.width - (countBadge.visible ? countBadge.width + Style.space(8) : 0))
            anchors.verticalCenter: parent.verticalCenter
          }

          Rectangle {
            id: countBadge
            visible: root.devices.length > 0
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            height: countLabel.implicitHeight + Style.space(4)
            width: countLabel.implicitWidth + Style.space(12)
            radius: height / 2
            color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.10)

            Text {
              id: countLabel
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: Model.fillTemplate(strings.tn("summary.count", root.devices.length), [Commons.I18n.formatNumber(root.devices.length)])
              color: root.popupText
              font.family: root.popupFontFamily
              font.pixelSize: Style.font.caption
            }
          }
        }

        Text {
          textFormat: Text.PlainText
          text: strings.t("header.subtitle")
          color: root.popupDim
          font.family: root.popupFontFamily
          font.pixelSize: Style.font.caption
          wrapMode: Text.WordWrap
          width: parent.width
        }
      }

      Flickable {
        id: listFlick
        visible: root.devices.length > 0
        width: parent.width
        height: root.popupListHeight
        contentWidth: width
        contentHeight: deviceColumn.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        interactive: contentHeight > height
        onVisibleChanged: if (!visible) contentY = 0

        ScrollBar.vertical: ScrollBar {
          id: deviceScrollBar
          policy: listFlick.interactive ? ScrollBar.AsNeeded : ScrollBar.AlwaysOff
        }

        WheelScroll {
          flickable: listFlick
          stepHeight: root.popupRowHeight + root.popupRowGap
        }

        Column {
          id: deviceColumn
          width: listFlick.width - (listFlick.interactive ? deviceScrollBar.width + Style.space(4) : 0)
          spacing: root.popupRowGap

          Repeater {
            model: root.devices

            Item {
              id: rowRoot
              required property var modelData

              readonly property var entry: modelData || ({})
              readonly property bool isLow: entry.low === true
              readonly property bool isCharging: entry.charging === true
              readonly property bool hasPercent: Number(entry.percent) >= 0
              readonly property color valueColor: isLow ? root.urgentColor
                : (isCharging ? Commons.Color.accent : root.popupText)

              width: deviceColumn.width
              height: root.popupRowHeight

              Text {
                id: kindIcon
                anchors.left: parent.left
                anchors.top: parent.top
                anchors.topMargin: Style.space(1)
                width: Style.space(22)
                horizontalAlignment: Text.AlignHCenter
                textFormat: Text.PlainText
                text: String(rowRoot.entry.icon || "")
                color: rowRoot.isLow ? root.urgentColor : root.popupText
                font.family: root.popupFontFamily
                font.pixelSize: Style.font.title
              }

              Column {
                anchors.left: kindIcon.right
                anchors.leftMargin: Style.space(8)
                anchors.right: parent.right
                anchors.top: parent.top
                spacing: Style.space(2)

                Item {
                  width: parent.width
                  height: Math.max(nameText.implicitHeight, valueText.implicitHeight)

                  Text {
                    id: nameText
                    textFormat: Text.PlainText
                    text: root.displayName(rowRoot.entry)
                    color: root.popupText
                    font.family: root.popupFontFamily
                    font.pixelSize: Style.font.body
                    font.bold: true
                    elide: Text.ElideRight
                    width: Math.max(0, parent.width - valueText.implicitWidth - Style.space(8))
                    anchors.verticalCenter: parent.verticalCenter
                  }

                  Text {
                    id: valueText
                    textFormat: Text.PlainText
                    text: root.localizedValue(rowRoot.entry)
                    color: rowRoot.valueColor
                    font.family: root.popupFontFamily
                    font.pixelSize: Style.font.body
                    font.bold: true
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                  }
                }

                Text {
                  textFormat: Text.PlainText
                  text: String(rowRoot.entry.transportIcon || "") + "  " + root.rowMeta(rowRoot.entry)
                  color: root.popupDim
                  font.family: root.popupFontFamily
                  font.pixelSize: Style.font.caption
                  elide: Text.ElideRight
                  width: parent.width
                }

                Rectangle {
                  id: batteryTrack
                  visible: rowRoot.hasPercent
                  width: parent.width
                  height: Style.space(4)
                  radius: height / 2
                  color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.14)

                  Rectangle {
                    width: batteryTrack.width * Math.max(0, Math.min(100, Number(rowRoot.entry.percent))) / 100
                    height: parent.height
                    radius: parent.radius
                    color: rowRoot.valueColor
                  }
                }
              }
            }
          }
        }
      }

      Text {
        id: hint
        visible: root.devices.length > 0
        width: parent.width
        horizontalAlignment: Text.AlignHCenter
        textFormat: Text.PlainText
        text: strings.t("popup.hint")
        color: root.popupDim
        font.family: root.popupFontFamily
        font.pixelSize: Style.font.caption
        wrapMode: Text.WordWrap
      }

      Column {
        id: emptyState
        visible: root.devices.length === 0
        width: parent.width
        spacing: Style.space(6)

        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          textFormat: Text.PlainText
          text: Model.kindIcon("generic")
          color: root.popupDim
          font.family: root.popupFontFamily
          font.pixelSize: Style.font.display
        }

        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          textFormat: Text.PlainText
          text: strings.t("empty.title")
          color: root.popupText
          font.family: root.popupFontFamily
          font.pixelSize: Style.font.body
          font.bold: true
          wrapMode: Text.WordWrap
        }

        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          textFormat: Text.PlainText
          text: root.donglePermissionDenied ? strings.t("empty.permissionHint") : strings.t("empty.hint")
          color: root.popupDim
          font.family: root.popupFontFamily
          font.pixelSize: Style.font.caption
          wrapMode: Text.WordWrap
        }
      }
    }
  }
}
