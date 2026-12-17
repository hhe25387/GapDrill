/** Hands one file to the browser as a download (one per tap: iOS Safari ignores repeated programmatic downloads). */
export function downloadFile(f: File) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(f)
  a.download = f.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
