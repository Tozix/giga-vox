import re
import torch
from typing import Optional
from logger import NestLogger

try:
    from transformers import AutoTokenizer, AutoModelForTokenClassification, pipeline
    TRANSFORMERS_AVAILABLE = True
except ImportError:
    TRANSFORMERS_AVAILABLE = False


class PunctuationRestorer:
    """Сервис для восстановления знаков препинания в тексте"""
    
    def __init__(self, config):
        """
        Инициализация сервиса восстановления пунктуации
        
        Args:
            config: Конфигурация приложения
        """
        self.config = config
        self.logger = NestLogger(
            name="PunctuationRestorer",
            level=config.LOG_LEVEL,
            context="PunctuationRestorer"
        )
        
        # Настройки модели
        self.use_ml_model = getattr(config, 'USE_ML_PUNCTUATION', True)
        self.device = 'cuda' if torch.cuda.is_available() else 'cpu'
        
        self.apply_te = None
        self.model = None
        
        # Пытаемся загрузить ML-модель, если включено
        if self.use_ml_model:
            self._load_ml_model()
        else:
            self.logger.info("ML-модель отключена, используется правило-основанный подход")
    
    def _load_ml_model(self):
        """Загрузка silero-models TE (Text Enhancement) для восстановления пунктуации"""
        try:
            self.logger.info(f"Загрузка ML-модели для пунктуации (silero_te)")
            self.logger.info(f"Устройство: {self.device}")
            
            # Загружаем модель из репозитория snakers4/silero-models
            import warnings
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                model, example_texts, languages, punct, apply_te = torch.hub.load(
                    repo_or_dir='snakers4/silero-models',
                    model='silero_te',
                    trust_repo=True
                )
            
            model.to(self.device)
            self.model = model
            self.apply_te = apply_te
            self.logger.info("ML-модель для пунктуации успешно загружена")
            
        except Exception as e:
            self.logger.warn(f"Не удалось загрузить ML-модель: {e}. Используется правило-основанный подход.")
            self.model = None
            self.apply_te = None
    
    def restore_punctuation(self, text: str, mode: str = "basic") -> str:
        """
        Восстановление знаков препинания в тексте
        
        Args:
            text: Текст без знаков препинания
            
        Returns:
            Текст с восстановленными знаками препинания
        """
        if not text or not text.strip():
            return text
        
        try:
            # Выбираем метод восстановления в зависимости от режима и доступности ML
            if self.apply_te is not None:
                # Если доступна ML модель, приоритетно используем её
                self.logger.debug(f"Используется ML-модель для восстановления пунктуации")
                return self._ml_based_restoration(text)
                
            if mode == "advanced":
                # Используем улучшенный подход
                return self._advanced_rule_based_restoration(text)
            elif mode == "basic":
                # Базовый правило-основанный подход
                return self._rule_based_restoration(text)
            else:
                # Fallback на базовый режим
                return self._rule_based_restoration(text)
        except Exception as e:
            self.logger.error(f"Ошибка при восстановлении пунктуации: {e}")
            # Fallback на базовый режим
            try:
                return self._rule_based_restoration(text)
            except:
                return text.strip()
    
    def _advanced_rule_based_restoration(self, text: str) -> str:
        """
        Улучшенное правило-основанное восстановление пунктуации
        
        Args:
            text: Исходный текст
            
        Returns:
            Текст с восстановленными знаками препинания
        """
        # Сначала применяем базовое восстановление
        text = self._rule_based_restoration(text)
        
        # Дополнительные улучшения для advanced режима
        import re
        
        # Добавляем запятые перед деепричастными оборотами
        text = re.sub(r'(\w+)\s+(слушая|думая|читая|смотря|видя|зная|понимая|чувствуя)\s+', 
                     r'\1, \2 ', text, flags=re.IGNORECASE)
        
        # Добавляем запятые в причастных оборотах
        text = re.sub(r'(\w+)\s+(сделанный|написанный|прочитанный|сказанный|услышанный)\s+', 
                     r'\1, \2 ', text, flags=re.IGNORECASE)
        
        # Улучшаем обработку прямой речи
        text = re.sub(r'(\w+)\s+(сказал|ответил|спросил|попросил|крикнул|прошептал)\s+', 
                     r'\1, \2 ', text, flags=re.IGNORECASE)
        
        # Финальная очистка
        text = re.sub(r'\s+', ' ', text).strip()
        
        return text
    
    def _ml_based_restoration(self, text: str) -> str:
        """
        ML-основанное восстановление пунктуации с помощью Silero TE
        
        Args:
            text: Исходный текст
            
        Returns:
            Текст с восстановленными знаками препинания
        """
        if not text or not text.strip():
            return text
            
        if self.apply_te is not None:
            try:
                # model applies capitalization and punctuation
                res = self.apply_te(text, lan='ru')
                return res
            except Exception as e:
                self.logger.warn(f"Ошибка при использовании ML-модели пунктуации: {e}")
                
        # Если модель не загружена или произошла ошибка, используем правило-основанный подход
        return self._rule_based_restoration(text)
    
    def _rule_based_restoration(self, text: str) -> str:
        """
        Правило-основанное восстановление пунктуации
        
        Args:
            text: Исходный текст
            
        Returns:
            Текст с восстановленными знаками препинания
        """
        if not text:
            return text
        
        # Убираем лишние пробелы
        text = re.sub(r'\s+', ' ', text).strip()
        
        # Шаг 1: Разбиваем текст на предложения по длинным паузам или ключевым словам
        # Заменяем множественные пробелы на точки (длинные паузы)
        text = re.sub(r'\s{3,}', '. ', text)
        
        # Шаг 2: Добавляем запятые перед союзами и вводными словами
        # Союзы, которые требуют запятую перед собой (но не в начале предложения)
        comma_patterns = [
            (r'(\w+)\s+(но|однако|тем не менее|кроме того|также|причем|при этом)\s+', r'\1, \2 '),
            (r'(\w+)\s+(который|которая|которое|которые|которым|которой|которых)\s+', r'\1, \2 '),
            (r'(\w+)\s+(что|чтобы|как|так как|потому что|так что|оттого что)\s+', r'\1, \2 '),
            (r'(\w+)\s+(во-первых|во-вторых|в-третьих|наконец|итак|таким образом|следовательно)\s+', r'\1, \2 '),
            (r'(\w+)\s+(например|то есть|а именно|в частности|кстати|между прочим)\s+', r'\1, \2 '),
            (r'(\w+)\s+(впрочем|все же|несмотря на это)\s+', r'\1, \2 '),
        ]
        
        for pattern, replacement in comma_patterns:
            text = re.sub(pattern, replacement, text, flags=re.IGNORECASE)
        
        # Шаг 3: Добавляем запятые в сложных предложениях
        # Перед относительными местоимениями и союзами в середине предложения
        complex_patterns = [
            (r'(\w{3,})\s+(что|чтобы|который|которая|которое|которые)\s+', r'\1, \2 '),
            (r'(\w{3,})\s+(где|куда|откуда|когда|почему|зачем)\s+', r'\1, \2 '),
        ]
        
        for pattern, replacement in complex_patterns:
            text = re.sub(pattern, replacement, text, flags=re.IGNORECASE)
        
        # Шаг 4: Добавляем запятые в перечислениях
        # Перед "и", "или" в конце перечислений (но не в начале предложения)
        text = re.sub(r'(\w+)\s+(и|или)\s+(\w+)', r'\1, \2 \3', text, flags=re.IGNORECASE)
        
        # Шаг 5: Добавляем точки в конце предложений
        # Если текст не заканчивается знаком препинания, добавляем точку
        if text and text[-1] not in '.!?':
            text += '.'
        
        # Шаг 6: Исправляем множественные знаки препинания
        text = re.sub(r'([.!?]){2,}', r'\1', text)
        text = re.sub(r'([,;:]){2,}', r'\1', text)
        
        # Шаг 7: Убираем пробелы перед знаками препинания
        text = re.sub(r'\s+([,.!?;:])', r'\1', text)
        
        # Шаг 8: Добавляем пробелы после знаков препинания, если их нет
        text = re.sub(r'([,.!?;:])([^\s])', r'\1 \2', text)
        
        # Шаг 9: Капитализация первой буквы предложения
        # Разбиваем по знакам конца предложения
        parts = re.split(r'([.!?]\s*)', text)
        result = []
        capitalize_next = True
        
        for part in parts:
            if not part.strip():
                result.append(part)
                continue
            
            if part[-1] in '.!?':
                result.append(part)
                capitalize_next = True
            else:
                if capitalize_next and part:
                    # Делаем первую букву заглавной
                    part = part[0].upper() + part[1:] if len(part) > 0 else part
                    capitalize_next = False
                result.append(part)
        
        text = ''.join(result)
        
        # Шаг 10: Финальная очистка пробелов
        text = re.sub(r'\s+', ' ', text).strip()
        
        # Шаг 11: Исправляем случаи, когда запятая стоит в начале предложения
        text = re.sub(r'^,\s*', '', text)
        text = re.sub(r'([.!?]\s*),\s*', r'\1', text)
        
        return text
    
    def close(self):
        """Освобождение ресурсов"""
        try:
            if self.model is not None:
                del self.model
                self.model = None
            self.apply_te = None
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            self.logger.info("Сервис пунктуации закрыт")
        except Exception as e:
            self.logger.error(f"Ошибка при закрытии сервиса: {e}")

