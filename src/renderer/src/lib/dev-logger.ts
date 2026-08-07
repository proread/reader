/**
 * Development logging utilities that only log in non-production environments
 */

const isDevelopment = true // In Electron, always log in dev

export const devLog = (...args: any[]): void => {
  if (isDevelopment) console.log(...args)
}

export const devErr = (...args: any[]): void => {
  if (isDevelopment) console.error(...args)
}

export const devWarn = (...args: any[]): void => {
  if (isDevelopment) console.warn(...args)
}

export const devInfo = (...args: any[]): void => {
  if (isDevelopment) console.info(...args)
}
