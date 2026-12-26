import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import { apiService } from '@/services/api'

interface AuthContextType {
  isAuthenticated: boolean
  username: string | null
  roleType: string | null
  login: (username: string, password: string) => Promise<void>
  logout: () => void
  loading: boolean
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider')
  }
  return context
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('admin_token'))
  const [username, setUsername] = useState<string | null>(null)
  const [roleType, setRoleType] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const clearSession = useCallback(() => {
    localStorage.removeItem('admin_token')
    setToken(null)
    setUsername(null)
    setRoleType(null)
  }, [])

  useEffect(() => {
    apiService.onUnauthorized = clearSession
    return () => {
      apiService.onUnauthorized = null
    }
  }, [clearSession])

  useEffect(() => {
    let active = true
    const checkAuth = async () => {
      const storedToken = localStorage.getItem('admin_token')
      if (!storedToken) {
        if (active) setLoading(false)
        return
      }
      try {
        const profile = await apiService.getProfile()
        if (active) {
          setUsername(profile.username)
          setRoleType(profile.type)
        }
      } catch {
        if (active) clearSession()
      } finally {
        if (active) setLoading(false)
      }
    }
    void checkAuth()
    return () => {
      active = false
    }
  }, [clearSession])

  const login = useCallback(async (nextUsername: string, password: string) => {
    const response = await apiService.login({ username: nextUsername, password })
    localStorage.setItem('admin_token', response.access_token)
    setToken(response.access_token)
    setUsername(nextUsername)
    try {
      const profile = await apiService.getProfile()
      setUsername(profile.username)
      setRoleType(profile.type)
    } catch {
      setRoleType('admin')
    }
  }, [])

  const logout = useCallback(() => {
    void apiService.logout()
    clearSession()
  }, [clearSession])

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: Boolean(token),
        username,
        roleType,
        login,
        logout,
        loading,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}
