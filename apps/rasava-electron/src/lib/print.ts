import type { InvoiceReceiptDto } from '@/lib/types';

export function formatReceiptToHtml(r: InvoiceReceiptDto): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const decimals = r.minor_unit_decimals ?? 2;
  const scale = 10 ** decimals;
  const fmt = (m: number) => `${r.currency_symbol}${(m / scale).toFixed(decimals)}`;
  const fmtQty = (qtyTh: number) => {
    const q = qtyTh / 1000;
    return Number.isInteger(q) ? String(q) : q.toFixed(3).replace(/\.?0+$/, '');
  };

  const linesHtml = r.lines
    .map(
      (l) =>
        `<tr><td>${esc(l.item_name)} x${fmtQty(l.qty_thousandths)}</td><td style="text-align:right">${esc(fmt(l.taxable_minor + l.tax_total_minor))}</td></tr>`
    )
    .join('');

  const taxHtml = r.show_tax_breakdown
    ? r.tax_breakdown
        .map(
          (t) =>
            `<tr><td>${esc(t.name)} (${(t.rate_bps / 100).toFixed(2)}%)</td><td style="text-align:right">${esc(fmt(t.amount_minor))}</td></tr>`
        )
        .join('')
    : '';
  const tenderedMinor = r.tendered_minor ?? 0;
  const changeMinor = Math.max(0, tenderedMinor - r.paid_minor);

  return `<!doctype html><html><body style="font-family:monospace;font-size:12px;width:280px;margin:0 auto">
    <div style="text-align:center">
      <strong>${esc(r.outlet_name)}</strong><br/>
      ${r.header_text ? `${esc(r.header_text)}<br/>` : ''}
      ${r.tax_id ? `${esc(r.tax_id)}<br/>` : ''}
      ${r.license_no ? `${esc(r.license_label)}: ${esc(r.license_no)}<br/>` : ''}
      ${r.reprint_count > 0 ? `<strong>*** DUPLICATE COPY #${r.reprint_count} ***</strong><br/>` : ''}
    </div>
    <hr/>
    <div>${esc(r.doc_type)}: <strong>${esc(r.invoice_number)}</strong></div>
    ${r.split_label ? `<div>Split: ${esc(r.split_label)}</div>` : ''}
    <div>Order: ${esc(r.order_number)} ${r.table_code ? `(${esc(r.table_code)})` : ''} · ${esc(r.channel)}</div>
    <div>Date: ${esc(r.invoice_date)} · ${esc(r.supply_type)}</div>
    ${r.buyer_tax_id ? `<div>Buyer Tax ID: ${esc(r.buyer_tax_id)}</div>` : ''}
    <hr/>
    <table style="width:100%">${linesHtml}</table>
    <hr/>
    <table style="width:100%">
      <tr><td>Taxable</td><td style="text-align:right">${esc(fmt(r.taxable_minor))}</td></tr>
      ${taxHtml}
      ${r.round_off_minor !== 0 ? `<tr><td>Round Off</td><td style="text-align:right">${esc(fmt(r.round_off_minor))}</td></tr>` : ''}
      <tr><td><strong>TOTAL</strong></td><td style="text-align:right"><strong>${esc(fmt(r.total_minor))}</strong></td></tr>
      <tr><td>Paid</td><td style="text-align:right">${esc(fmt(r.paid_minor))}</td></tr>
      ${tenderedMinor > r.paid_minor ? `<tr><td>Tendered</td><td style="text-align:right">${esc(fmt(tenderedMinor))}</td></tr><tr><td>Change</td><td style="text-align:right">${esc(fmt(changeMinor))}</td></tr>` : ''}
    </table>
    <hr/>
    ${r.footer_text ? `<div style="text-align:center">${esc(r.footer_text)}</div>` : ''}
  </body></html>`;
}

export async function printHtmlOrPopup(html: string, title: string): Promise<void> {
  if (window.rasavaElectron) {
    await window.rasavaElectron.printHtml({ html, silent: false });
    return;
  }
  const win = window.open('', '_blank', 'width=360,height=640');
  if (win) {
    win.document.write(html);
    win.document.title = title;
    win.document.close();
    win.print();
  }
}
