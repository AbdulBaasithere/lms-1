export interface FullscreenCapableDocument {
  fullscreenElement?: Element | null
  webkitFullscreenElement?: Element | null
  mozFullScreenElement?: Element | null
  msFullscreenElement?: Element | null
  exitFullscreen?: () => Promise<void> | void
  webkitExitFullscreen?: () => Promise<void> | void
  mozCancelFullScreen?: () => Promise<void> | void
  msExitFullscreen?: () => Promise<void> | void
}

export interface FullscreenCapableElement {
  requestFullscreen?: () => Promise<void> | void
  webkitRequestFullscreen?: () => Promise<void> | void
  mozRequestFullScreen?: () => Promise<void> | void
  msRequestFullscreen?: () => Promise<void> | void
}

export function getActiveFullscreenElement(doc: FullscreenCapableDocument | null | undefined): Element | null {
  if (!doc) return null
  return (
    doc.fullscreenElement ??
    doc.webkitFullscreenElement ??
    doc.mozFullScreenElement ??
    doc.msFullscreenElement ??
    null
  )
}

/**
 * Attempts native browser Fullscreen on `el`, falling back cleanly to `'pseudo'`
 * if the browser, iOS Safari, or iframe Permissions-Policy blocks native fullscreen.
 */
export async function enterElementFullscreen(
  el: FullscreenCapableElement | null | undefined,
): Promise<'native' | 'pseudo'> {
  if (!el) return 'pseudo'
  const requester =
    el.requestFullscreen ??
    el.webkitRequestFullscreen ??
    el.mozRequestFullScreen ??
    el.msRequestFullscreen

  if (typeof requester !== 'function') {
    return 'pseudo'
  }

  try {
    await requester.call(el)
    return 'native'
  } catch {
    return 'pseudo'
  }
}

export async function exitDocumentFullscreen(doc: FullscreenCapableDocument | null | undefined): Promise<void> {
  if (!doc || !getActiveFullscreenElement(doc)) return
  const exiter =
    doc.exitFullscreen ??
    doc.webkitExitFullscreen ??
    doc.mozCancelFullScreen ??
    doc.msExitFullscreen

  if (typeof exiter !== 'function') return
  try {
    await exiter.call(doc)
  } catch {
    // Ignore browser rejection if fullscreen already exited
  }
}
