import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react'
import { apiService } from '@/services/api'

interface AuthContextType {
  isAuthenticated: boolean
  username: string | null
  login: (username: string, password: string) => Promise<void>
  logout: () => void
  loading: boolean
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export const useAuth = () => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider')
  }
  return context
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [token, setToken] = useState<string | null>(localStorage.getItem('admin_token'))
  const [username, setUsername] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const clearSession = useCallback(() => {
    localStorage.removeItem('admin_token')
    setToken(null)
    setUsername(null)
  }, [])

  useEffect(() => {
    apiService.onUnauthorized = clearSession
  }, [clearSession])

  useEffect(() => {
    const checkAuth = async () => {
      const storedToken = localStorage.getItem('admin_token')
      if (!storedToken) {
        setLoading(false)
        return
      }
      try {
        const profile = await apiService.getProfile()
        setUsername(profile.username)
      } catch {
        clearSession()
      }
      setLoading(false)
    }
    checkAuth()
  }, [clearSession])

  const login = async (username: string, password: string) => {
    const response = await apiService.login({ username, password })
    localStorage.setItem('admin_token', response.access_token)
    setToken(response.access_token)
    setUsername(username)
  }

  const logout = () => {
    clearSession()
  }

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: !!token,
        username,
        login,
        logout,
        loading,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}
