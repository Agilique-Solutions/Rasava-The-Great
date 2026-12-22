use std::collections::HashMap;

use mdns_sd::{ServiceDaemon, ServiceInfo};
use tracing::{info, warn};

/// Broadcasts `_rasava-hub._tcp.local.` with `hub_code`, `outlet_code`, `outlet_name`, and `api_version`
/// so Electron / mobile clients on the LAN auto-discover the hub IP and port.
pub fn start_mdns_advertiser(
    hub_code: &str,
    outlet_code: &str,
    outlet_name: &str,
    api_version: &str,
    port: u16,
) -> Option<ServiceDaemon> {
    let mdns = match ServiceDaemon::new() {
        Ok(d) => d,
        Err(e) => {
            warn!("mDNS daemon unavailable (continuing with manual/LAN discovery fallback): {e}");
            return None;
        }
    };

    let service_type = "_rasava-hub._tcp.local.";
    let instance_name = format!("rasava-{hub_code}");
    let host_name = format!("{hub_code}.local.");
    let mut props = HashMap::new();
    props.insert("hub_code".to_string(), hub_code.to_string());
    props.insert("outlet_code".to_string(), outlet_code.to_string());
    props.insert("outlet_name".to_string(), outlet_name.to_string());
    props.insert("api_version".to_string(), api_version.to_string());
    props.insert("port".to_string(), port.to_string());

    let Ok(info) = ServiceInfo::new(service_type, &instance_name, &host_name, "", port, props) else {
        warn!("failed to construct mDNS ServiceInfo for {hub_code}");
        return None;
    };
    let info = info.enable_addr_auto();

    if let Err(e) = mdns.register(info) {
        warn!("failed to register mDNS service: {e}");
        return None;
    }

    info!("advertising {service_type} for hub_code={hub_code} ({outlet_name}) on port {port}");
    Some(mdns)
}
