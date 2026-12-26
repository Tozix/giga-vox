import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from './Button'
import { Card } from './Card'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  message: string | null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: null,
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Непредвиденная ошибка рендера',
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI ErrorBoundary caught an error:', error, info.componentStack)
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: null })
  }

  private handleReload = () => {
    window.location.reload()
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children
    }

    return (
      <div className="py-12 flex items-center justify-center">
        <Card className="max-w-md w-full text-center space-y-4">
          <div className="w-11 h-11 mx-auto rounded-[var(--radius-md)] bg-destructive-soft border border-destructive/30 text-destructive flex items-center justify-center">
            <AlertTriangle className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-foreground">
              Произошла ошибка отображения
            </h2>
            <p className="text-xs text-muted-foreground leading-relaxed break-words">
              {this.state.message}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <Button variant="outline" size="sm" onClick={this.handleReset}>
              Повторить
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={this.handleReload}
              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            >
              Обновить
            </Button>
          </div>
        </Card>
      </div>
    )
  }
}
