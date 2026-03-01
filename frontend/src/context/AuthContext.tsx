import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import { apiService } from '@/services/api'

interface AuthContextType {
  isAuthenticated: boolean
  token: string | null
  login: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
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
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const verifyToken = async () => {
      const storedToken = localStorage.getItem('admin_token')
      if (storedToken) {
        try {
          const result = await apiService.verify(storedToken)
          if (!result.valid) {
            localStorage.removeItem('admin_token')
            setToken(null)
          }
        } catch (error) {
          localStorage.removeItem('admin_token')
          setToken(null)
        }
      }
      setLoading(false)
    }

    verifyToken()
  }, [])

  const login = async (username: string, password: string) => {
    const response = await apiService.login({ username, password })
    localStorage.setItem('admin_token', response.access_token)
    setToken(response.access_token)
  }

  const logout = async () => {
    try {
      await apiService.logout()
    } catch (error) {
      // Игнорируем ошибки при выходе
    }
    localStorage.removeItem('admin_token')
    setToken(null)
  }

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: !!token,
        token,
        login,
        logout,
        loading,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

