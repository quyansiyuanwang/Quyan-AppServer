export const isTauri = (): boolean => '__TAURI_INTERNALS__' in window
export const openExternal = async (url: string): Promise<void> => {
  if (isTauri()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url)
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}
