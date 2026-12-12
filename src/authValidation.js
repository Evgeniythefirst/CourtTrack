export const MIN_PASSWORD_LENGTH = 10
export const MAX_PASSWORD_LENGTH = 1024
export const MAX_EMAIL_LENGTH = 254

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

export function isValidAuthEmail(email) {
  if (typeof email !== 'string') return false

  const normalizedEmail = email.trim()
  return normalizedEmail.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(normalizedEmail)
}

export function getPasswordRequirements(password) {
  const length = typeof password === 'string' ? password.length : 0

  return {
    minLength: length >= MIN_PASSWORD_LENGTH,
    maxLength: length <= MAX_PASSWORD_LENGTH,
  }
}

export function isValidRegistrationPassword(password) {
  if (typeof password !== 'string') return false

  return password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH
}
