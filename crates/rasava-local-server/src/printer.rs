use std::time::Duration;

use rasava_core::dto::{OutletSettingsDto, PrintProfileDto};
use serde_json::Value;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio::sync::Notify;
use tracing::{debug, warn};

use crate::db::{load_outlet_settings_opt, LocalDb};

/// Formats an integer minor-unit monetary value using configured `minor_unit_decimals`.
pub fn format_minor(amount_minor: i64, currency_symbol: &str, decimals: u8) -> String {
    if decimals == 0 {
        return format!("{currency_symbol}{amount_minor}");
    }
    let scale = 10_i64.pow(u32::from(decimals));
    let sign = if amount_minor < 0 { "-" } else { "" };
    let abs = amount_minor.abs();
    let whole = abs / scale;
    let frac = abs % scale;
    format!(
        "{sign}{currency_symbol}{whole}.{frac:0width$}",
        width = usize::from(decimals)
    )
}

/// Replaces non-ASCII currency glyphs for basic ESC/POS printers without codepage switching.
fn escpos_ascii(text: &str) -> Vec<u8> {
    text.replace('₹', "Rs.").into_bytes()
}

/// Renders ESC/POS ticket bytes dynamically from structured job JSON and DB `PrintProfileDto`.
pub fn build_escpos_ticket(header: &str, lines: &[String], width_chars: usize, open_drawer: bool) -> Vec<u8> {
    let sep = "-".repeat(width_chars.clamp(24, 64));
    let mut buf = Vec::with_capacity(384);
    buf.extend_from_slice(&[0x1B, 0x40]); // ESC @ initialize
    if open_drawer {
        buf.extend_from_slice(&[0x1B, 0x70, 0x00, 0x19, 0xFA]); // ESC p drawer kick
    }
    buf.extend_from_slice(&[0x1B, 0x61, 0x01]); // center align
    buf.extend_from_slice(&[0x1B, 0x45, 0x01]); // bold on
    buf.extend_from_slice(&escpos_ascii(header));
    buf.push(b'\n');
    buf.extend_from_slice(&[0x1B, 0x45, 0x00]); // bold off
    buf.extend_from_slice(&[0x1B, 0x61, 0x00]); // left align
    buf.extend_from_slice(sep.as_bytes());
    buf.push(b'\n');
    for line in lines {
        buf.extend_from_slice(&escpos_ascii(line));
        buf.push(b'\n');
    }
    buf.extend_from_slice(sep.as_bytes());
    buf.extend_from_slice(b"\n\n\n");
    buf.extend_from_slice(&[0x1D, 0x56, 0x41, 0x10]); // GS V A partial cut
    buf
}

pub fn render_escpos_for_payload(
    job_kind: &str,
    payload: &Value,
    profile: Option<&PrintProfileDto>,
    outlet: &OutletSettingsDto,
) -> Vec<u8> {
    let width_chars = profile
        .map(|p| usize::try_from(p.paper_chars_per_line).unwrap_or(32))
        .unwrap_or(32);
    let header_title = profile
        .map(|p| p.header_text.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(outlet.name.as_str());

    let mut lines = Vec::new();
    match job_kind {
        "KOT" | "CANCEL_KOT" => {
            if job_kind == "CANCEL_KOT" {
                lines.push("*** VOID SLIP - DO NOT PREPARE ***".to_string());
            }
            if let Some(kot_no) = payload["kot_number"].as_str() {
                let station = payload["station"].as_str().unwrap_or("");
                lines.push(format!("KOT #{kot_no}  Station: {station}"));
            }
            if let Some(ord_no) = payload["order_number"].as_str() {
                let tbl = payload["table_code"].as_str().unwrap_or("Counter");
                lines.push(format!("Order: {ord_no}  Table: {tbl}"));
            }
            if let Some(ord_note) = payload["order_note"].as_str().filter(|s| !s.trim().is_empty()) {
                lines.push(format!("Note: {}", ord_note.trim()));
            }
            if let Some(items) = payload["items"].as_array() {
                for item in items {
                    let name = item["name"].as_str().unwrap_or("Item");
                    let qty_th = item["qty_thousandths"].as_i64().unwrap_or(1000);
                    let qty_display = if qty_th % 1000 == 0 {
                        (qty_th / 1000).to_string()
                    } else {
                        format!("{:.3}", qty_th as f64 / 1000.0)
                    };
                    let mut line = format!("{qty_display}x {name}");
                    if profile.is_some_and(|p| p.show_kot_item_prices)
                        && let Some(price_minor) = item["unit_price_minor"].as_i64()
                    {
                        line.push_str(&format!(
                            " ({})",
                            format_minor(
                                price_minor,
                                &outlet.currency_symbol,
                                outlet.minor_unit_decimals
                            )
                        ));
                    }
                    lines.push(line);
                    if let Some(note) = item["note"].as_str().filter(|s| !s.is_empty()) {
                        lines.push(format!("  * {note}"));
                    }
                }
            }
        }
        "BILL" => {
            if let Some(copy_no) = payload["reprint_copy"].as_i64().filter(|&n| n > 0) {
                lines.push(format!("*** DUPLICATE COPY #{copy_no} ***"));
            }
            if let Some(inv_no) = payload["invoice_number"].as_str() {
                let supply = payload["supply_type"].as_str().unwrap_or("");
                lines.push(format!("Invoice: {inv_no} ({supply})"));
            }
            if let Some(split_lbl) = payload["split_label"].as_str().filter(|s| !s.trim().is_empty()) {
                lines.push(format!("Split: {split_lbl}"));
            }
            if let Some(ord_no) = payload["order_number"].as_str() {
                let tbl = payload["table_code"].as_str().unwrap_or("Counter");
                lines.push(format!("Order: {ord_no}  Table: {tbl}"));
            }
            if !outlet.license_no.trim().is_empty() {
                let label = if outlet.license_label.trim().is_empty() {
                    "License"
                } else {
                    outlet.license_label.trim()
                };
                lines.push(format!("{label}: {}", outlet.license_no));
            }
            if !outlet.tax_id.trim().is_empty() {
                lines.push(format!("Tax ID: {}", outlet.tax_id));
            }
            if let Some(items) = payload["lines"].as_array() {
                for l in items {
                    let name = l["item_name"].as_str().unwrap_or("Item");
                    let qty_th = l["qty_thousandths"].as_i64().unwrap_or(1000);
                    let taxable = l["taxable_minor"].as_i64().unwrap_or(0);
                    let tax_total = l["tax_total_minor"].as_i64().unwrap_or(0);
                    let line_total = taxable + tax_total;
                    let qty_disp = if qty_th % 1000 == 0 {
                        (qty_th / 1000).to_string()
                    } else {
                        format!("{:.3}", qty_th as f64 / 1000.0)
                    };
                    lines.push(format!(
                        "{name} x{qty_disp} -> {}",
                        format_minor(
                            line_total,
                            &outlet.currency_symbol,
                            outlet.minor_unit_decimals
                        )
                    ));
                }
            }
            if let Some(sub) = payload["taxable_minor"].as_i64() {
                lines.push(format!(
                    "Subtotal: {}",
                    format_minor(sub, &outlet.currency_symbol, outlet.minor_unit_decimals)
                ));
            }
            if profile.is_none_or(|p| p.show_tax_breakdown)
                && let Some(bd) = payload["tax_breakdown"].as_array()
            {
                for comp in bd {
                    let code = comp["code"].as_str().unwrap_or("TAX");
                    let amt = comp["amount_minor"].as_i64().unwrap_or(0);
                    lines.push(format!(
                        "  {code}: {}",
                        format_minor(amt, &outlet.currency_symbol, outlet.minor_unit_decimals)
                    ));
                }
            }
            if let Some(ro) = payload["round_off_minor"].as_i64().filter(|&v| v != 0) {
                lines.push(format!(
                    "Round Off: {}",
                    format_minor(ro, &outlet.currency_symbol, outlet.minor_unit_decimals)
                ));
            }
            let total_minor = payload["total_minor"].as_i64().unwrap_or(0);
            lines.push(format!(
                "TOTAL: {}",
                format_minor(total_minor, &outlet.currency_symbol, outlet.minor_unit_decimals)
            ));
        }
        _ => {
            if let Some(msg) = payload["message"].as_str() {
                lines.push(msg.to_string());
            }
        }
    }

    if let Some(footer) = profile.map(|p| p.footer_text.trim()).filter(|s| !s.is_empty()) {
        lines.push(footer.to_string());
    }

    build_escpos_ticket(header_title, &lines, width_chars, false)
}

pub fn spawn_print_worker(db: LocalDb, notify: std::sync::Arc<Notify>) {
    tokio::spawn(async move {
        loop {
            if let Err(err) = process_pending_print_jobs(&db).await {
                warn!("print worker cycle error: {err}");
            }
            tokio::select! {
                _ = notify.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(5)) => {}
            }
        }
    });
}

async fn process_pending_print_jobs(db: &LocalDb) -> Result<(), String> {
    let (jobs, outlet_opt) = db
        .read(|conn| {
            let outlet_opt = load_outlet_settings_opt(conn)?;
            let mut stmt = conn.prepare(
                "SELECT pj.id, pj.printer_id, pj.job_kind, pj.payload_json, pj.escpos_blob, pj.attempts
                 FROM print_jobs pj
                 JOIN printers p ON p.id = pj.printer_id
                 WHERE pj.status = 'PENDING' AND pj.attempts < 5
                   AND p.transport = 'TCP_9100' AND p.is_active = 1
                 ORDER BY pj.created_at ASC
                 LIMIT 20",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Vec<u8>>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok((rows, outlet_opt))
        })
        .await
        .map_err(|e| e.to_string())?;

    let Some(outlet) = outlet_opt else {
        return Ok(());
    };

    for (job_id, printer_id, job_kind, payload_json, raw_blob, attempts) in jobs {
        let Some(printer) = outlet
            .printers
            .iter()
            .find(|p| p.id == printer_id && p.transport == "TCP_9100")
        else {
            continue;
        };

        let (Some(ip), Some(port)) = (&printer.ip_address, printer.port) else {
            let _ = db
                .write(move |conn| {
                    conn.execute(
                        "UPDATE print_jobs SET status = 'FAILED', attempts = attempts + 1, last_error = 'missing TCP_9100 ip/port' WHERE id = ?1",
                        rusqlite::params![job_id],
                    )?;
                    Ok(())
                })
                .await;
            continue;
        };

        let blob = if !raw_blob.is_empty() {
            raw_blob
        } else {
            let payload: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
            let profile = printer
                .print_profile_id
                .as_deref()
                .and_then(|pid| outlet.print_profiles.iter().find(|pp| pp.id == pid))
                .or_else(|| {
                    outlet
                        .print_profiles
                        .iter()
                        .find(|pp| pp.target == job_kind)
                });
            render_escpos_for_payload(&job_kind, &payload, profile, &outlet)
        };

        let target_addr = format!("{ip}:{port}");
        let send_result = send_raw_tcp(&target_addr, &blob).await;

        let final_result = match send_result {
            Ok(()) => Ok(()),
            Err(primary_err) => {
                if let Some(fb_id) = &printer.fallback_printer_id
                    && let Some(fb) = outlet
                        .printers
                        .iter()
                        .find(|p| &p.id == fb_id && p.transport == "TCP_9100")
                    && let (Some(fb_ip), Some(fb_port)) = (&fb.ip_address, fb.port)
                {
                    let fb_addr = format!("{fb_ip}:{fb_port}");
                    send_raw_tcp(&fb_addr, &blob)
                        .await
                        .map_err(|fb_err| format!("{primary_err}; fallback failed: {fb_err}"))
                } else {
                    Err(primary_err)
                }
            }
        };

        let _ = db
            .write(move |conn| {
                match final_result {
                    Ok(()) => {
                        conn.execute(
                            "UPDATE print_jobs SET status = 'PRINTED', attempts = ?2, last_error = NULL WHERE id = ?1",
                            rusqlite::params![job_id, attempts + 1],
                        )?;
                    }
                    Err(err) => {
                        let next_status = if attempts + 1 >= 5 { "FAILED" } else { "PENDING" };
                        conn.execute(
                            "UPDATE print_jobs SET status = ?2, attempts = ?3, last_error = ?4 WHERE id = ?1",
                            rusqlite::params![job_id, next_status, attempts + 1, err],
                        )?;
                    }
                }
                Ok(())
            })
            .await;
    }

    Ok(())
}

async fn send_raw_tcp(addr: &str, blob: &[u8]) -> Result<(), String> {
    let connect = tokio::time::timeout(Duration::from_millis(800), TcpStream::connect(addr))
        .await
        .map_err(|_| format!("connect timeout to {addr}"))?
        .map_err(|e| format!("connect error to {addr}: {e}"))?;
    let mut stream = connect;
    tokio::time::timeout(Duration::from_millis(2000), stream.write_all(blob))
        .await
        .map_err(|_| format!("write timeout to {addr}"))?
        .map_err(|e| format!("write error to {addr}: {e}"))?;
    let _ = stream.flush().await;
    debug!("sent {} ESC/POS bytes to {}", blob.len(), addr);
    Ok(())
}
