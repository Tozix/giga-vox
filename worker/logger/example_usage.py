#!/usr/bin/env python3
"""
Пример использования NestLogger
"""
from nest_logger import NestLogger

# Создание логгера
logger = NestLogger(
    name="ExampleApp",
    level="DEBUG",
    context="Example"
)

# Примеры использования
if __name__ == "__main__":
    logger.debug("Это сообщение уровня DEBUG")
    logger.info("Это информационное сообщение")
    logger.warn("Это предупреждение")
    logger.error("Это ошибка")
    
    # Пример с исключением
    try:
        raise ValueError("Пример ошибки")
    except Exception as e:
        logger.error(f"Произошла ошибка: {e}", exc_info=True)
    
    logger.info("Логирование завершено!")

