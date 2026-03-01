import logging
from colorama import Fore, Style
import __main__ as main

class Logger:
    """
    Класс для настройки и использования логгера с цветным выводом.
    """
    def __init__(self, name: str = None, level: int = logging.DEBUG):
        if name is None:
            name = __main__.__name__
        self.logger = logging.getLogger(name)
        handler = logging.StreamHandler()  # Логи выводятся в консоль
        formatter = ColoredFormatter('%(asctime)s - %(name)s - [%(levelname)s] - %(message)s')
        handler.setFormatter(formatter)
        self.logger.addHandler(handler)
        self.logger.setLevel(level)

    def get_logger(self):
        """
        Возвращает настроенный экземпляр логгера.
        """
        return self.logger

class ColoredFormatter(logging.Formatter):
    COLORS = {
        'DEBUG': Fore.BLUE,
        'INFO': Fore.GREEN,
        'WARNING': Fore.YELLOW,
        'ERROR': Fore.RED,
        'CRITICAL': Fore.MAGENTA,
    }

    def format(self, record):
        levelname = record.levelname
        if levelname in self.COLORS:
            record.levelname = f"{self.COLORS[levelname]}{record.levelname}{Style.RESET_ALL}"
        return super().format(record)
