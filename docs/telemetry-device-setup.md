# Set up a device for telemetry

NexTerm reads live values from switches and routers over gNMI. The device must
have gNMI turned on. The same commands are in the gNMI profile: **Target →
Set up the device**, there with the address and port of that profile, and a
**Copy** button. The user guide in the app (**Help & User Guide → Set Up
Telemetry**) goes through it step by step, up to a dashboard with an alert.

## In short

| | Usual port | Encrypted | Tried with NexTerm on |
|---|---|---|---|
| Juniper Junos | 32767 | with a certificate of the device | Junos OS Evolved 23.4 without TLS; the lines with TLS passed its `commit check` |
| Arista EOS | 6030 | with an SSL profile | – |
| Cisco IOS XR | 57400 | always, unless `no-tls` | – |
| Cisco NX-OS | 50051 | always | – |
| Nokia SR Linux | 57400 | with a TLS profile | – |
| Nokia SR OS | 57400 | with a TLS profile | – |

"–" means: written after the documentation of the vendor, not tried on a device.
Try it on one device first.

## For every device

- **Encrypt it.** Without TLS the password of the user can be read on the
  network. With a certificate that the device made itself, choose **TLS · skip
  cert verification** in the profile. For production, have the certificates
  signed by your own CA and choose **TLS** with that CA.
- **A user that can only read** is enough. gNMI can also change the
  configuration (Set); NexTerm does that only when the profile allows it, but
  the device decides. On Junos, for instance, a login class with
  `permissions view` and `deny-grpc-rpc-regexps "/gnmi.gNMI/Set"`; on Arista a
  role that permits `OpenConfig.Get`, with `authorization requests` below the
  transport.
- **Without a login** only in a lab. Junos and SR Linux can stream without
  asking for a username and password; then choose **No login** under **Auth** in
  the profile. Everyone who reaches the port can read the device then, and may
  change its configuration. The documentation of the others has no such setting.
  Cisco IOS XR and NX-OS take a client certificate instead of a password: choose
  **mTLS** under **Security** and **No login** under **Auth**.
- **Let only the collectors in**: an access list for the port that has their
  addresses.
- **Allow enough connections.** NexTerm uses one for each device, whatever it
  shows. Other collectors need theirs, and some devices take only five.
- **Set the clock by NTP.** Values are drawn at the time the device says.
- **Every 10 seconds is enough** for counters, 30 for temperatures and states.
  Many devices don't refresh their counters more often than every few seconds.

<!-- From here on made from tlink-gnmi/src/deviceSetup.ts by its test. -->

## Juniper Junos and Junos OS Evolved

### Encrypted

Make a certificate (operational mode):

```
request security pki generate-key-pair certificate-id nexterm size 2048 type rsa
request security pki local-certificate generate-self-signed certificate-id nexterm subject "CN=switch-1.example.net" domain-name switch-1.example.net
```

Turn on streaming (configuration mode):

```
edit system services extension-service request-response grpc
delete clear-text
set ssl port 32767
set ssl local-certificate nexterm
set ssl use-pki
set ssl hot-reloading
set max-connections 10
set grpc-keep-alive 60
top
commit confirmed 5
```

Check it on the device:

```
show system connections | match 32767
show agent sensors
```

- Type "commit" within 5 minutes once the connection test works; otherwise the device goes back by itself.
- max-connections is 5 unless set, for all collectors together. grpc-keep-alive clears connections whose other end is gone; they count too.
- When the management port has its own routing instance, add "set routing-instance mgmt_junos" before "top".
- "delete clear-text" ends the access without TLS: other collectors that use it must change to TLS too. When there was none it says "statement not found": that is fine.
- use-pki needs Junos OS Evolved 22.2R1 or a Junos of that time. Before, the certificate is one of "security certificates local".

### Not encrypted, for a lab

Turn on streaming (configuration mode):

```
set system services extension-service request-response grpc clear-text port 32767
set system services extension-service request-response grpc max-connections 10
set system services extension-service request-response grpc grpc-keep-alive 60
commit confirmed 5
```

Check it on the device:

```
show system connections | match 32767
show agent sensors
```

- Type "commit" within 5 minutes once the connection test works; otherwise the device goes back by itself.
- max-connections is 5 unless set, for all collectors together. grpc-keep-alive clears connections whose other end is gone; they count too.
- When the management port has its own routing instance, add "set system services extension-service request-response grpc routing-instance mgmt_junos".

### No login and not encrypted, for a lab

Turn on streaming (configuration mode):

```
set system services extension-service request-response grpc clear-text port 32767
set system services extension-service request-response grpc skip-authentication
set system services extension-service request-response grpc max-connections 10
set system services extension-service request-response grpc grpc-keep-alive 60
commit confirmed 5
```

Only if other tools in the lab need NETCONF, or SSH as root (telemetry needs neither):

```
set system services netconf ssh
set system services ssh root-login allow
commit confirmed 5
```

Check it on the device:

```
show system connections | match 32767
show agent sensors
```

- Everyone who reaches this port can then read the device, and may change its configuration. Let only this computer in, by an access list for the port.
- Junos OS Evolved: in a release without the fix for CVE-2026-102012, everyone who reaches the port can also stop gRPC. The Juniper advisory JSA112250 has the fixed releases; there is none for 23.4X100.
- The CLI may not offer "skip-authentication" with Tab: type it in full. To ask for a login again: "delete system services extension-service request-response grpc skip-authentication".
- Type "commit" within 5 minutes once the connection test works; otherwise the device goes back by itself.
- max-connections is 5 unless set, for all collectors together. grpc-keep-alive clears connections whose other end is gone; they count too.
- When the management port has its own routing instance, add "set system services extension-service request-response grpc routing-instance mgmt_junos".

## Arista EOS

### Encrypted

Make a certificate:

```
security pki certificate generate self-signed nexterm.crt key nexterm.key generate rsa 2048 parameters common-name switch-1.example.net
```

Turn on streaming (configuration mode):

```
management security
   ssl profile nexterm
      certificate nexterm.crt key nexterm.key
management api gnmi
   transport grpc default
      ssl profile nexterm
      port 6030
```

Check it on the device:

```
show management api gnmi
```

- When the management port is in a VRF, add "vrf MGMT" (its name) below "transport grpc default".
- For paths of EOS itself (eos_native:/Sysdb/…), add "provider eos-native" below "management api gnmi".
- Save it with "write memory" once the connection test works.

### Not encrypted, for a lab

Turn on streaming (configuration mode):

```
management api gnmi
   transport grpc default
      port 6030
```

Check it on the device:

```
show management api gnmi
```

- When the management port is in a VRF, add "vrf MGMT" (its name) below "transport grpc default".
- For paths of EOS itself (eos_native:/Sysdb/…), add "provider eos-native" below "management api gnmi".
- Save it with "write memory" once the connection test works.

## Cisco IOS XR

### Encrypted

Up to IOS XR 26.3 (configuration mode):

```
grpc
 port 57400
 address-family ipv4
commit
```

From IOS XR 26.4.1, which refuses the form above:

```
grpc
 server nexterm
  port 57400
  address-family ipv4
  ssl-profile-id system_default_profile
  services GNMI
commit
```

Check it on the device:

```
show grpc
```

- The router makes its own certificate.
- A client certificate instead of a password (up to IOS XR 26.3): "tls-mutual" and "certificate-authentication" below "grpc". The common name of the certificate is the user.
- When the management port is in a VRF, add "vrf MGMT" (its name) below "grpc".

### Not encrypted, for a lab

Turn on streaming (configuration mode):

```
grpc
 port 57400
 no-tls
 address-family ipv4
commit
```

Check it on the device:

```
show grpc
```

- Up to IOS XR 26.3. From 26.4.1 use the encrypted form.
- When the management port is in a VRF, add "vrf MGMT" (its name) below "grpc".

## Cisco NX-OS

### Encrypted

Turn on streaming (configuration mode):

```
feature openconfig
feature grpc
grpc port 50051
grpc gnmi max-concurrent-calls 16
```

Make a certificate that lasts (on a computer):

```
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=switch-1.example.net" -keyout nexterm.key -out nexterm.pem
openssl pkcs12 -export -out nexterm.pfx -inkey nexterm.key -in nexterm.pem -certfile nexterm.pem
```

Use it (copy nexterm.pfx to bootflash: first):

```
crypto ca trustpoint nexterm
exit
crypto ca import nexterm pkcs12 bootflash:nexterm.pfx <its password>
grpc certificate nexterm
```

Check it on the device:

```
show grpc gnmi service statistics
```

- NX-OS always encrypts. Its own certificate is valid for one day, then gRPC stops: hence the second and third step.
- A client certificate instead of a password: "grpc client root certificate <trustpoint of your CA>".
- gRPC listens in the management VRF. For the ports of the switch itself: "grpc use-vrf default".
- Save it with "copy running-config startup-config" once the connection test works.

## Nokia SR Linux

### Encrypted

Make a certificate (it prints a key and a certificate):

```
tools system tls generate-self-signed common-name switch-1.example.net
```

Put them into a TLS profile (candidate mode):

```
/ system tls server-profile nexterm key "<the key>"
/ system tls server-profile nexterm certificate "<the certificate>"
/ system tls server-profile nexterm authenticate-client false
```

Turn on streaming (candidate mode):

```
/ system grpc-server mgmt admin-state enable
/ system grpc-server mgmt network-instance mgmt
/ system grpc-server mgmt port 57400
/ system grpc-server mgmt tls-profile nexterm
/ system grpc-server mgmt services [ gnmi ]
commit stay
```

Check it on the device:

```
info from state system grpc-server mgmt
```

- Before SR Linux 24.3.1 this is under "system gnmi-server".

### Not encrypted, for a lab

Turn on streaming (candidate mode):

```
/ system grpc-server mgmt admin-state enable
/ system grpc-server mgmt network-instance mgmt
/ system grpc-server mgmt port 57400
/ system grpc-server mgmt services [ gnmi ]
commit stay
```

Check it on the device:

```
info from state system grpc-server mgmt
```

- When this server has a TLS profile already: "delete / system grpc-server mgmt tls-profile".
- Before SR Linux 24.3.1 this is under "system gnmi-server".

### No login and not encrypted, for a lab

Turn on streaming (candidate mode):

```
/ system grpc-server mgmt admin-state enable
/ system grpc-server mgmt network-instance mgmt
/ system grpc-server mgmt port 57400
/ system grpc-server mgmt services [ gnmi ]
/ system grpc-server mgmt metadata-authentication false
commit stay
```

Check it on the device:

```
info from state system grpc-server mgmt
```

- Everyone who reaches this port can then read the device, and may change its configuration. Let only this computer in, by an access list for the port.
- To ask for a login again: "/ system grpc-server mgmt metadata-authentication true".
- When this server has a TLS profile already: "delete / system grpc-server mgmt tls-profile".
- Before SR Linux 24.3.1 this is under "system gnmi-server".

## Nokia SR OS

### Encrypted

Turn on streaming (MD-CLI, edit-config private):

```
/configure system grpc tls-server-profile "nexterm"
/configure system grpc gnmi admin-state enable
/configure system grpc admin-state enable
commit
```

- The user needs access to gRPC: "/configure system security user-params local-user user "NAME" access grpc true".
- The TLS profile with the router's certificate is under "/configure system security tls server-tls-profile".

### Not encrypted, for a lab

Turn on streaming (MD-CLI, edit-config private):

```
/configure system grpc allow-unsecure-connection
/configure system grpc gnmi admin-state enable
/configure system grpc admin-state enable
commit
```

- The user needs access to gRPC: "/configure system security user-params local-user user "NAME" access grpc true".
