export function safeHttpsUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

export function safeLocalPdfUrl(value, origin) {
  if (typeof value !== 'string' || !value.startsWith('/demo-documents/')) return null
  try {
    const url = new URL(value, origin)
    if (url.origin !== origin
      || url.pathname !== value
      || !url.pathname.toLowerCase().endsWith('.pdf')
      || url.search
      || url.hash) return null
    return url.pathname
  } catch {
    return null
  }
}

export function safeDocumentUrl(value, origin) {
  const localUrl = safeLocalPdfUrl(value, origin)
  if (localUrl) return localUrl
  const safeUrl = safeHttpsUrl(value)
  if (!safeUrl) return null
  const url = new URL(safeUrl)
  return url.hostname === 'kad.arbitr.ru' && !url.port ? safeUrl : null
}

export function safeKadArbitrUrl(value) {
  const safeUrl = safeHttpsUrl(value)
  if (!safeUrl) return null
  const url = new URL(safeUrl)
  return url.hostname === 'kad.arbitr.ru' && !url.port ? safeUrl : null
}

export function getDocumentAccess(document, kadArbitrLink, origin) {
  const directUrl = safeDocumentUrl(document?.url, origin)
  if (directUrl) return { kind: 'pdf', url: directUrl }

  const caseUrl = safeKadArbitrUrl(kadArbitrLink)
  return caseUrl ? { kind: 'kad', url: caseUrl } : null
}
