/** Photos from a phone are big, and an iPhone's may be HEIC, which agents can't read: send a JPEG that's large enough. */
const MAX_SIDE = 2576
const MAX_BYTES = 4 * 1024 * 1024

export async function shrink(file: File): Promise<File> {
  const heic = /heic|heif/i.test(file.type) || /\.hei[cf]$/i.test(file.name)
  if (!heic && (file.size <= MAX_BYTES || !/^image\/(?:jpeg|png|webp)$/.test(file.type))) return file
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    const c = document.createElement('canvas')
    c.width = Math.round(img.naturalWidth * k)
    c.height = Math.round(img.naturalHeight * k)
    const g = c.getContext('2d')!
    // A JPEG has no transparency: without this, see-through parts turn black.
    g.fillStyle = '#fff'
    g.fillRect(0, 0, c.width, c.height)
    g.drawImage(img, 0, 0, c.width, c.height)
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.88))
    return blob ? new File([blob], `${(file.name || 'photo').replace(/\.\w+$/, '')}.jpg`, { type: 'image/jpeg' }) : file
  } catch {
    return file
  } finally {
    URL.revokeObjectURL(url)
  }
}
