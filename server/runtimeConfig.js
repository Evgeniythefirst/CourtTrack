export function getServerPort(environment = process.env) {
  const port = Number(environment.PORT ?? 3001)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.')
  }
  return port
}

export function getServerHost(environment = process.env) {
  return environment.HOST?.trim()
    || (environment.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
}
