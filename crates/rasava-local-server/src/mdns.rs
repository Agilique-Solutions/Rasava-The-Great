use std::collections::HashMap;
use std::sync::Mutex;

use mdns_sd::{ServiceDaemon, ServiceInfo};
use tracing::{info, warn};

fn sanitize_dns_label(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(48).collect()
    }
}

/// Broadcasts `_rasava-hub._tcp.local.` with `hub_code`, `outlet_code`, `outlet_name`, `initialized`,
/// and `api_version` so Electron / mobile clients on the LAN auto-discover the hub IP and port.
pub fn start_mdns_advertiser(
    hub_code: &str,
    outlet_code: &str,
    outlet_name: &str,
    api_version: &str,
    port: u16,
    initialized: bool,
) -> Option<ServiceDaemon> {
    let mdns = match ServiceDaemon::new() {
        Ok(d) => d,
        Err(e) => {
            warn!("mDNS daemon unavailable (continuing with manual/LAN discovery fallback): {e}");
            return None;
        }
    };

    let service_type = "_rasava-hub._tcp.local.";
    let label = sanitize_dns_label(hub_code, "rasava-hub");
    let instance_name = format!("rasava-{label}");
    let host_name = format!("{label}.local.");
    let mut props = HashMap::new();
    props.insert("hub_code".to_string(), hub_code.to_string());
    props.insert("outlet_code".to_string(), outlet_code.to_string());
    props.insert("outlet_name".to_string(), outlet_name.to_string());
    props.insert("api_version".to_string(), api_version.to_string());
    props.insert("port".to_string(), port.to_string());
    props.insert(
        "initialized".to_string(),
        if initialized { "true" } else { "false" }.to_string(),
    );

    let Ok(info) = ServiceInfo::new(service_type, &instance_name, &host_name, "", port, props) else {
        warn!("failed to construct mDNS ServiceInfo for {hub_code}");
        return None;
    };
    let info = info.enable_addr_auto();

    if let Err(e) = mdns.register(info) {
        warn!("failed to register mDNS service: {e}");
        return None;
    }

    info!(
        "advertising {service_type} for hub_code={hub_code} ({outlet_name}, initialized={initialized}) on port {port}"
    );
    Some(mdns)
}

/// Replaces any running mDNS daemon (such as the uninitialized setup advertisement) with updated outlet metadata.
pub fn refresh_mdns_advertiser(
    daemon_mutex: &Mutex<Option<ServiceDaemon>>,
    hub_code: &str,
    outlet_code: &str,
    outlet_name: &str,
    api_version: &str,
    port: u16,
    initialized: bool,
) {
    let mut guard = daemon_mutex.lock().expect("mdns mutex poisoned");
    if let Some(previous) = guard.take() {
        let _ = previous.shutdown();
    }
    *guard = start_mdns_advertiser(
        hub_code,
        outlet_code,
        outlet_name,
        api_version,
        port,
        initialized,
    );
}
