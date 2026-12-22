# Device Battery

![Device Battery preview](preview.png)

An Omarchy shell bar widget that shows the battery level of connected
peripherals over Bluetooth, a 2.4 GHz receiver/dongle, or USB.

The bar shows the icon and charge of up to `maxBarDevices` devices (worst
first), plus `+N` when more are connected. If any discharging device is at or
below the low threshold, the bar label turns urgent. On a vertical bar it
shows a single device icon. When nothing is connected it hides itself by
default.

Left-click opens a popup listing every device with its transport, state,
remaining/charging time when reported, and a battery bar for real
percentages. Right-click refreshes the sysfs snapshot and Solaar reading; the
UPower and BlueZ sources update reactively as well.

## Sources

| Source | What it adds |
|---|---|
| **UPower** (`UPower.devices`) | Mice, keyboards, controllers, headsets, and other peripherals the kernel exposes |
| **BlueZ** (`Bluetooth.devices`) | Labels Bluetooth devices and adds connected devices whose Battery1 battery level UPower has not picked up |
| **sysfs** (`/sys/class/power_supply`) | Recognises HID++/Logitech receiver devices that only publish a coarse `capacity_level`, and devices UPower drops while charging |
| **Solaar** (optional) | When `solaar` is installed, `solaar show` can replace a coarse level with a real Logitech percentage |
| **2.4 GHz receivers** (`hidraw_battery.py`) | Reads battery over hidraw from supported vendor-protocol keyboard and mouse receivers that expose nothing to the kernel |

Laptop batteries, line power, UPSes, monitors, and other system power
supplies are filtered out. BlueZ and UPower copies of the same device are
merged, preferring BlueZ's direct battery reading.

### Coarse levels

Some receiver-backed devices never report a percentage to the kernel. They
expose only a level word (`Critical`, `Low`, `Normal`, `High`, `Full`). UPower
fills in a synthetic percentage for those devices, so this widget shows the
level word and "Level only" instead of a made-up number. Install Solaar to get
a real percentage where the device supports it; the Solaar check is throttled
to once every five minutes and can be turned off in settings.

The widget makes no network requests. It runs only local commands (`sh` for
the sysfs snapshot and Solaar detection, `solaar show` when available, and
`python3 hidraw_battery.py` for supported 2.4 GHz receivers).

### 2.4 GHz dongle receivers

Some 2.4 GHz receivers do not publish battery data through HID battery
usages, UPower, BlueZ or `power_supply`; their vendor HID collection answers a
proprietary read-only query instead. The bundled `hidraw_battery.py` helper
supports:

| USB ID | Typical device | Protocol |
|---|---|---|
| `3554:fa09`, `3554:fb40` | Compx/BY shared keyboard receiver (AULA, MCHOSE, Redragon, ...) | 20-byte report `0x13`, command `0x4A` on usage page `0xFF02` |
| `a8a5:2255` | AJAZZ/YJX mouse receiver (AJ139 V2 and siblings) | 64-byte command `0x30` on usage page `0xFF01`, usage `0x10` |

The helper only sends battery queries; it never sends configuration, pairing
or firmware commands. It discovers the right hidraw node by USB ID and HID
report descriptor, so it does not depend on hidraw numbering.

Keyboard receivers can sleep and ignore queries. The helper retries for a few
seconds; if a device still does not answer, the widget keeps its last known
reading and marks it `last known` until the next successful reply. When the
keyboard reports it is on cable, the widget shows `Charging` without presenting
a pinned 100% as a real level.

These receivers need permission to open `/dev/hidraw*`. Install the udev rule
(login session users get access via `TAG+="uaccess"`):

```bash
sudo cp ~/.config/omarchy/plugins/adii.device-battery/udev/62-adii-device-battery.rules /etc/udev/rules.d/
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=hidraw
```

Replug the receiver if the permissions do not update immediately. Without the
rule the popup shows a permission hint instead of a fabricated reading.

## Settings

Set per-widget options with `omarchy bar set`:

```bash
omarchy bar set adii.device-battery hideWhenEmpty true
omarchy bar set adii.device-battery maxBarDevices 2
omarchy bar set adii.device-battery lowThreshold 20
omarchy bar set adii.device-battery refreshInterval 15
omarchy bar set adii.device-battery dongleInterval 300
omarchy bar set adii.device-battery useSolaar true
```

| Key | Default | Meaning |
|---|---|---|
| `hideWhenEmpty` | `true` | Hide the widget when no battery-powered device is connected |
| `maxBarDevices` | `2` | Number of devices shown in the horizontal bar (1-4) |
| `lowThreshold` | `20` | Percent at or below which a discharging device is urgent |
| `refreshInterval` | `15` | Sysfs/Solaar refresh interval in seconds (5-300) |
| `dongleInterval` | `300` | How often to query supported 2.4 GHz receivers, in seconds (30-900) |
| `useSolaar` | `true` | Allow `solaar show` to supply real HID++ percentages |

## Install and place

Clone or copy the plugin into
`~/.config/omarchy/plugins/adii.device-battery/`, then validate and enable it:

```bash
git clone https://github.com/Adii9669/omarchy-device-battery.git \
  ~/.config/omarchy/plugins/adii.device-battery
omarchy plugin validate ~/.config/omarchy/plugins/adii.device-battery
omarchy plugin enable adii.device-battery --section right
```

If you prefer not to duplicate another battery widget already on your bar,
disable those separately; this plugin does not touch them.

## Preview states and tests

`demo` is a preview-only property used by `omarchy agent look plugin`:

- `single` - one mouse
- `low` - one mouse at 8%
- `coarse` - one level-only receiver keyboard on Low
- `dongle` - one 2.4 GHz keyboard and one 2.4 GHz mouse
- `mixed` - Bluetooth, 2.4 GHz receiver, USB, coarse, and charging devices
- `empty` - no devices (use `--set hideWhenEmpty=false` to see the empty bar/popup)

```bash
omarchy agent look plugin ~/.config/omarchy/plugins/adii.device-battery --set demo=dongle
omarchy agent look plugin ~/.config/omarchy/plugins/adii.device-battery --set demo=mixed
omarchy agent look plugin ~/.config/omarchy/plugins/adii.device-battery --set demo=empty --set hideWhenEmpty=false
node ~/.config/omarchy/plugins/adii.device-battery/tests/test_model.js
python3 ~/.config/omarchy/plugins/adii.device-battery/tests/test_hidraw.py
```

## Limitations

A peripheral only appears if it reports charge to UPower, BlueZ Battery1, the
kernel power_supply class, or a supported 2.4 GHz receiver protocol listed
above. Other vendor dongles, and devices whose firmware does not answer the
documented battery query, cannot be listed. Coarse-only HID++ devices show a
level word rather than a percentage unless Solaar can read one. Querying a
sleeping receiver may wake it briefly, which is why the default dongle refresh
interval is five minutes.
