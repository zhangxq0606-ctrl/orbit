//! Per-update loopback counting proxy (pure TCP byte pass-through, zero TLS MITM).
//! Binds strictly to 127.0.0.1:0 for the lifetime of a single update command, authenticates
//! requests with a per-session random Proxy-Authorization nonce, and counts downstream bytes
//! relayed from upstream (direct or chained HTTP proxy) to the child process.

use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    hash::{Hash, Hasher},
    io::{self, Read, Write},
    net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MAX_TUNNELS: usize = 32;
const MAX_HEAD_BYTES: usize = 16 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const IO_TIMEOUT: Duration = Duration::from_secs(60);
const POLL_SLICE: Duration = Duration::from_secs(5);

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

fn generate_nonce() -> String {
    let seq = NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let stack_addr = (&seq as *const u64) as usize;
    let mut h1 = DefaultHasher::new();
    (seq, nanos, pid, stack_addr, 0x9e37_79b9_7f4a_7c15u64).hash(&mut h1);
    let a = h1.finish();
    let mut h2 = DefaultHasher::new();
    (a, nanos.rotate_left(17), pid ^ 0x5a5a_a5a5, seq.wrapping_mul(31)).hash(&mut h2);
    let b = h2.finish();
    format!("{a:016x}{b:016x}")
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

struct ActiveTunnelGuard(Arc<AtomicUsize>);
impl Drop for ActiveTunnelGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

struct SocketRegistry {
    closed: bool,
    next_id: u64,
    sockets: HashMap<u64, TcpStream>,
}

impl SocketRegistry {
    fn new() -> Self {
        Self {
            closed: false,
            next_id: 1,
            sockets: HashMap::new(),
        }
    }

    fn register(&mut self, stream: &TcpStream) -> Option<u64> {
        if self.closed {
            let _ = stream.shutdown(Shutdown::Both);
            return None;
        }
        let cloned = stream.try_clone().ok()?;
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        self.sockets.insert(id, cloned);
        Some(id)
    }

    fn unregister(&mut self, id: u64) {
        self.sockets.remove(&id);
    }

    fn shutdown_all(&mut self) {
        self.closed = true;
        for (_, s) in self.sockets.drain() {
            let _ = s.shutdown(Shutdown::Both);
        }
    }
}

struct SocketEntryGuard {
    id: u64,
    registry: Arc<Mutex<SocketRegistry>>,
}

impl Drop for SocketEntryGuard {
    fn drop(&mut self) {
        if let Ok(mut reg) = self.registry.lock() {
            reg.unregister(self.id);
        }
    }
}

pub struct TrafficMeter {
    port: u16,
    nonce: String,
    bytes: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    registry: Arc<Mutex<SocketRegistry>>,
    handle: Option<JoinHandle<()>>,
}

impl TrafficMeter {
    pub fn start(upstream: Option<(String, u16)>, bypass: Option<String>) -> io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;

        let nonce = generate_nonce();
        let expected_auth = format!("Basic {}", base64_encode(format!("orbit:{nonce}").as_bytes()));

        let bytes = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let active = Arc::new(AtomicUsize::new(0));
        let registry = Arc::new(Mutex::new(SocketRegistry::new()));

        let b_clone = bytes.clone();
        let s_clone = stop.clone();
        let a_clone = active.clone();
        let r_clone = registry.clone();

        let handle = thread::spawn(move || {
            while !s_clone.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, addr)) => {
                        if !addr.ip().is_loopback() {
                            continue;
                        }
                        if a_clone.fetch_add(1, Ordering::AcqRel) >= MAX_TUNNELS {
                            a_clone.fetch_sub(1, Ordering::AcqRel);
                            let mut s = stream;
                            let _ = s.write_all(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
                            continue;
                        }
                        let guard = ActiveTunnelGuard(a_clone.clone());
                        let up = upstream.clone();
                        let bp = bypass.clone();
                        let counter = b_clone.clone();
                        let auth = expected_auth.clone();
                        let reg = r_clone.clone();
                        let stop_flag = s_clone.clone();
                        thread::spawn(move || {
                            let _guard = guard;
                            let _ = handle_client(
                                stream,
                                up.as_ref(),
                                bp.as_deref(),
                                &counter,
                                &auth,
                                &reg,
                                &stop_flag,
                            );
                        });
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(25));
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            port,
            nonce,
            bytes,
            stop,
            registry,
            handle: Some(handle),
        })
    }

    pub fn proxy_url(&self) -> String {
        format!("http://orbit:{}@127.0.0.1:{}", self.nonce, self.port)
    }

    pub fn downloaded(&self) -> u64 {
        self.bytes.load(Ordering::Relaxed)
    }

    #[cfg(test)]
    fn active_registered_sockets(&self) -> usize {
        self.registry.lock().map(|r| r.sockets.len()).unwrap_or(0)
    }
}

impl Drop for TrafficMeter {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Ok(mut reg) = self.registry.lock() {
            reg.shutdown_all();
        }
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if h == "localhost" || h == "127.0.0.1" || h == "::1" {
        return true;
    }
    h.parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

fn should_bypass(host: &str, bypass: Option<&str>) -> bool {
    let h = host.trim().trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if is_loopback_host(&h) {
        return true;
    }
    bypass.is_some_and(|list| {
        list.split(',').any(|raw_entry| {
            let entry = raw_entry.trim().to_ascii_lowercase();
            if entry.is_empty() {
                return false;
            }
            let normalized = if let Some(rest) = entry.strip_prefix('[') {
                // IPv6 literal such as [::1] or [::1]:8080
                rest.split(']').next().unwrap_or("")
            } else if entry.matches(':').count() > 1 {
                // Bare IPv6 literal such as ::1 or fe80::1
                entry.as_str()
            } else {
                entry.split(':').next().unwrap_or("")
            };
            let suffix = normalized.trim_start_matches('.');
            !suffix.is_empty()
                && (suffix == "*" || h == suffix || h.ends_with(&format!(".{suffix}")))
        })
    })
}

fn verify_proxy_auth(head_str: &str, expected_auth: &str) -> bool {
    for line in head_str.lines().skip(1) {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("proxy-authorization") {
                return constant_time_eq(value.trim().as_bytes(), expected_auth.as_bytes());
            }
        }
    }
    false
}

fn rewrite_http_head(head_str: &str, first_line: &str) -> String {
    let mut rewritten = format!("{first_line}\r\n");
    for line in head_str.lines().skip(1) {
        if line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("proxy-connection:")
            || lower.starts_with("connection:")
            || lower.starts_with("proxy-authorization:")
        {
            continue;
        }
        rewritten.push_str(line);
        rewritten.push_str("\r\n");
    }
    rewritten.push_str("Connection: close\r\n\r\n");
    rewritten
}

fn read_http_head(stream: &mut TcpStream) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "eof before header end",
            ));
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let tail = buf.split_off(pos + 4);
            return Ok((buf, tail));
        }
        if buf.len() > MAX_HEAD_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "header too large",
            ));
        }
    }
}

fn connect_host(host: &str, port: u16) -> io::Result<TcpStream> {
    let mut last_err = io::Error::new(io::ErrorKind::AddrNotAvailable, "no resolved address");
    for addr in (host, port).to_socket_addrs()? {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(s) => return Ok(s),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

fn split_host_port(authority: &str, default_port: u16) -> Option<(String, u16)> {
    let s = authority.trim();
    if let Some(rest) = s.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        let port = if let Some(p) = after.strip_prefix(':') {
            p.parse::<u16>().ok()?
        } else {
            default_port
        };
        return Some((host.to_owned(), port));
    }
    if let Some((host, p)) = s.rsplit_once(':') {
        if !host.is_empty() {
            if let Ok(port) = p.parse::<u16>() {
                return Some((host.to_owned(), port));
            }
        }
    }
    if s.is_empty() {
        None
    } else {
        Some((s.to_owned(), default_port))
    }
}

fn register_socket(
    registry: &Arc<Mutex<SocketRegistry>>,
    stream: &TcpStream,
) -> Option<SocketEntryGuard> {
    let mut reg = registry.lock().ok()?;
    let id = reg.register(stream)?;
    Some(SocketEntryGuard {
        id,
        registry: registry.clone(),
    })
}

fn is_timeout_err(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
    )
}

fn relay_counting(
    mut client: TcpStream,
    mut upstream: TcpStream,
    client_tail: &[u8],
    counter: &Arc<AtomicU64>,
    _c_guard: SocketEntryGuard,
    _u_guard: SocketEntryGuard,
    stop: &Arc<AtomicBool>,
) -> io::Result<()> {
    // Use short read slices + shared bidirectional last-activity timestamp so a long one-way
    // download (>60s without upstream writes) is never killed prematurely, while genuine idle
    // stalls (>60s with zero traffic in either direction) or cancellations still terminate cleanly.
    let _ = client.set_read_timeout(Some(POLL_SLICE));
    let _ = client.set_write_timeout(Some(IO_TIMEOUT));
    let _ = upstream.set_read_timeout(Some(POLL_SLICE));
    let _ = upstream.set_write_timeout(Some(IO_TIMEOUT));

    if !client_tail.is_empty() {
        upstream.write_all(client_tail)?;
    }

    let start = Instant::now();
    let last_activity = Arc::new(AtomicU64::new(0));
    let idle_limit_ms = IO_TIMEOUT.as_millis() as u64;

    let mut c_read = client.try_clone()?;
    let mut u_write = upstream.try_clone()?;
    let stop_up = stop.clone();
    let act_up = last_activity.clone();
    let up_thread = thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        while !stop_up.load(Ordering::Relaxed) {
            match c_read.read(&mut buf) {
                Ok(0) => {
                    // Propagate genuine client EOF half-close only.
                    let _ = u_write.shutdown(Shutdown::Write);
                    break;
                }
                Ok(n) => {
                    act_up.store(start.elapsed().as_millis() as u64, Ordering::Relaxed);
                    if u_write.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
                Err(ref e) if is_timeout_err(e) => {
                    let now_ms = start.elapsed().as_millis() as u64;
                    let last = act_up.load(Ordering::Relaxed);
                    if now_ms.saturating_sub(last) >= idle_limit_ms {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    let mut buf = [0u8; 16 * 1024];
    while !stop.load(Ordering::Relaxed) {
        match upstream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                last_activity.store(start.elapsed().as_millis() as u64, Ordering::Relaxed);
                counter.fetch_add(n as u64, Ordering::Relaxed);
                if client.write_all(&buf[..n]).is_err() {
                    break;
                }
            }
            Err(ref e) if is_timeout_err(e) => {
                let now_ms = start.elapsed().as_millis() as u64;
                let last = last_activity.load(Ordering::Relaxed);
                if now_ms.saturating_sub(last) >= idle_limit_ms {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    // Shut down both sides so up_thread exits immediately instead of waiting for POLL_SLICE.
    let _ = client.shutdown(Shutdown::Both);
    let _ = upstream.shutdown(Shutdown::Both);
    let _ = up_thread.join();
    Ok(())
}

fn handle_client(
    mut client: TcpStream,
    upstream_cfg: Option<&(String, u16)>,
    bypass: Option<&str>,
    counter: &Arc<AtomicU64>,
    expected_auth: &str,
    registry: &Arc<Mutex<SocketRegistry>>,
    stop: &Arc<AtomicBool>,
) -> io::Result<()> {
    if stop.load(Ordering::Relaxed) {
        return Ok(());
    }
    // Register client socket immediately so cancellation/drop interrupts header reads and handshakes too.
    let Some(c_guard) = register_socket(registry, &client) else {
        return Ok(());
    };
    client.set_nonblocking(false)?;
    client.set_read_timeout(Some(Duration::from_secs(30)))?;
    client.set_write_timeout(Some(Duration::from_secs(30)))?;

    let (head, client_tail) = read_http_head(&mut client)?;
    if stop.load(Ordering::Relaxed) {
        return Ok(());
    }
    let head_str = String::from_utf8_lossy(&head);
    let first_line = head_str.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next())
    else {
        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return Ok(());
    };

    if !verify_proxy_auth(&head_str, expected_auth) {
        let _ = client.write_all(
            b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"orbit\"\r\nConnection: close\r\n\r\n",
        );
        return Ok(());
    }

    if method.eq_ignore_ascii_case("CONNECT") {
        let Some((host, port)) = split_host_port(target, 443) else {
            let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
            return Ok(());
        };
        let use_upstream = upstream_cfg.filter(|_| !should_bypass(&host, bypass));
        if let Some((up_host, up_port)) = use_upstream {
            let mut upstream = match connect_host(up_host, *up_port) {
                Ok(s) => s,
                Err(_) => {
                    let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
                    return Ok(());
                }
            };
            let Some(u_guard) = register_socket(registry, &upstream) else {
                return Ok(());
            };
            upstream.set_read_timeout(Some(Duration::from_secs(30)))?;
            upstream.set_write_timeout(Some(Duration::from_secs(30)))?;
            let req = format!(
                "CONNECT {target} HTTP/1.1\r\nHost: {target}\r\nProxy-Connection: Keep-Alive\r\n\r\n"
            );
            upstream.write_all(req.as_bytes())?;
            let (resp_head, resp_tail) = read_http_head(&mut upstream)?;
            client.write_all(&resp_head)?;
            if !resp_tail.is_empty() {
                counter.fetch_add(resp_tail.len() as u64, Ordering::Relaxed);
                client.write_all(&resp_tail)?;
            }
            let status_ok = String::from_utf8_lossy(&resp_head)
                .lines()
                .next()
                .and_then(|l| l.split_whitespace().nth(1))
                .is_some_and(|code| code == "200");
            if !status_ok {
                return Ok(());
            }
            return relay_counting(client, upstream, &client_tail, counter, c_guard, u_guard, stop);
        }

        // Prevent local SSRF tunneling to arbitrary loopback services in production builds.
        #[cfg(not(test))]
        if is_loopback_host(&host) {
            let _ = client.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
            return Ok(());
        }

        let upstream = match connect_host(&host, port) {
            Ok(s) => s,
            Err(_) => {
                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
                return Ok(());
            }
        };
        let Some(u_guard) = register_socket(registry, &upstream) else {
            return Ok(());
        };
        client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")?;
        return relay_counting(client, upstream, &client_tail, counter, c_guard, u_guard, stop);
    }

    // Plain HTTP request (e.g. GET http://host/path HTTP/1.1)
    let parsed = reqwest::Url::parse(target).ok();
    let host = parsed
        .as_ref()
        .and_then(|u| u.host_str())
        .map(str::to_owned)
        .unwrap_or_default();
    if host.is_empty() {
        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return Ok(());
    }
    let use_upstream = upstream_cfg.filter(|_| !should_bypass(&host, bypass));
    if let Some((up_host, up_port)) = use_upstream {
        let mut upstream = match connect_host(up_host, *up_port) {
            Ok(s) => s,
            Err(_) => {
                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
                return Ok(());
            }
        };
        let Some(u_guard) = register_socket(registry, &upstream) else {
            return Ok(());
        };
        // Strip Proxy-Authorization & force Connection: close so chained proxies never hang Keep-Alive.
        let rewritten = rewrite_http_head(&head_str, first_line);
        upstream.write_all(rewritten.as_bytes())?;
        return relay_counting(client, upstream, &client_tail, counter, c_guard, u_guard, stop);
    }

    #[cfg(not(test))]
    if is_loopback_host(&host) {
        let _ = client.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return Ok(());
    }

    let url = parsed.unwrap();
    let port = url.port_or_known_default().unwrap_or(80);
    let mut path = url.path().to_owned();
    if let Some(q) = url.query() {
        path.push('?');
        path.push_str(q);
    }
    let mut upstream = match connect_host(&host, port) {
        Ok(s) => s,
        Err(_) => {
            let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
            return Ok(());
        }
    };
    let Some(u_guard) = register_socket(registry, &upstream) else {
        return Ok(());
    };
    let rewritten = rewrite_http_head(&head_str, &format!("{method} {path} {version}"));
    upstream.write_all(rewritten.as_bytes())?;
    relay_counting(client, upstream, &client_tail, counter, c_guard, u_guard, stop)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auth_header(meter: &TrafficMeter) -> String {
        let u = reqwest::Url::parse(&meter.proxy_url()).unwrap();
        let cred = format!("{}:{}", u.username(), u.password().unwrap());
        format!("Basic {}", base64_encode(cred.as_bytes()))
    }

    #[test]
    fn bypass_matches_loopback_ipv6_and_suffixes() {
        assert!(should_bypass("127.0.0.1", None));
        assert!(should_bypass("localhost", None));
        assert!(should_bypass("::1", None));
        assert!(should_bypass("[::1]", None));
        assert!(should_bypass("fe80::1", Some("fe80::1, .internal.corp")));
        assert!(should_bypass("registry.internal.corp", Some(".internal.corp, example.com")));
        assert!(!should_bypass("registry.npmjs.org", Some(".internal.corp, example.com")));
    }

    #[test]
    fn rejects_unauthenticated_proxy_requests_with_407() {
        let meter = TrafficMeter::start(None, None).unwrap();
        let u = reqwest::Url::parse(&meter.proxy_url()).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", u.port().unwrap())).unwrap();
        client
            .write_all(b"GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n")
            .unwrap();
        let mut resp = String::new();
        client.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 407 "));
    }

    #[test]
    fn counts_bytes_over_direct_connect_tunnel() {
        let payload = vec![b'A'; 48 * 1024];
        let payload_len = payload.len() as u64;
        let origin = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let origin_port = origin.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut s, _) = origin.accept().unwrap();
            let mut req = [0u8; 64];
            let _ = s.read(&mut req);
            s.write_all(&payload).unwrap();
            let _ = s.shutdown(Shutdown::Both);
        });

        let meter = TrafficMeter::start(None, None).unwrap();
        let u = reqwest::Url::parse(&meter.proxy_url()).unwrap();
        let auth = auth_header(&meter);
        let mut client = TcpStream::connect(("127.0.0.1", u.port().unwrap())).unwrap();
        client
            .write_all(
                format!(
                    "CONNECT 127.0.0.1:{origin_port} HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nProxy-Authorization: {auth}\r\n\r\n"
                )
                .as_bytes(),
            )
            .unwrap();
        let (head, mut tail) = read_http_head(&mut client).unwrap();
        assert!(String::from_utf8_lossy(&head).starts_with("HTTP/1.1 200"));
        client.write_all(b"ping").unwrap();
        let mut rest = Vec::new();
        client.read_to_end(&mut rest).unwrap();
        tail.extend_from_slice(&rest);
        assert_eq!(tail.len() as u64, payload_len);
        server.join().unwrap();

        assert!(meter.downloaded() >= payload_len);
    }

    #[test]
    fn chained_plain_http_strips_auth_forces_close_and_does_not_hang() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let up_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_clone = seen.clone();
        let server = thread::spawn(move || {
            let (mut s, _) = upstream.accept().unwrap();
            let (head, _) = read_http_head(&mut s).unwrap();
            *seen_clone.lock().unwrap() = String::from_utf8_lossy(&head).into_owned();
            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello")
                .unwrap();
            let _ = s.shutdown(Shutdown::Both);
        });

        let meter = TrafficMeter::start(Some(("127.0.0.1".into(), up_port)), None).unwrap();
        let u = reqwest::Url::parse(&meter.proxy_url()).unwrap();
        let auth = auth_header(&meter);
        let started = std::time::Instant::now();
        let mut client = TcpStream::connect(("127.0.0.1", u.port().unwrap())).unwrap();
        client
            .write_all(
                format!(
                    "GET http://example.org/file HTTP/1.1\r\nHost: example.org\r\nProxy-Connection: keep-alive\r\nProxy-Authorization: {auth}\r\n\r\n"
                )
                .as_bytes(),
            )
            .unwrap();
        let mut resp = String::new();
        client.read_to_string(&mut resp).unwrap();
        server.join().unwrap();

        assert!(resp.ends_with("hello"));
        assert!(started.elapsed() < Duration::from_secs(3));
        let forwarded = seen.lock().unwrap().to_ascii_lowercase();
        assert!(!forwarded.contains("proxy-authorization"));
        assert!(forwarded.contains("connection: close"));
        assert!(meter.downloaded() > 0);
    }

    #[test]
    fn drop_unblocks_stalled_tunnel_quickly() {
        let origin = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let origin_port = origin.local_addr().unwrap().port();
        let _hold = thread::spawn(move || {
            if let Ok((s, _)) = origin.accept() {
                // Keep socket open without sending anything to simulate stalled download.
                thread::sleep(Duration::from_secs(5));
                drop(s);
            }
        });

        let meter = TrafficMeter::start(None, None).unwrap();
        let u = reqwest::Url::parse(&meter.proxy_url()).unwrap();
        let auth = auth_header(&meter);
        let mut client = TcpStream::connect(("127.0.0.1", u.port().unwrap())).unwrap();
        client
            .write_all(
                format!(
                    "CONNECT 127.0.0.1:{origin_port} HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nProxy-Authorization: {auth}\r\n\r\n"
                )
                .as_bytes(),
            )
            .unwrap();
        let (head, _) = read_http_head(&mut client).unwrap();
        assert!(String::from_utf8_lossy(&head).starts_with("HTTP/1.1 200"));

        let started = std::time::Instant::now();
        drop(meter);
        let mut buf = [0u8; 16];
        let n = client.read(&mut buf).unwrap_or(0);
        assert_eq!(n, 0);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn socket_registry_reclaims_handles_across_many_tunnels() {
        let origin = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let origin_port = origin.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            for _ in 0..50 {
                if let Ok((mut s, _)) = origin.accept() {
                    let _ = s.write_all(b"ok");
                    let _ = s.shutdown(Shutdown::Both);
                }
            }
        });

        let meter = TrafficMeter::start(None, None).unwrap();
        let u = reqwest::Url::parse(&meter.proxy_url()).unwrap();
        let auth = auth_header(&meter);
        for _ in 0..50 {
            let mut client = TcpStream::connect(("127.0.0.1", u.port().unwrap())).unwrap();
            client
                .write_all(
                    format!(
                        "CONNECT 127.0.0.1:{origin_port} HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nProxy-Authorization: {auth}\r\n\r\n"
                    )
                    .as_bytes(),
                )
                .unwrap();
            let (head, mut tail) = read_http_head(&mut client).unwrap();
            assert!(String::from_utf8_lossy(&head).starts_with("HTTP/1.1 200"));
            let mut rest = Vec::new();
            let _ = client.read_to_end(&mut rest);
            tail.extend_from_slice(&rest);
            assert_eq!(tail, b"ok");
        }
        server.join().unwrap();
        // Wait briefly for worker threads to finish dropping SocketEntryGuard.
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while meter.active_registered_sockets() > 0 && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(meter.active_registered_sockets(), 0);
    }
}
