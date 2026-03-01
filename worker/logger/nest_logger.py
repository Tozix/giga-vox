import logging
import sys
from datetime import datetime
from typing import Optional
from colorama import Fore, Style, init

# Инициализация colorama для Windows
init(autoreset=True)


class NestLogger:
    """
    Красивый информативный логгер в стиле NestJS
    """
    
    # Цвета для разных уровней (как в NestJS)
    COLORS = {
        'DEBUG': Fore.CYAN,
        'INFO': Fore.GREEN,
        'WARNING': Fore.YELLOW,
        'ERROR': Fore.RED,
        'CRITICAL': Fore.MAGENTA,
    }
    
    # Иконки для уровней
    ICONS = {
        'DEBUG': '🔍',
        'INFO': 'ℹ️',
        'WARNING': '⚠️',
        'ERROR': '❌',
        'CRITICAL': '💥',
    }
    
    # Символы для уровней (как в NestJS)
    LEVEL_SYMBOLS = {
        'DEBUG': '🐛',
        'INFO': 'ℹ',
        'WARNING': '⚠',
        'ERROR': '✖',
        'CRITICAL': '💥',
    }
    
    def __init__(
        self,
        name: str = "Application",
        level: str = "INFO",
        context: Optional[str] = None,
        use_colors: bool = True,
        show_timestamp: bool = True,
        show_context: bool = True
    ):
        self.name = name
        self.context = context or name
        self.use_colors = use_colors
        self.show_timestamp = show_timestamp
        self.show_context = show_context
        
        # Настройка уровня логирования
        level_map = {
            'DEBUG': logging.DEBUG,
            'INFO': logging.INFO,
            'WARNING': logging.WARNING,
            'ERROR': logging.ERROR,
            'CRITICAL': logging.CRITICAL,
        }
        self.log_level = level_map.get(level.upper(), logging.INFO)
        
        # Создание логгера
        self.logger = logging.getLogger(name)
        self.logger.setLevel(self.log_level)
        
        # Удаляем существующие обработчики
        self.logger.handlers.clear()
        
        # Создаем обработчик для консоли
        console_handler = logging.StreamHandler(sys.stdout)
        console_handler.setLevel(self.log_level)
        console_handler.setFormatter(NestFormatter(
            use_colors=use_colors,
            show_timestamp=show_timestamp,
            show_context=show_context
        ))
        
        self.logger.addHandler(console_handler)
    
    def _log(self, level: str, message: str, *args, **kwargs):
        """Внутренний метод для логирования"""
        extra = kwargs.pop('extra', {})
        extra['nest_context'] = self.context
        extra['nest_level'] = level
        
        # Поддержка exc_info для логирования исключений
        exc_info = kwargs.pop('exc_info', None)
        if exc_info:
            kwargs['exc_info'] = exc_info
        
        self.logger.log(
            getattr(logging, level),
            message,
            *args,
            extra=extra,
            **kwargs
        )
    
    def debug(self, message: str, *args, **kwargs):
        """Логирование уровня DEBUG"""
        self._log('DEBUG', message, *args, **kwargs)
    
    def info(self, message: str, *args, **kwargs):
        """Логирование уровня INFO"""
        self._log('INFO', message, *args, **kwargs)
    
    def warn(self, message: str, *args, **kwargs):
        """Логирование уровня WARNING"""
        self._log('WARNING', message, *args, **kwargs)
    
    def error(self, message: str, *args, **kwargs):
        """Логирование уровня ERROR"""
        self._log('ERROR', message, *args, **kwargs)
    
    def critical(self, message: str, *args, **kwargs):
        """Логирование уровня CRITICAL"""
        self._log('CRITICAL', message, *args, **kwargs)
    
    def log(self, level: str, message: str, *args, **kwargs):
        """Универсальный метод логирования"""
        self._log(level.upper(), message, *args, **kwargs)
    
    def set_context(self, context: str):
        """Установка контекста для логгера"""
        self.context = context
    
    def get_logger(self):
        """Возвращает стандартный logger (для совместимости)"""
        return self.logger


class NestFormatter(logging.Formatter):
    """
    Форматтер в стиле NestJS
    """
    
    def __init__(
        self,
        use_colors: bool = True,
        show_timestamp: bool = True,
        show_context: bool = True
    ):
        self.use_colors = use_colors
        self.show_timestamp = show_timestamp
        self.show_context = show_context
        super().__init__()
    
    def format(self, record: logging.LogRecord) -> str:
        """Форматирование записи лога (устойчиво к вызову при shutdown интерпретатора)."""
        try:
            return self._format_impl(record)
        except Exception:
            return getattr(record, "msg", str(record)) or ""

    def _format_impl(self, record: logging.LogRecord) -> str:
        """Внутренняя реализация форматирования."""
        # Получаем контекст из extra или используем имя логгера
        context = getattr(record, 'nest_context', None)
        if not context:
            # Определяем контекст по имени логгера
            if record.name.startswith('uvicorn'):
                context = "Server"
            elif record.name.startswith('fastapi'):
                context = "FastAPI"
            else:
                context = record.name.split('.')[-1] if '.' in record.name else record.name
        
        level = getattr(record, 'nest_level', record.levelname)
        
        # Формируем временную метку (при shutdown sys.meta_path может быть None — не вызывать datetime)
        if self.show_timestamp:
            try:
                timestamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S.%f')[:-3]
            except (ImportError, AttributeError):
                timestamp = ""
            time_str = f"{Fore.WHITE}{Style.DIM}{timestamp}{Style.RESET_ALL}" if timestamp else ""
        else:
            time_str = ""
        
        # Получаем цвет и символ для уровня
        color = NestLogger.COLORS.get(level, Fore.WHITE)
        symbol = NestLogger.LEVEL_SYMBOLS.get(level, '•')
        
        # Формируем строку уровня
        if self.use_colors:
            level_str = f"{color}{symbol} {level:<7}{Style.RESET_ALL}"
        else:
            level_str = f"{symbol} {level:<7}"
        
        # Формируем контекст
        if self.show_context:
            if self.use_colors:
                context_str = f"{Fore.CYAN}[{context}]{Style.RESET_ALL}"
            else:
                context_str = f"[{context}]"
        else:
            context_str = ""
        
        # Формируем сообщение
        message = record.getMessage()
        
        # Обработка исключений
        if record.exc_info:
            import traceback
            exc_text = ''.join(traceback.format_exception(*record.exc_info))
            if self.use_colors:
                # Добавляем цвет для traceback
                message += f"\n{Fore.RED}{Style.DIM}{exc_text}{Style.RESET_ALL}"
            else:
                message += f"\n{exc_text}"
        
        # Собираем все части
        parts = []
        if time_str:
            parts.append(time_str)
        parts.append(level_str)
        if context_str:
            parts.append(context_str)
        parts.append(message)
        
        return " ".join(parts)


def create_nest_formatter(**kwargs):
    """Фабрика для создания NestFormatter (для использования в log_config)"""
    return NestFormatter(**kwargs)


class LoggerFactory:
    """
    Фабрика для создания логгеров
    """
    
    @staticmethod
    def create(
        name: str = "Application",
        level: str = "INFO",
        context: Optional[str] = None,
        **kwargs
    ) -> NestLogger:
        """Создание нового логгера"""
        return NestLogger(
            name=name,
            level=level,
            context=context or name,
            **kwargs
        )
    
    @staticmethod
    def get_logger(
        name: str = "Application",
        level: str = "INFO",
        context: Optional[str] = None
    ) -> NestLogger:
        """Получение логгера (для совместимости)"""
        return LoggerFactory.create(name=name, level=level, context=context)

