from __future__ import annotations

import asyncio
from contextlib import nullcontext
import importlib
import importlib.util
import os
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

WORKER_ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), ".."))
if WORKER_ROOT not in sys.path:
    sys.path.insert(0, WORKER_ROOT)


class _FakeTensor:
    def __init__(self, data):
        self._data = list(data)
        self.shape = (len(self._data),)

    def to(self, *_args, **_kwargs):
        return self

    def unsqueeze(self, _dim: int):
        return self

    def view(self, *_shape):
        return self

    def __truediv__(self, _other):
        return self

    def __getitem__(self, _item):
        return self


def _ensure_optional_stubs() -> None:
    """Install lightweight stubs for optional ML/IO deps when running in bare Python."""
    if importlib.util.find_spec("dotenv") is None and "dotenv" not in sys.modules:
        dotenv_mod = types.ModuleType("dotenv")
        dotenv_mod.load_dotenv = lambda *args, **kwargs: False
        sys.modules["dotenv"] = dotenv_mod

    if importlib.util.find_spec("colorama") is None and "colorama" not in sys.modules:
        colorama_mod = types.ModuleType("colorama")
        colorama_mod.Fore = types.SimpleNamespace(
            CYAN="", GREEN="", YELLOW="", RED="", MAGENTA="", WHITE="", BLUE=""
        )
        colorama_mod.Style = types.SimpleNamespace(BRIGHT="", RESET_ALL="", DIM="")
        colorama_mod.init = lambda *args, **kwargs: None
        sys.modules["colorama"] = colorama_mod

    if importlib.util.find_spec("aiohttp") is None and "aiohttp" not in sys.modules:
        aiohttp_mod = types.ModuleType("aiohttp")

        class _ClientTimeout:
            def __init__(self, total=None, connect=None):
                self.total = total
                self.connect = connect

        aiohttp_mod.ClientTimeout = _ClientTimeout
        aiohttp_mod.ClientSession = object
        sys.modules["aiohttp"] = aiohttp_mod

    if importlib.util.find_spec("gigaam") is None and "gigaam" not in sys.modules:
        gigaam_mod = types.ModuleType("gigaam")
        gigaam_mod.load_model = lambda *args, **kwargs: None
        sys.modules["gigaam"] = gigaam_mod

    if importlib.util.find_spec("torch") is None and "torch" not in sys.modules:
        torch_mod = types.ModuleType("torch")
        torch_mod.Tensor = _FakeTensor
        torch_mod.float32 = "float32"
        torch_mod.inference_mode = lambda: nullcontext()
        torch_mod.tensor = lambda data, dtype=None: _FakeTensor(data)
        torch_mod.full = lambda shape, fill_value, device=None: _FakeTensor(
            [fill_value]
        )
        torch_mod.cuda = types.SimpleNamespace(
            is_available=lambda: False,
            empty_cache=lambda: None,
        )
        sys.modules["torch"] = torch_mod

    if importlib.util.find_spec("pydub") is None and "pydub" not in sys.modules:
        pydub_mod = types.ModuleType("pydub")

        class _FakeAudioSegment:
            def __init__(self, duration_ms: int = 1000, channels: int = 1, sample_width: int = 2):
                self._duration_ms = duration_ms
                self.channels = channels
                self.sample_width = sample_width

            def __len__(self) -> int:
                return self._duration_ms

            def __getitem__(self, item):
                if isinstance(item, slice):
                    start = item.start or 0
                    stop = self._duration_ms if item.stop is None else item.stop
                    return _FakeAudioSegment(
                        duration_ms=max(0, stop - start),
                        channels=self.channels,
                        sample_width=self.sample_width,
                    )
                return self

            def get_array_of_samples(self):
                return [0] * max(1, int(16 * self._duration_ms))

        pydub_mod.AudioSegment = _FakeAudioSegment
        sys.modules["pydub"] = pydub_mod

    if "services.vad_service" not in sys.modules:
        vad_mod = types.ModuleType("services.vad_service")

        class _FakeVadService:
            def __init__(self, config=None, logger=None):
                self.config = config
                self.logger = logger

        vad_mod.VadService = _FakeVadService
        sys.modules["services.vad_service"] = vad_mod

    if "services.punctuation_restorer" not in sys.modules:
        pr_mod = types.ModuleType("services.punctuation_restorer")

        class _FakePunctuationRestorer:
            def __init__(self, config=None):
                self.config = config

            def restore_punctuation(self, text: str, mode: str = "basic") -> str:
                return f"{text}." if text and not text.endswith(".") else text

            def close(self) -> None:
                pass

        pr_mod.PunctuationRestorer = _FakePunctuationRestorer
        sys.modules["services.punctuation_restorer"] = pr_mod

    if "services.asr_lexicon_normalizer" not in sys.modules:
        lex_mod = types.ModuleType("services.asr_lexicon_normalizer")

        class _FakeLexiconNormalizer:
            def __init__(self, config=None):
                self.config = config

            def normalize_text(self, text: str) -> str:
                return text

        lex_mod.AsrLexiconNormalizer = _FakeLexiconNormalizer
        sys.modules["services.asr_lexicon_normalizer"] = lex_mod


_ensure_optional_stubs()

from config.config import Config  # noqa: E402
from services import giga_am  # noqa: E402
from services.giga_am import AudioTranscriberGigaAM, validate_audio_url  # noqa: E402


class _FakeAudioSlice:
    def __init__(self, duration_ms: int = 1000):
        self._duration_ms = duration_ms
        self.channels = 1
        self.sample_width = 2

    def __len__(self) -> int:
        return self._duration_ms

    def __getitem__(self, item):
        if isinstance(item, slice):
            start = item.start or 0
            stop = self._duration_ms if item.stop is None else item.stop
            return _FakeAudioSlice(max(0, stop - start))
        return self

    def get_array_of_samples(self):
        return [100] * max(1, int(16 * self._duration_ms))


class _FakeDualHeadModel:
    """Mock for upstream GigaAMDualASR (v4_rnnt / v4_ctc / multilingual_v2_rnnt)."""

    def __init__(self, e2e_text: str = "Привет, мир!", raw_text: str = "привет мир"):
        self._device = "cpu"
        self._dtype = "float32"
        self.heads = {"e2e": object(), "raw": object()}
        self._e2e_text = e2e_text
        self._raw_text = raw_text
        self.decode_calls = 0

    def forward(self, wav, length):
        return wav, length

    def decode(self, encoded, encoded_len):
        self.decode_calls += 1
        return {"e2e": [self._e2e_text], "raw": [self._raw_text]}


class _FakeLegacyDecoding:
    def __init__(self, text: str):
        self._text = text
        self.decode_calls = 0

    def decode(self, head, encoded, encoded_len):
        self.decode_calls += 1
        return [self._text]


class _FakeLegacyASRModel:
    """Mock for legacy GigaAMASR (v2_*/v3_*)."""

    def __init__(self, text: str = "привет мир"):
        self._device = "cpu"
        self._dtype = "float32"
        self.head = object()
        self.decoding = _FakeLegacyDecoding(text)

    def forward(self, wav, length):
        return wav, length


def _make_test_config(**overrides):
    defaults = {
        "LOG_LEVEL": "ERROR",
        "USE_FP16": False,
        "MODEL_PATH": "./models",
        "MIN_SILENCE_LEN": 1000,
        "SILENCE_THRESH": -40,
        "MAX_SEGMENT_LEN": 60000,
        "CONCURRENT_TASKS": 1,
        "ASR_SEGMENTATION_AUTO_TUNE": False,
        "PREPROCESSING_PROFILE": "minimal",
        "USE_PUNCTUATION_RESTORATION": True,
        "ASR_LEXICON_NORMALIZATION_ENABLED": False,
        "DUAL_HEAD_MODELS": Config.DUAL_HEAD_MODELS,
        "MASTER_WS_URL": "http://master:3000",
        "AUDIO_URL_ALLOWED_HOSTS": "",
        "AUDIO_URL_ALLOW_PRIVATE": True,
        "MAX_AUDIO_DOWNLOAD_MB": 200,
        "AUDIO_DOWNLOAD_TIMEOUT_SEC": 120,
        "compute_runtime_limits": lambda: {"asr_segment_parallelism": 1},
    }
    defaults.update(overrides)
    return types.SimpleNamespace(**defaults)


class TestGigaAMConfig(unittest.TestCase):
    def test_v4_models_and_default_model_type(self):
        self.assertEqual(
            Config.ASR_V4_MODELS,
            ("v4_rnnt", "v4_ctc", "multilingual_v2_rnnt"),
        )
        self.assertEqual(
            Config.ASR_LEGACY_MODELS,
            ("v3_e2e_rnnt", "v3_e2e_ctc", "v3_rnnt", "v3_ctc", "v2_rnnt", "v2_ctc"),
        )
        self.assertEqual(
            Config.ASR_MODELS,
            Config.ASR_V4_MODELS + Config.ASR_LEGACY_MODELS,
        )
        self.assertEqual(Config.DUAL_HEAD_MODELS, Config.ASR_V4_MODELS)

        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MODEL_TYPE", None)
            import config.config as cfg_mod

            reloaded = importlib.reload(cfg_mod)
            self.assertEqual(reloaded.Config.MODEL_TYPE, "v4_rnnt")


class TestGigaAMDualHeadAndLegacy(unittest.TestCase):
    def _create_transcriber(self, model_type: str, fake_model, cfg=None):
        cfg = cfg or _make_test_config()
        with patch.object(giga_am.gigaam, "load_model", return_value=fake_model):
            transcriber = AudioTranscriberGigaAM(cfg, model_type=model_type)
        return transcriber

    def test_dual_head_init_disables_external_punctuation_and_uses_space_delimiter(self):
        fake_model = _FakeDualHeadModel()
        transcriber = self._create_transcriber("v4_rnnt", fake_model)
        self.assertTrue(transcriber.is_dual_head)
        self.assertTrue(transcriber.is_e2e)
        self.assertFalse(transcriber.use_punctuation_restoration)
        self.assertIsNone(transcriber.punctuation_restorer)
        self.assertEqual(transcriber.segment_delimiter, " ")

    def test_dual_head_transcribe_punctuation_modes(self):
        fake_model = _FakeDualHeadModel(
            e2e_text="Добрый день, чем могу помочь?",
            raw_text="добрый день чем могу помочь",
        )
        transcriber = self._create_transcriber("v4_rnnt", fake_model)

        async def _fake_split(_audio, segmentation_params=None):
            return [(0, 1000)], {"speech_ratio": 1.0}

        transcriber._adaptive_split_audio = _fake_split
        audio = _FakeAudioSlice(duration_ms=1000)

        with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
            res_basic = asyncio.run(
                transcriber.transcribe(
                    tmp.name,
                    punctuation_mode="basic",
                    preloaded_audio=audio,
                )
            )
            self.assertEqual(
                res_basic["transcriptText"], "Добрый день, чем могу помочь?"
            )
            self.assertEqual(res_basic["raw_text"], "добрый день чем могу помочь")
            self.assertEqual(
                res_basic["segments"][0]["text"], "Добрый день, чем могу помочь?"
            )

            res_none = asyncio.run(
                transcriber.transcribe(
                    tmp.name,
                    punctuation_mode="none",
                    preloaded_audio=audio,
                )
            )
            self.assertEqual(res_none["transcriptText"], "добрый день чем могу помочь")
            self.assertEqual(res_none["raw_text"], "добрый день чем могу помочь")
            self.assertEqual(
                res_none["segments"][0]["text"], "добрый день чем могу помочь"
            )
            self.assertEqual(fake_model.decode_calls, 2)

    def test_dual_head_transcribe_by_time_segments(self):
        fake_model = _FakeDualHeadModel(
            e2e_text="Алло, здравствуйте!",
            raw_text="алло здравствуйте",
        )
        transcriber = self._create_transcriber("multilingual_v2_rnnt", fake_model)
        audio = _FakeAudioSlice(duration_ms=2000)
        time_segments = [{"start": 0.0, "end": 1.0}]

        with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
            res_basic = asyncio.run(
                transcriber.transcribe_by_time_segments(
                    tmp.name,
                    time_segments,
                    punctuation_mode="basic",
                    preloaded_audio=audio,
                )
            )
            self.assertEqual(res_basic["transcriptText"], "Алло, здравствуйте!")
            self.assertEqual(res_basic["raw_text"], "алло здравствуйте")
            self.assertEqual(res_basic["segments"][0]["text"], "Алло, здравствуйте!")
            self.assertEqual(res_basic["segments"][0]["raw_text"], "алло здравствуйте")

            res_none = asyncio.run(
                transcriber.transcribe_by_time_segments(
                    tmp.name,
                    time_segments,
                    punctuation_mode="none",
                    preloaded_audio=audio,
                )
            )
            self.assertEqual(res_none["transcriptText"], "алло здравствуйте")
            self.assertEqual(res_none["raw_text"], "алло здравствуйте")
            self.assertEqual(res_none["segments"][0]["text"], "алло здравствуйте")

    def test_legacy_asr_model_decoding_and_punctuation(self):
        fake_model = _FakeLegacyASRModel(text="привет мир")
        transcriber = self._create_transcriber("v3_rnnt", fake_model)
        self.assertFalse(transcriber.is_dual_head)
        self.assertFalse(transcriber.is_e2e)
        self.assertTrue(transcriber.use_punctuation_restoration)

        async def _fake_split(_audio, segmentation_params=None):
            return [(0, 1000)], {"speech_ratio": 1.0}

        transcriber._adaptive_split_audio = _fake_split
        audio = _FakeAudioSlice(duration_ms=1000)

        with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
            res_basic = asyncio.run(
                transcriber.transcribe(
                    tmp.name,
                    punctuation_mode="basic",
                    preloaded_audio=audio,
                )
            )
            self.assertEqual(res_basic["raw_text"], "привет мир")
            self.assertEqual(res_basic["transcriptText"], "привет мир.")

            res_none = asyncio.run(
                transcriber.transcribe(
                    tmp.name,
                    punctuation_mode="none",
                    preloaded_audio=audio,
                )
            )
            self.assertEqual(res_none["raw_text"], "привет мир")
            self.assertEqual(res_none["transcriptText"], "привет мир")
            self.assertEqual(fake_model.decoding.decode_calls, 2)


class TestAudioUrlSecurityAndDownload(unittest.TestCase):
    def test_blocks_non_http_schemes(self):
        cfg = _make_test_config()
        for bad_url in (
            "file:///etc/passwd",
            "ftp://example.com/audio.mp3",
            "gopher://127.0.0.1:6379/_INFO",
            "",
        ):
            with self.assertRaises(ValueError):
                validate_audio_url(bad_url, cfg)

    def test_always_blocks_cloud_metadata_and_link_local(self):
        cfg = _make_test_config(AUDIO_URL_ALLOW_PRIVATE=True)
        for bad_url in (
            "http://169.254.169.254/latest/meta-data/",
            "http://[::ffff:169.254.169.254]/latest/meta-data/",
            "http://[fe80::1]/audio.mp3",
            "http://0.0.0.0/audio.mp3",
            "http://metadata.google.internal/computeMetadata/v1/",
        ):
            with self.assertRaises(ValueError, msg=f"Should block {bad_url}"):
                validate_audio_url(bad_url, cfg)

    def test_allow_list_and_master_ws_url_host(self):
        cfg = _make_test_config(
            MASTER_WS_URL="http://master:3000",
            AUDIO_URL_ALLOWED_HOSTS="cdn.example.com, storage.example.org",
            AUDIO_URL_ALLOW_PRIVATE=False,
        )
        with patch.object(
            giga_am.socket,
            "getaddrinfo",
            return_value=[(2, 1, 6, "", ("93.184.216.34", 0))],
        ):
            self.assertEqual(
                validate_audio_url("https://cdn.example.com/call.wav", cfg),
                "https://cdn.example.com/call.wav",
            )
            with self.assertRaises(ValueError):
                validate_audio_url("https://evil.example.net/call.wav", cfg)

        # Master host is always permitted even when private IP is returned
        with patch.object(
            giga_am.socket,
            "getaddrinfo",
            return_value=[(2, 1, 6, "", ("172.18.0.2", 0))],
        ):
            self.assertEqual(
                validate_audio_url("http://master:3000/api/internal/files/1", cfg),
                "http://master:3000/api/internal/files/1",
            )

    def test_blocks_private_and_loopback_when_allow_private_false(self):
        cfg = _make_test_config(
            MASTER_WS_URL="https://master.public.example.com",
            AUDIO_URL_ALLOW_PRIVATE=False,
        )
        for private_url in (
            "http://127.0.0.1:8080/a.mp3",
            "http://10.0.0.5/a.mp3",
            "http://192.168.1.10/a.mp3",
        ):
            with self.assertRaises(ValueError, msg=f"Should block {private_url}"):
                validate_audio_url(private_url, cfg)

        # Public IP is permitted
        self.assertEqual(
            validate_audio_url("https://93.184.216.34/a.mp3", cfg),
            "https://93.184.216.34/a.mp3",
        )

    def test_allows_private_when_allow_private_true(self):
        cfg = _make_test_config(AUDIO_URL_ALLOW_PRIVATE=True)
        self.assertEqual(
            validate_audio_url("http://10.0.0.5/a.mp3", cfg),
            "http://10.0.0.5/a.mp3",
        )

    def test_download_audio_enforces_size_limit_and_cleans_up_temp_file(self):
        cfg = _make_test_config(MAX_AUDIO_DOWNLOAD_MB=1, AUDIO_DOWNLOAD_TIMEOUT_SEC=30)
        with patch.object(
            giga_am.gigaam, "load_model", return_value=_FakeDualHeadModel()
        ):
            transcriber = AudioTranscriberGigaAM(cfg, model_type="v4_rnnt")

        created_paths = []
        orig_named_tmp = giga_am.tempfile.NamedTemporaryFile

        def _tracking_tmp(*args, **kwargs):
            tmp = orig_named_tmp(*args, **kwargs)
            created_paths.append(tmp.name)
            return tmp

        class _FakeResponse:
            def __init__(self, status=200, headers=None, chunks=None):
                self.status = status
                self.headers = headers or {}
                self._chunks = chunks or []
                self.content = self

            def raise_for_status(self):
                if self.status >= 400:
                    raise RuntimeError(f"HTTP {self.status}")

            async def iter_chunked(self, _size):
                for ch in self._chunks:
                    yield ch

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

        captured_timeouts = []
        get_calls = []

        class _FakeSession:
            def __init__(self, timeout=None):
                captured_timeouts.append(timeout)

            def get(self, url, allow_redirects=False):
                get_calls.append(url)
                if "too-big-header" in url:
                    return _FakeResponse(
                        status=200, headers={"Content-Length": str(2 * 1024 * 1024)}
                    )
                if "too-big-stream" in url:
                    return _FakeResponse(
                        status=200, chunks=[b"x" * (600 * 1024), b"y" * (600 * 1024)]
                    )
                if "redirect-ssrf" in url:
                    return _FakeResponse(
                        status=302,
                        headers={"Location": "http://169.254.169.254/latest/meta-data/"},
                    )
                if "redirect-no-location" in url:
                    return _FakeResponse(status=302, headers={})
                return _FakeResponse(status=200, chunks=[b"abc"])

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

        with (
            patch.object(giga_am.tempfile, "NamedTemporaryFile", side_effect=_tracking_tmp),
            patch.object(giga_am.aiohttp, "ClientSession", _FakeSession),
        ):
            with self.assertRaises(ValueError):
                asyncio.run(transcriber.download_audio("http://10.0.0.5/too-big-header.mp3"))
            with self.assertRaises(ValueError):
                asyncio.run(transcriber.download_audio("http://10.0.0.5/too-big-stream.mp3"))
            with self.assertRaises(ValueError):
                asyncio.run(transcriber.download_audio("http://10.0.0.5/redirect-ssrf.mp3"))
            before_calls = len(get_calls)
            with self.assertRaisesRegex(ValueError, "без заголовка Location"):
                asyncio.run(
                    transcriber.download_audio("http://10.0.0.5/redirect-no-location.mp3")
                )
            self.assertEqual(len(get_calls) - before_calls, 1)

        self.assertEqual(len(created_paths), 4)
        for path in created_paths:
            self.assertFalse(os.path.exists(path), f"Temp file not cleaned up: {path}")
        self.assertTrue(all(t.total == 30 and t.connect == 15 for t in captured_timeouts))


class TestRuntimeSecurityValidation(unittest.TestCase):
    def test_fail_fast_default_token_in_production_env(self):
        cfg = Config()
        cfg.NODE_TOKEN = "change_me_node_secret"
        with (
            patch.dict(os.environ, {"ENVIRONMENT": "production"}, clear=False),
            patch("os.path.exists", return_value=False),
        ):
            with self.assertRaises(RuntimeError):
                cfg.validate_runtime_security()

    def test_fail_fast_empty_token_in_node_env_production(self):
        cfg = Config()
        cfg.NODE_TOKEN = ""
        with (
            patch.dict(os.environ, {"NODE_ENV": "production", "ENVIRONMENT": ""}, clear=False),
            patch("os.path.exists", return_value=False),
        ):
            with self.assertRaises(RuntimeError):
                cfg.validate_runtime_security()

    def test_fail_fast_default_token_in_docker(self):
        cfg = Config()
        cfg.NODE_TOKEN = "change_me_node_secret"
        with (
            patch.dict(os.environ, {"ENVIRONMENT": "", "NODE_ENV": "", "DOCKER_ENV": "false"}, clear=False),
            patch("os.path.exists", side_effect=lambda p: p == "/.dockerenv"),
        ):
            with self.assertRaises(RuntimeError):
                cfg.validate_runtime_security()

    def test_allows_strong_token_in_production(self):
        cfg = Config()
        cfg.NODE_TOKEN = "super-secret-random-worker-token"
        with (
            patch.dict(os.environ, {"ENVIRONMENT": "production"}, clear=False),
            patch("os.path.exists", return_value=True),
        ):
            cfg.validate_runtime_security()

    def test_allows_default_token_in_local_dev(self):
        cfg = Config()
        cfg.NODE_TOKEN = "change_me_node_secret"
        with (
            patch.dict(os.environ, {"ENVIRONMENT": "", "NODE_ENV": "", "DOCKER_ENV": "false"}, clear=False),
            patch("os.path.exists", return_value=False),
        ):
            cfg.validate_runtime_security()


if __name__ == "__main__":
    unittest.main()
