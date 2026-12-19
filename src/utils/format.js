// Shared Indian-market number, currency, and CSV helpers.

export function formatINR(num, digits = 2) {
  if (num == null || !Number.isFinite(Number(num))) return '—';
  return '₹' + Number(num).toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Format market cap / cash / debt in Indian Crore & Lakh Crore units. */
export function formatCrores(num) {
  if (num == null || !Number.isFinite(Number(num)) || Number(num) === 0) return '—';
  const abs = Math.abs(Number(num));
  const sign = Number(num) < 0 ? '-' : '';
  const cr = abs / 1e7;
  if (cr >= 1e5) return `${sign}₹${(cr / 1e5).toFixed(2)} L Cr`;
  if (cr >= 1) return `${sign}₹${cr.toLocaleString('en-IN', { maximumFractionDigits: cr >= 100 ? 0 : 2 })} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  return `${sign}₹${abs.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

export function formatCompactVolume(num) {
  if (num == null || !Number.isFinite(Number(num)) || Number(num) === 0) return '—';
  const n = Number(num);
  if (n >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(2)} L`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} K`;
  return n.toLocaleString('en-IN');
}

export function formatDateIN(dateVal, opts = { month: 'short', day: 'numeric' }) {
  if (!dateVal) return '';
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', opts);
}

export function downloadCsv(filename, headers, rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.map(esc).join(','), ...rows.map(r => r.map(esc).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
