# Dashboards

A dashboard shows live values of several devices on one page, as tiles, with
alerts. The values come from gNMI targets and Collector profiles
(Prometheus / Telegraf, InfluxDB line protocol, SNMP).

The user guide in the app (**Help & User Guide → Set Up Telemetry**) has an
example from the switch's configuration to a dashboard with an alert.

## The first dashboard

Ready-made, in the **Telemetry** panel on the right:

1. Click one under **Ready-made dashboards**.
2. Choose the device and click **Create**. For a new device, pick its kind
   (Juniper, Arista, Cisco, Nokia…): the form comes filled in, and only the
   host is missing.

| Ready-made | Shows | From |
|---|---|---|
| Switch overview | busiest ports, CPU, memory, errors, hottest sensors | gNMI |
| Port errors | errors, drops, link state, link changes | gNMI |
| Hardware health | temperatures, fans, power, CPU, memory | gNMI |
| Optics | light received and sent by lane, laser current | gNMI |
| BGP | sessions, prefixes, times established | gNMI |
| SNMP switch | busiest ports, errors, link state, uptime | SNMP v2c |
| Linux server | load, memory, disks, network | Prometheus node_exporter |
| Sample data | made-up values, no device needed | built in |

What you get is a dashboard of your own: change, add or remove any tile with
**Edit**. The ready-made ones stay as they are, so you can start from them
again. They also are in the form of **Add**, to begin a dashboard with.

From a chart:

1. Open a gNMI or Collector connection and choose **Graphical**.
2. Point at a chart and click **Add to dashboard** (or open the chart and use
   the button above it). Choose a dashboard, or **New dashboard**.

From scratch:

1. Open the **Telemetry** panel on the right and click **Add**.
2. **Add tile**, then choose the source, the profile and the path.
   **Suggest** lists the paths NexTerm knows: starred ones and saved
   subscriptions first, then what the source sends (Collector) or what most
   devices have (gNMI). Type in the filter to find one.

**Device of all tiles** in the editor moves a whole dashboard to another
device.

The connection doesn't have to be open in a tab: the dashboard connects by
itself, with the login of the profile.

## Tiles

| Show | |
|---|---|
| Value | the latest value, large |
| Value with a line | the value and its recent course |
| Chart | the value and a chart with its highest and lowest value |
| List | every value of the path with its name, such as the state of all ports |

- **Counters are shown as rates**, octets as bits per second. **Numbers as**
  changes that for a tile.
- **A path that leaves out which interface** (`/interfaces/interface/state/counters/in-octets`,
  or a metric without its labels) gives every one of them. A chart shows up to
  six as lines with a legend; otherwise the tile lists them, and a click keeps
  that one.
- **If there are many** makes such a tile choose by itself: the highest (or the
  lowest) of the moment. A chart then follows the six highest and leaves out
  what is at 0, so a chart of errors has only the ports with errors.
- **A list** can be in the order of names, or with the highest or lowest first.
  Its last line counts the states: "48 UP · 24 DOWN".
- **Every (seconds)** is how often a gNMI device sends the value, 10 unless you
  change it. A Collector profile has its own interval.
- The time in the toolbar is how far back the charts go. They keep what came
  since the dashboard was opened, up to 500 values for each series.
- A click on the button in a tile's corner shows its chart large; Esc goes back.
- **Rearrange**: drag a tile to another place, change its size with the arrows,
  or delete it. Tiles in the way move to the next free place.

## Alerts

**Add an alert** in the editor: a comparison and a limit, such as `> 8G`. The
limit is in the unit shown beside it, and is compared with what the tile shows,
so for octets with bits per second.

- The tile lights up as long as the value is beyond the limit.
- You are notified when it goes beyond the limit, not at every value after
  that: in NexTerm while its window is in front, else by the system.
- **At most every** keeps a value that goes back and forth from notifying you
  all the time. If it is beyond the limit when that time is over, you are told
  then.
- In a tile with several interfaces, each one has its own alert.
- Text, and the first value of a counter, have no number to compare.

Alerts work while the dashboard is open.

## Export and import

**Export…** in the editor writes a `.tlink-dashboard.json` file. **Import** in
the panel opens one.

```jsonc
{
  "tlinkDashboardFormat": 1,
  "exportedAt": "2026-11-20T…Z",
  "dashboard": {
    "id": "…",
    "name": "…",
    "tiles": [ /* places, sources, paths, alerts */ ]
  }
}
```

The file has the ids of the profiles, not the profiles: no addresses, users,
passwords or keys. The import lists every profile that isn't there and lets
you choose one of yours instead. A dashboard with an id that exists already is
added as a copy.

A file of a newer format isn't opened; the message says so.

## One connection for all

Tabs and tiles that watch the same path of the same profile share one
subscription. It ends half a second after the last of them closes. Changing the
profile (address, login) starts it again with the new settings.

Different paths of a gNMI target are separate subscriptions. Many tiles of one
device are cheaper as one tile with several lines.

## Profiles to start from

Under Profiles & connections, **New profile** has targets for Juniper Junos,
Arista EOS, Cisco IOS XR, Cisco NX-OS and Nokia SR Linux. They have the usual
port, TLS with the certificate checked, and subscriptions for the ports,
CPU, memory and temperatures that start when the tab opens. They log in like
the SSH profile of the same host. Everything in them can be changed.

The device must have gNMI turned on, and the port may differ from the usual
one. **Set up the device** in the profile (Target tab) has the configuration to
copy, by vendor; the same is in
[Set up a device for telemetry](telemetry-device-setup.md).

**Linux server (node_exporter)** and **SNMP v2c agent** are there for the
Collector.

## When a tile has no values

- **Nothing has come for this path yet**: the device has no such path, or
  another spelling. Edit the tile and use **Suggest**, or subscribe to the path
  in a gNMI tab.
- **A message with a triangle** is what the device or the network said. NexTerm
  keeps trying; when it doesn't, the tile has **Try again**.
- **Greyed values with a time** ("40s ago"): the device has stopped sending.
- **isn't among the saved profiles any more**: the profile was deleted. Edit
  the tile and choose another one.
- **An alert doesn't notify**: check **Notify me** in the tile's alert, and
  that the system lets NexTerm show notifications (System Settings →
  Notifications).
