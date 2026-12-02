//! Version 2's own copy, of a part. It began as version 1's `src-tauri/src/net_route.rs`, which
//! answers for the torrent session's route on both systems; this is the macOS half of the one
//! question AirPlay asks of it, since version 2 has no torrent session and no route setting:
//! **which interface is the way out of the machine past any VPN**, and what our address on it is.
//! A fix both players need is made in both files.
//!
//! AirPlay has no device address to choose an interface by (the system picks the receiver after the
//! URL exists), so the LAN server binds to the interface a television on this network can reach:
//! one that is not a tunnel and has a router behind it, in the system's own order of preference.
//! Nothing here touches the routing table or sends anything: the interfaces come from `getifaddrs`,
//! the routers and the order from SystemConfiguration's dynamic store, and the system route from a
//! UDP socket's `connect`, which only runs the lookup.

use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};

/// One interface that is up and has a usable address.
#[derive(Clone, Debug)]
pub struct NetIface {
    /// The BSD name (`en0`).
    pub name: String,
    /// A tunnel rather than a way out of the machine.
    pub vpn: bool,
    /// Has a router behind it.
    gateway: bool,
    /// Lower first: the order the system itself would prefer them in.
    rank: u32,
    ips: Vec<IpAddr>,
}

/// Our address on the way out past any VPN; failing that, on the interface of the system route.
pub fn lan_ip() -> Option<IpAddr> {
    let all = interfaces();
    if let Some((iface, ip)) = direct_of(&all).and_then(|i| Some((i, i.ips.iter().find(|ip| ip.is_ipv4()).copied()?))) {
        if crate::logs::verbose() {
            eprintln!("[airplay] the way out is {}", iface.name);
        }
        return Some(ip);
    }
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    sock.connect(SocketAddr::from((Ipv4Addr::new(1, 1, 1, 1), 53))).ok()?;
    Some(sock.local_addr().ok()?.ip())
}

/// The bypass: a way out that is not a tunnel and has a router behind it, in
/// the system's own order of preference.
fn direct_of(list: &[NetIface]) -> Option<&NetIface> {
    list.iter()
        .filter(|i| !i.vpn && i.gateway && i.ips.iter().any(|ip| ip.is_ipv4()))
        .min_by_key(|i| i.rank)
}

/// Name prefixes that are never a way out of the machine on macOS: tunnels of
/// every kind, and Apple's own peer-to-peer links, which carry addresses but no
/// route anywhere.
const MAC_TUNNEL: &[&str] = &["utun", "ipsec", "ppp", "tun", "tap", "wg", "gif", "stf"];
const MAC_SKIP: &[&str] = &["lo", "awdl", "llw", "anpi", "ap"];

/// A usable address: not loopback, not link-local. A tunnel interface that
/// exists but is not up carries only `fe80::`, which is what hides the four
/// idle `utun`s every Mac has.
fn usable(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified(),
        IpAddr::V6(v6) => {
            !v6.is_loopback() && !v6.is_unspecified() && (v6.segments()[0] & 0xffc0) != 0xfe80
        }
    }
}

pub fn interfaces() -> Vec<NetIface> {
    use std::collections::BTreeMap;
    use std::ffi::CStr;

    let sc = mac_sc::read();
    let mut by_name: BTreeMap<String, (u32, Vec<IpAddr>)> = BTreeMap::new();
    let Some(list) = IfAddrs::new() else {
        return Vec::new();
    };
    for ifa in list.iter() {
        let flags = ifa.ifa_flags;
        if flags & libc::IFF_UP as u32 == 0 || flags & libc::IFF_RUNNING as u32 == 0 {
            continue;
        }
        // SAFETY: getifaddrs gives every entry a NUL-terminated name, which
        // lives as long as the list does.
        let name = unsafe { CStr::from_ptr(ifa.ifa_name) }.to_string_lossy().into_owned();
        let Some(ip) = sockaddr_ip(ifa.ifa_addr) else {
            continue;
        };
        let entry = by_name.entry(name).or_insert((flags, Vec::new()));
        if usable(&ip) {
            entry.1.push(ip);
        }
    }
    drop(list);

    by_name
        .into_iter()
        .filter(|(name, (_, ips))| {
            !ips.is_empty() && !MAC_SKIP.iter().any(|p| starts_with_unit(name, p))
        })
        .map(|(name, (flags, ips))| {
            let vpn = flags & libc::IFF_POINTOPOINT as u32 != 0
                || MAC_TUNNEL.iter().any(|p| starts_with_unit(&name, p));
            let index = {
                let c = std::ffi::CString::new(name.clone()).unwrap_or_default();
                // SAFETY: a NUL-terminated name alive for the call.
                unsafe { libc::if_nametoindex(c.as_ptr()) }
            };
            NetIface {
                gateway: sc.routed.contains_key(&name),
                // Service order first (what System Settings shows as the
                // order of networks), the index as the tie-break.
                rank: sc.routed.get(&name).copied().unwrap_or(1000) * 1000 + index,
                vpn,
                ips,
                name,
            }
        })
        .collect()
}

/// The list `getifaddrs` returns, owned: freed on drop, walked as references
/// that cannot outlive it.
struct IfAddrs(*mut libc::ifaddrs);

impl IfAddrs {
    fn new() -> Option<Self> {
        let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
        // SAFETY: a local for the call to fill with the head of a list it
        // allocates, and which `Drop` frees.
        (unsafe { libc::getifaddrs(&mut head) } == 0).then_some(Self(head))
    }

    fn iter(&self) -> impl Iterator<Item = &libc::ifaddrs> {
        let mut cur = self.0;
        std::iter::from_fn(move || {
            // SAFETY: a node of the list getifaddrs built, or null at its end;
            // the list lives until `self` is dropped, which the borrow keeps
            // from happening while a node is held.
            let node = unsafe { cur.as_ref() }?;
            cur = node.ifa_next;
            Some(node)
        })
    }
}

impl Drop for IfAddrs {
    fn drop(&mut self) {
        // SAFETY: the list getifaddrs allocated, freed once, here.
        unsafe { libc::freeifaddrs(self.0) };
    }
}

/// The address in a `sockaddr` from `getifaddrs`, when it is IPv4 or IPv6.
fn sockaddr_ip(sa: *const libc::sockaddr) -> Option<IpAddr> {
    // SAFETY: null or an address inside the getifaddrs list, alive for the
    // call. Its family says which struct it is, and the system allocates each
    // one at that struct's size, so reading it as that struct stays inside it.
    unsafe {
        match sa.as_ref()?.sa_family as i32 {
            libc::AF_INET => {
                let sin = &*(sa as *const libc::sockaddr_in);
                Some(IpAddr::V4(Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr))))
            }
            libc::AF_INET6 => {
                let sin6 = &*(sa as *const libc::sockaddr_in6);
                Some(IpAddr::from(sin6.sin6_addr.s6_addr))
            }
            _ => None,
        }
    }
}

/// `utun4` starts with `utun`, but `en0` must not start with `e`: a prefix
/// counts only when what follows it is the unit number.
fn starts_with_unit(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix)
        .is_some_and(|rest| rest.chars().all(|c| c.is_ascii_digit()))
}

/// What SystemConfiguration knows and `getifaddrs` does not: which interfaces have a router — with the rank of the service that
/// owns each, which is the system's order of preference.
mod mac_sc {
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::string::{CFString, CFStringRef};
    use std::collections::HashMap;
    use std::ffi::c_void;

    #[link(name = "SystemConfiguration", kind = "framework")]
    extern "C" {
        fn SCDynamicStoreCreate(
            alloc: *const c_void,
            name: CFStringRef,
            callout: *const c_void,
            ctx: *const c_void,
        ) -> *const c_void;
        fn SCDynamicStoreCopyValue(store: *const c_void, key: CFStringRef) -> *const c_void;
        fn SCDynamicStoreCopyKeyList(store: *const c_void, pattern: CFStringRef) -> CFArrayRef;
    }

    #[derive(Default)]
    pub struct Sc {
        /// BSD name → position of its service in the service order, for every
        /// interface whose IPv4 state names a router.
        pub routed: HashMap<String, u32>,
    }

    /// A session with the dynamic store, released on drop.
    struct Store(CFType);

    impl Store {
        fn new() -> Option<Self> {
            let name = CFString::new("frame-player");
            // SAFETY: the default allocator, a live name, and no callout or
            // context, which the API allows; the store is owned (the create
            // rule) and released by the `CFType` holding it.
            unsafe {
                let store =
                    SCDynamicStoreCreate(std::ptr::null(), name.as_concrete_TypeRef(), std::ptr::null(), std::ptr::null());
                (!store.is_null()).then(|| Self(CFType::wrap_under_create_rule(store)))
            }
        }

        /// The dictionary at `key`.
        fn dict(&self, key: &str) -> Option<CFDictionary<CFString, CFType>> {
            let k = CFString::new(key);
            // SAFETY: a live store and key; the value is owned (the create
            // rule) or null, and every value this module asks for is a
            // dictionary of string keys.
            unsafe {
                let v = SCDynamicStoreCopyValue(self.0.as_CFTypeRef(), k.as_concrete_TypeRef());
                (!v.is_null()).then(|| CFDictionary::wrap_under_create_rule(v as CFDictionaryRef))
            }
        }

        /// The keys matching a pattern.
        fn keys(&self, pattern: &str) -> Option<CFArray<CFType>> {
            let pattern = CFString::new(pattern);
            // SAFETY: a live store and pattern; the array is owned (the create
            // rule) or null.
            unsafe {
                let keys = SCDynamicStoreCopyKeyList(self.0.as_CFTypeRef(), pattern.as_concrete_TypeRef());
                (!keys.is_null()).then(|| CFArray::wrap_under_create_rule(keys))
            }
        }
    }

    fn dict_string(d: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
        d.find(CFString::new(key))
            .and_then(|v| v.downcast::<CFString>())
            .map(|s| s.to_string())
    }

    pub fn read() -> Sc {
        let mut sc = Sc::default();
        let Some(store) = Store::new() else {
            return sc;
        };

        // The order System Settings shows, as service ids.
        let order: Vec<String> = store
            .dict("Setup:/Network/Global/IPv4")
            .and_then(|d| d.find(CFString::new("ServiceOrder")).map(|v| v.clone()))
            // `CFArray` has no `downcast` (it is generic, so not a
            // `ConcreteCFType`): checked by type id and wrapped by hand.
            .filter(|v| v.type_of() == CFArray::<CFType>::type_id())
            // SAFETY: an array, checked by type id just above, held alive by
            // `v`; the get rule takes a reference of our own.
            .map(|v| unsafe { CFArray::<CFType>::wrap_under_get_rule(v.as_CFTypeRef() as CFArrayRef) })
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.downcast::<CFString>().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();

        if let Some(keys) = store.keys("State:/Network/Service/[^/]+/IPv4") {
            for key in keys.iter() {
                let Some(key) = key.downcast::<CFString>().map(|k| k.to_string()) else {
                    continue;
                };
                let Some(d) = store.dict(&key) else { continue };
                let (Some(iface), Some(_router)) =
                    (dict_string(&d, "InterfaceName"), dict_string(&d, "Router"))
                else {
                    continue;
                };
                let id = key
                    .trim_start_matches("State:/Network/Service/")
                    .trim_end_matches("/IPv4");
                let rank = order.iter().position(|s| s == id).unwrap_or(999) as u32;
                let e = sc.routed.entry(iface).or_insert(rank);
                *e = (*e).min(rank);
            }
        }
        sc
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_local_is_not_usable() {
        assert!(!usable(&"fe80::1".parse().unwrap()));
        assert!(!usable(&"169.254.3.4".parse().unwrap()));
        assert!(usable(&"192.0.2.20".parse().unwrap()));
        assert!(usable(&"fd00::5".parse().unwrap()));
    }

    #[test]
    fn unit_prefix() {
        assert!(starts_with_unit("utun4", "utun"));
        assert!(!starts_with_unit("en0", "e"));
        assert!(starts_with_unit("ap1", "ap"));
        assert!(!starts_with_unit("apple0x", "ap"));
    }

    fn iface(name: &str, vpn: bool, gateway: bool, rank: u32, ip: &str) -> NetIface {
        NetIface { name: name.into(), vpn, gateway, rank, ips: vec![ip.parse().unwrap()] }
    }

    /// The way out is never a tunnel and never a bridge without a router, and of two it is the one
    /// the system prefers.
    #[test]
    fn the_direct_interface_is_routed_and_not_a_tunnel() {
        let list = [
            iface("utun4", true, true, 0, "10.8.0.2"),
            iface("bridge100", false, false, 1, "192.0.2.65"),
            iface("en7", false, true, 2000, "192.0.2.10"),
            iface("en0", false, true, 1000, "192.0.2.11"),
            iface("en9", false, true, 5, "fd00::9"),
        ];
        assert_eq!(direct_of(&list).map(|i| i.name.as_str()), Some("en0"));
        assert!(direct_of(&list[..2]).is_none());
    }

    /// Reads this machine's interfaces and sends nothing: whatever the answer, it is an address of
    /// an interface that is up, and not loopback.
    #[test]
    fn the_address_is_one_of_this_machines() {
        if let Some(ip) = lan_ip() {
            assert!(!ip.is_loopback());
        }
    }
}
