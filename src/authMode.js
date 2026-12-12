export const AUTH_MODES = Object.freeze({
  LOGIN: 'login',
  REGISTER: 'register',
})

export function getAuthEndpoint(mode) {
  return mode === AUTH_MODES.REGISTER ? '/api/auth/register' : '/api/auth/login'
}
