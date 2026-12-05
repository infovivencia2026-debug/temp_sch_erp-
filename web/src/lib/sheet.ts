/* Download rows as a file, in the browser: CSV, or an .xls Excel opens. */
/* Export (owner, 2026-11-08: "for each one let them export the details"). CSV opens in Excel. */
const csvCell = (v: string) => '"' + String(v ?? '').replace(/"/g, '""') + '"'
export function saveCsv(name: string, rows: string[][]) {
  const blob = new Blob(['\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name.replace(/[^\w .-]+/g, '_') + '.csv'
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
export function saveExcel(name: string, rows: string[][]) {
  const esc = (v: string) => String(v ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string))
  const html = '<html><head><meta charset="utf-8"><style>td,th{mso-number-format:"\\@";vertical-align:top}th{background:#eef2ff}</style></head><body><table border="1">' + rows.map((r, i) => '<tr>' + r.map((c) => (i ? '<td>' : '<th>') + esc(c) + (i ? '</td>' : '</th>')).join('') + '</tr>').join('') + '</table></body></html>'
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([html], { type: 'application/vnd.ms-excel' })); a.download = name.replace(/[^\w .-]+/g, '_') + '.xls'
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
