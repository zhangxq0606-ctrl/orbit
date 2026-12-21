//! Per-update loopback counting proxy (pure TCP byte pass-through, zero TLS MITM).
//! Binds strictly to 127.0.0.1:0 for the lifetime of a single update command and counts
//! downstream bytes relayed from upstream (direct or chained HTTP proxy) to the child.

use std::{
    io::{self, Read, Write},
    net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::Duration,
};

const MAX_TUNNELS: usize = 32;
const MAX_HEAD_BYTES: usize = 16 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const IO_TIMEOUT: Duration = Duration::from_secs(120);

pub struct TrafficMeter {
    port: u16,
    bytes: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl TrafficMeter {
    pub fn start(upstream: Option<(String, u16)>, bypass: Option<String>) -> io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;

        let bytes = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let active = Arc::new(AtomicUsize::new(0));

        let b_clone = bytes.clone();
        let s_clone = stop.clone();
        let a_clone = active.clone();

        let handle = thread::spawn(move || {
            while !s_clone.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, addr)) => {
                        if !addr.ip().is_loopback() {
                            continue;
                        }
                        if a_clone.fetch_add(1, Ordering::AcqRel) >= MAX_TUNNELS {
                            a_clone.fetch_sub(1, Ordering::AcqRel);
                            continue;
                        }
                        let up = upstream.clone();
                        let bp = bypass.clone();
                        let counter = b_clone.clone();
                        let active_guard = a_clone.clone();
                        thread::spawn(move || {
                            let _ = handle_client(stream, up.as_ref(), bp.as_deref(), &counter);
                            active_guard.fetch_sub(1, Ordering::AcqRel);
                        });
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(35));
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            port,
            bytes,
            stop,
            handle: Some(handle),
        })
    }

    pub fn proxy_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn downloaded(&self) -> u64 {
        self.bytes.load(Ordering::Relaxed)
    }
}

impl Drop for TrafficMeter {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn should_bypass(host: &str, bypass: Option<&str>) -> bool {
    let h = host.trim().trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if h == "localhost" || h == "127.0.0.1" || h == "::1" {
        return true;
    }
    bypass.is_some_and(|list| {
        list.split(',').any(|entry| {
            let suffix = entry
                .trim()
                .trim_start_matches('.')
                .split(':')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            !suffix.is_empty() && (suffix == "*" || h == suffix || h.ends_with(&format!(".{suffix}")))
        })
    })
}

fn read_http_head(stream: &mut TcpStream) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "eof before header end"));
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let tail = buf.split_off(pos + 4);
            return Ok((buf, tail));
        }
        if buf.len() > MAX_HEAD_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "header too large"));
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

fn relay_counting(
    mut client: TcpStream,
    mut upstream: TcpStream,
    client_tail: &[u8],
    counter: &Arc<AtomicU64>,
) -> io::Result<()> {
    let _ = client.set_read_timeout(Some(IO_TIMEOUT));
    let _ = client.set_write_timeout(Some(IO_TIMEOUT));
    let _ = upstream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = upstream.set_write_timeout(Some(IO_TIMEOUT));

    if !client_tail.is_empty() {
        upstream.write_all(client_tail)?;
    }

    let mut c_read = client.try_clone()?;
    let mut u_write = upstream.try_clone()?;
    let up_thread = thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        while let Ok(n) = c_read.read(&mut buf) {
            if n == 0 || u_write.write_all(&buf[..n]).is_err() {
                break;
            }
        }
        let _ = u_write.shutdown(Shutdown::Write);
    });

    let mut buf = [0u8; 16 * 1024];
    while let Ok(n) = upstream.read(&mut buf) {
        if n == 0 {
            break;
        }
        counter.fetch_add(n as u64, Ordering::Relaxed);
        if client.write_all(&buf[..n]).is_err() {
            break;
        }
    }
    let _ = client.shutdown(Shutdown::Write);
    let _ = up_thread.join();
    Ok(())
}

fn handle_client(
    mut client: TcpStream,
    upstream_cfg: Option<&(String, u16)>,
    bypass: Option<&str>,
    counter: &Arc<AtomicU64>,
) -> io::Result<()> {
    client.set_nonblocking(false)?;
    client.set_read_timeout(Some(Duration::from_secs(30)))?;
    client.set_write_timeout(Some(Duration::from_secs(30)))?;

    let (head, client_tail) = read_http_head(&mut client)?;
    let head_str = String::from_utf8_lossy(&head);
    let first_line = head_str.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next())
    else {
        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
        return Ok(());
    };

    if method.eq_ignore_ascii_case("CONNECT") {
        let Some((host, port)) = split_host_port(target, 443) else {
            let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
            return Ok(());
        };
        let use_upstream = upstream_cfg.filter(|_| !should_bypass(&host, bypass));
        if let Some((up_host, up_port)) = use_upstream {
            let mut upstream = match connect_host(up_host, *up_port) {
                Ok(s) => s,
                Err(_) => {
                    let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n");
                    return Ok(());
                }
            };
            upstream.set_read_timeout(Some(Duration::from_secs(30)))?;
            upstream.set_write_timeout(Some(Duration::from_secs(30)))?;
            let req = format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\nProxy-Connection: Keep-Alive\r\n\r\n");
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
            return relay_counting(client, upstream, &client_tail, counter);
        }

        let upstream = match connect_host(&host, port) {
            Ok(s) => s,
            Err(_) => {
                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n");
                return Ok(());
            }
        };
        client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")?;
        return relay_counting(client, upstream, &client_tail, counter);
    }

    // Plain HTTP request (e.g. GET http://host/path HTTP/1.1)
    let parsed = reqwest::Url::parse(target).ok();
    let host = parsed
        .as_ref()
        .and_then(|u| u.host_str())
        .map(str::to_owned)
        .unwrap_or_default();
    if host.is_empty() {
        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
        return Ok(());
    }
    let use_upstream = upstream_cfg.filter(|_| !should_bypass(&host, bypass));
    if let Some((up_host, up_port)) = use_upstream {
        let mut upstream = match connect_host(up_host, *up_port) {
            Ok(s) => s,
            Err(_) => {
                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n");
                return Ok(());
            }
        };
        upstream.write_all(&head)?;
        return relay_counting(client, upstream, &client_tail, counter);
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
            let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n");
            return Ok(());
        }
    };
    let mut rewritten = format!("{method} {path} {version}\r\n");
    for line in head_str.lines().skip(1) {
        if line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("proxy-connection:") || lower.starts_with("connection:") {
            continue;
        }
        rewritten.push_str(line);
        rewritten.push_str("\r\n");
    }
    rewritten.push_str("Connection: close\r\n\r\n");
    upstream.write_all(rewritten.as_bytes())?;
    relay_counting(client, upstream, &client_tail, counter)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_bytes_over_direct_connect_tunnel() {
        let origin = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let origin_port = origin.local_addr().unwrap().port();
        let payload = vec![b'X'; 32 * 1024];
        let payload_len = payload.len() as u64;
        let server = thread::spawn(move || {
            let (mut s, _) = origin.accept().unwrap();
            let mut req = [0u8; 4];
            s.read_exact(&mut req).unwrap();
            assert_eq!(&req, b"PING");
            s.write_all(&payload).unwrap();
            let _ = s.shutdown(Shutdown::Write);
        });

        let meter = TrafficMeter::start(None, None).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", meter.port)).unwrap();
        let connect = format!(
            "CONNECT 127.0.0.1:{origin_port} HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\n\r\n"
        );
        client.write_all(connect.as_bytes()).unwrap();
        let (resp_head, mut received) = read_http_head(&mut client).unwrap();
        assert!(String::from_utf8_lossy(&resp_head).starts_with("HTTP/1.1 200"));
        client.write_all(b"PING").unwrap();
        client.read_to_end(&mut received).unwrap();
        server.join().unwrap();

        assert_eq!(received.len() as u64, payload_len);
        assert_eq!(meter.downloaded(), payload_len);
    }

    #[test]
    fn bypass_matches_loopback_and_suffixes() {
        assert!(should_bypass("127.0.0.1", None));
        assert!(should_bypass("localhost", None));
        assert!(should_bypass("registry.npmjs.org", Some(".npmjs.org,example.com")));
        assert!(!should_bypass("github.com", Some(".npmjs.org,example.com")));
    }
}
