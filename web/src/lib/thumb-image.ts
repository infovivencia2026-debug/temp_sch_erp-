/** A small square JPEG of a picture's top, for lists. Null when the browser cannot make one. */
export async function thumbImage(f: File, px = 176): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(f)
    const side = Math.min(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = px
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, px, px)
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, 0, side, side, 0, 0, px, px)
    bitmap.close?.()
    return await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.8))
  } catch { return null }
}
