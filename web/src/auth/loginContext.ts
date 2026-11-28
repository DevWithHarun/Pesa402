import { createContext, useContext } from 'react'
import { LoginNotConnectedError } from './login.ts'
import type { LoginHandler } from './login.ts'

const notConfigured: LoginHandler = async (method) => {
  throw new LoginNotConnectedError(method)
}

/** Provided by AuthProvider (PrivyAuth.tsx). Without a Privy app ID it reports "not configured". */
export const LoginContext = createContext<LoginHandler>(notConfigured)

/** The login handler for the sign-in screen. */
export function useLoginHandler(): LoginHandler {
  return useContext(LoginContext)
}
