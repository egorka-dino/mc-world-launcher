import { describe, expect, it } from 'vitest'
import { interfaceOf, isTunnelInterface, parseMacRouteGet, parseWindowsRoutes, windowsRouteTo } from '../../src/adapters/p2p/netEnv'

// Real output on a Mac on an iPhone hotspot with a full-tunnel OpenVPN (0/1 and 128/1 via utun4).
const MAC_ROUTE_GET = `   route to: 1.1.1.1
destination: default
       mask: 128.0.0.0
    gateway: 10.8.0.1
  interface: utun4
      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>
`
// Windows with OpenVPN: the default route stays, 0/1 and 128/1 go through the TAP adapter.
const WIN_ROUTES = `===========================================================================
IPv4 Route Table
===========================================================================
Active Routes:
Network Destination        Netmask          Gateway       Interface  Metric
          0.0.0.0          0.0.0.0      192.168.1.1    192.168.1.23     25
          0.0.0.0        128.0.0.0         10.8.0.1       10.8.0.6    259
        10.8.0.0    255.255.255.0         On-link          10.8.0.6    259
        127.0.0.0        255.0.0.0         On-link         127.0.0.1    331
        128.0.0.0        128.0.0.0         10.8.0.1       10.8.0.6    259
      192.168.1.0    255.255.255.0         On-link      192.168.1.23    281
===========================================================================
Persistent Routes:
  None
`
const WIN_IFACES = {
  'Wi-Fi': [{ address: '192.168.1.23', family: 'IPv4', internal: false }],
  'OpenVPN TAP-Windows6': [{ address: '10.8.0.6', family: 'IPv4', internal: false }],
}

describe('routing diagnostics', () => {
  it('macOS: internet traffic through a VPN', () => {
    expect(parseMacRouteGet(MAC_ROUTE_GET)).toBe('utun4')
    expect(parseMacRouteGet(MAC_ROUTE_GET.replace('utun4', 'en0'))).toBe('en0')
  })

  it('Windows: the 128/1 VPN route wins for internet traffic', () => {
    const routes = parseWindowsRoutes(WIN_ROUTES)
    expect(routes).toHaveLength(6) // On-link routes count for route selection; only default routes need a gateway address
    expect(windowsRouteTo(routes, '1.1.1.1')?.iface).toBe('10.8.0.6')
    expect(interfaceOf('10.8.0.6', WIN_IFACES)).toBe('OpenVPN TAP-Windows6')
  })

  it('Windows without a VPN: the default route is the internet route', () => {
    const routes = parseWindowsRoutes(WIN_ROUTES).filter((r) => r.iface !== '10.8.0.6')
    expect(windowsRouteTo(routes, '1.1.1.1')?.iface).toBe('192.168.1.23')
  })

  it.each(['utun4', 'ipsec0', 'ppp0', 'tun0', 'wg0', 'OpenVPN TAP-Windows6', 'WireGuard Tunnel', 'NordLynx', 'Tailscale'])('%s is a tunnel', (n) => {
    expect(isTunnelInterface(n)).toBe(true)
  })

  it.each(['en0', 'en7', 'Wi-Fi', 'Ethernet', 'bridge100', 'eth0', 'wlan0'])('%s is not a tunnel', (n) => {
    expect(isTunnelInterface(n)).toBe(false)
  })

  it('finds interface names', () => {
    const ifaces = { en0: [{ address: 'fe80::1%en0', family: 'IPv6', internal: false }, { address: '172.20.10.2', family: 'IPv4', internal: false }] }
    expect(interfaceOf('172.20.10.2', ifaces)).toBe('en0')
    expect(interfaceOf('fe80::1', ifaces)).toBe('en0')
    expect(interfaceOf('8.8.8.8', ifaces)).toBeNull()
  })
})
